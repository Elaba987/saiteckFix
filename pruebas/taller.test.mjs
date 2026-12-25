// taller.test.mjs - El flujo del taller con los módulos reales y las reglas reales:
// recepción, diagnóstico, cotización, autorización, refacciones, cobro, entrega,
// garantía, permisos, trabajo sin conexión y dos equipos a la vez.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { crearEntorno, usarCuenta, sembrar, claimsDe, uidNuevo, perfilEnUso, modulo } from './entorno.mjs';

let entorno, m;
before(async () => {
    entorno = await crearEntorno();
    m = Object.assign({}, ...await Promise.all(['ventas.js', 'auditoria.js', 'clientes.js', 'productos.js', 'taller.js', 'ordenes.js',
        'garantias.js', 'estadosOrden.js', 'mensajes.js', 'privacidad.js', 'rentabilidad.js', 'comprobantes.js', 'storage.js', 'fotos.js'].map(modulo)));
});
after(async () => { await entorno?.cleanup(); });
beforeEach(() => {
    globalThis.localStorage.clear();
    globalThis.__avisos = [];
    delete globalThis.configuracionManager;
    perfilEnUso();
});

const marca = () => firebase.firestore.FieldValue.serverTimestamp();
const espera = ms => new Promise(r => setTimeout(r, ms));
async function hasta(condicion, ms = 8000) {
    const fin = Date.now() + ms;
    while (Date.now() < fin) { if (await condicion()) return true; await espera(50); }
    return false;
}
const bien = r => { assert.equal(r.success, true, r.message); return r; };
const mal = (r, patron) => { assert.equal(r.success, false, 'debía rechazarse'); if (patron) assert.match(r.message, patron); return r; };

const PANTALLA = { clave: 1001, nombre: 'Pantalla A54', precioVenta: 900, precioCompra: 500, stock: 3, esGranel: false, categoria: 'Pantallas', modelosCompatibles: ['A54', 'A34'] };
const ALCOHOL = { clave: 1002, nombre: 'Alcohol isopropílico', precioVenta: 0, precioCompra: 10, stock: 5, esGranel: false };
const ANA = { id: 'ana', nombre: 'Ana López', telefono: '55 1234 5678', correo: '' };
const EQUIPO = { tipo: 'Celular', marca: 'Samsung', modelo: 'Galaxy A54', color: 'Negro', serie: '350000000000001' };
const FOTO = 'data:image/jpeg;base64,' + 'A'.repeat(2000);

/** Un taller listo para trabajar, con todos los managers conectados como en app.js */
async function taller({ claims = claimsDe(), datos = {}, uid = uidNuevo('fix') } = {}) {
    await sembrar(entorno, async db => {
        await db.doc(`users/${uid}`).set({ accesoTotal: true });
        for (const [ruta, d] of Object.entries({ 'productos/pant': PANTALLA, 'productos/alc': ALCOHOL, 'clientes/ana': ANA, ...datos })) {
            await db.doc(`users/${uid}/${ruta}`).set({ ...d, updatedAt: marca() });
        }
    });
    return equipo(uid, claims);
}
/** Otro dispositivo (o el mismo, recargado) de la cuenta */
async function equipo(uid, claims = claimsDe()) {
    const db = usarCuenta(entorno, uid, claims);
    const t = { uid, db, taller: new m.TallerManager(), ordenes: new m.OrdenesManager(), garantias: new m.GarantiasManager(), ventas: new m.VentasManager(), clientes: new m.ClientesManager(), productos: new m.ProductosManager() };
    const aud = new m.AuditoriaManager();
    for (const x of [t.taller, t.ordenes, t.ventas, t.clientes, t.productos]) x.setAuditoriaManager(aud);
    t.ordenes.setProductosManager(t.productos); t.ordenes.setTallerManager(t.taller);
    t.garantias.setTallerManager(t.taller);
    t.ventas.setProductosManager(t.productos); t.ventas.setOrdenesManager(t.ordenes);
    t.clientes.setTallerManagers({ ordenes: t.ordenes, garantias: t.garantias });
    t.clientes.setVentasManager(t.ventas);
    await Promise.all([t.productos.iniciarEscucha(() => {}), t.ordenes.iniciarEscucha(() => {}), t.garantias.iniciarEscucha(() => {}), t.ventas.iniciarEscucha(() => {})]);
    t.leer = async ruta => (await db.doc(`users/${uid}/${ruta}`).get()).data();
    t.doc = ruta => db.doc(`users/${uid}/${ruta}`);
    t.orden = folio => t.ordenes.cargarOrden(folio);
    t.lista = async col => (await db.collection(`users/${uid}/${col}`).get()).docs.map(d => ({ ...d.data(), id: d.id }));
    t.al_dia = async folio => { const s = await t.leer(`ordenes/${folio}`); await hasta(() => t.ordenes.obtenerPorFolio(folio)?.historial.length === s.historial.length); return t.ordenes.obtenerPorFolio(folio); };
    t.parar = () => [t.productos, t.ordenes, t.garantias, t.ventas].forEach(x => x.detenerEscucha());
    return t;
}
const recibir = async (t, extra = {}) => bien(await t.ordenes.crear({ cliente: ANA, dispositivo: EQUIPO, problema: 'Pantalla estrellada', servicioId: 'pantalla', ...extra })).folio;
const COTIZACION = { servicioId: 'pantalla', manoObra: 300, refacciones: [{ productoId: 'pant', nombre: 'Pantalla A54', cantidad: 1, precio: 900 }], descuento: 100, tiempo: '1 día' };
async function autorizada(t, extra) {
    const folio = await recibir(t, extra);
    bien(await t.ordenes.cotizar(folio, COTIZACION));
    const o = await t.al_dia(folio);
    bien(await t.ordenes.resolverCotizacion(folio, m.cotizacionPendiente(o).id, { autoriza: true }));
    await t.al_dia(folio);
    return folio;
}
async function terminada(t, extra) {
    const folio = await autorizada(t, extra);
    bien(await t.ordenes.usarRefaccion(folio, { productoId: 'pant' }));
    bien(await t.ordenes.guardarTrabajo(folio, { trabajoRealizado: 'Se cambió la pantalla', pruebas: { Pantalla: 'ok' } }));
    bien(await t.ordenes.cambiarEstado(folio, 'listo_entregar'));
    await t.al_dia(folio);
    return folio;
}
const ENTREGA = { recibe: 'Ana López', observaciones: '', garantiaDias: 90, condiciones: 'Cubre la pieza' };
async function entregar(t, folio, pago = {}) {
    const o = await t.al_dia(folio);
    const v = bien(t.ordenes.validarEntrega(o, ENTREGA));
    const cobro = { folio, tipo: 'entrega', clienteNombre: o.cliente.nombre, entrega: v.entrega };
    const item = t.ordenes.renglonDeCobro(o, { tipo: 'entrega' });
    if (m.saldoOrden(o) === 0) return t.ventas.cerrarOrdenSinCobro(item, cobro);
    bien(t.ventas.agregarCobroOrden(item, cobro));
    return t.ventas.finalizarVenta({ metodoPago: 'efectivo', ...pago });
}

// ─── Flujo completo ──────────────────────────────────────────────────────
test('flujo completo: recepción, diagnóstico, cotización, autorización, refacción, cobro, entrega y garantía', async () => {
    const t = await taller();
    const folio = await recibir(t, { fotos: [FOTO, FOTO], accesorios: ['Funda'], danos: ['pantalla'], estadoFisico: 'Raya en la esquina' });
    assert.equal(folio, 'F-0001');
    let o = await t.orden(folio);
    assert.equal(o.estado, 'recibido');
    assert.equal(o.fotos, 2);
    assert.equal((await t.ordenes.fotosDe(folio)).length, 2);

    bien(await t.ordenes.guardarDiagnostico(folio, { falla: 'Display roto', causa: 'Golpe', solucion: 'Cambio de pantalla' }));
    o = await t.al_dia(folio);
    assert.equal(o.estado, 'en_diagnostico');
    assert.equal(o.problema, 'Pantalla estrellada', 'el diagnóstico no pisa lo que reportó el cliente');

    mal(await t.ordenes.cambiarEstado(folio, 'en_reparacion'), /autorización/);
    mal(await t.ordenes.usarRefaccion(folio, { productoId: 'pant' }), /autorización/);
    bien(await t.ordenes.usarRefaccion(folio, { productoId: 'alc', consumible: true }));
    assert.equal((await t.leer('productos/alc')).stock, 4);

    bien(await t.ordenes.cotizar(folio, COTIZACION));
    o = await t.al_dia(folio);
    assert.equal(o.estado, 'esperando_autorizacion');
    assert.equal(m.cotizacionPendiente(o).total, 1100);
    bien(await t.ordenes.resolverCotizacion(folio, m.cotizacionPendiente(o).id, { autoriza: true, medio: 'WhatsApp' }));
    o = await t.al_dia(folio);
    assert.equal(o.estado, 'listo_reparacion');
    assert.equal(o.autorizado.importe, 1100);

    bien(await t.ordenes.usarRefaccion(folio, { productoId: 'pant' }));
    assert.equal((await t.leer('productos/pant')).stock, 2);
    bien(await t.ordenes.guardarTrabajo(folio, { trabajoRealizado: 'Cambio de pantalla', pruebas: { Pantalla: 'ok' } }));
    bien(await t.ordenes.cambiarEstado(folio, 'reparacion_terminada'));

    const r = bien(await entregar(t, folio, { pago: 1200 }));
    assert.equal(r.venta.total, 1100);
    assert.equal(r.venta.cambio, 100);
    assert.deepEqual(r.venta.orden, { folio, tipo: 'entrega', cliente: 'Ana López' });
    o = await t.leer(`ordenes/${folio}`);
    assert.equal(o.estado, 'entregado');
    assert.equal(o.abierta, false);
    assert.equal(o.entrega.recibe, 'Ana López');
    assert.equal(o.entrega.importe, 1100);
    assert.equal(o.finanzas.costoTotal, 510);
    assert.equal(o.finanzas.utilidad, 590);
    assert.equal((await t.leer('productos/pant')).stock, 2, 'el cobro no vuelve a descontar la pieza');
    const g = await t.leer(`garantias/${folio}`);
    assert.equal(g.dias, 90);
    assert.equal(g.servicio, 'Cambio de pantalla');
    assert.ok(o.historial.length >= 9);
    const tipos = new Set((await t.lista('auditoria')).map(a => a.tipo));
    for (const x of ['ORDEN_CREAR', 'ORDEN_DIAGNOSTICO', 'ORDEN_COTIZAR', 'ORDEN_AUTORIZAR', 'ORDEN_REFACCION_USAR', 'ORDEN_ENTREGAR', 'VENTA_CREAR']) assert.ok(tipos.has(x), `falta auditoría ${x}`);
    mal(await t.ordenes.cambiarEstado(folio, 'en_reparacion'), /cerrada/);

    const rep = await m.generarRentabilidad(t.ordenes, 'diario', {});
    assert.equal(rep.filas.length, 1);
    assert.equal(rep.totales.utilidad, 590);
    t.parar();
});

// ─── Cotizaciones ────────────────────────────────────────────────────────
test('cotización adicional: exige nueva autorización y, si se rechaza, sigue la anterior', async () => {
    const t = await taller();
    const folio = await autorizada(t);
    bien(await t.ordenes.cambiarEstado(folio, 'en_reparacion'));
    await t.al_dia(folio);
    bien(await t.ordenes.cotizar(folio, { ...COTIZACION, manoObra: 600 }));
    let o = await t.al_dia(folio);
    assert.equal(o.estado, 'esperando_autorizacion');
    assert.equal(o.autorizado.importe, 1100, 'la autorización anterior sigue vigente');
    bien(await t.ordenes.resolverCotizacion(folio, m.cotizacionPendiente(o).id, { autoriza: false }));
    o = await t.al_dia(folio);
    assert.equal(o.estado, 'en_reparacion');
    assert.equal(m.totalOrden(o), 1100);
    bien(await t.ordenes.cotizar(folio, { ...COTIZACION, manoObra: 700 }));
    o = await t.al_dia(folio);
    bien(await t.ordenes.resolverCotizacion(folio, m.cotizacionPendiente(o).id, { autoriza: true }));
    o = await t.al_dia(folio);
    assert.equal(m.totalOrden(o), 1500);
    assert.deepEqual(m.cotizacionesDe(o).map(c => c.estado), ['reemplazada', 'rechazada', 'autorizada']);
    t.parar();
});

test('cotización rechazada: el equipo se devuelve sin cobrar y sin garantía', async () => {
    const t = await taller();
    const folio = await recibir(t);
    bien(await t.ordenes.cotizar(folio, COTIZACION));
    let o = await t.al_dia(folio);
    bien(await t.ordenes.resolverCotizacion(folio, m.cotizacionPendiente(o).id, { autoriza: false, observaciones: 'Muy caro' }));
    o = await t.al_dia(folio);
    assert.equal(o.estado, 'sin_reparacion');
    assert.equal(t.ordenes.entregaSinTicket(o), true);
    bien(await t.ordenes.entregarSinCobro(folio, { recibe: 'Ana', garantiaDias: 90 }));
    o = await t.leer(`ordenes/${folio}`);
    assert.equal(o.abierta, false);
    assert.equal(o.estado, 'sin_reparacion');
    assert.equal(await t.leer(`garantias/${folio}`), undefined);
    assert.equal((await t.lista('ventas')).length, 0);
    t.parar();
});

test('servicio exceptuado por el taller: se repara sin esperar autorización, pero se cotiza antes de entregar', async () => {
    const exento = { servicios: [{ id: 'limpieza', nombre: 'Limpieza', precio: 200, costo: 50, garantiaDias: 0, condiciones: '', sinAutorizacion: true }], sinAutorizacion: ['limpieza'] };
    const t = await taller({ datos: { 'configuracion/taller': exento } });
    await new Promise(r => t.taller.iniciarEscucha(r));
    await hasta(() => t.taller.servicios.length === 1);
    const folio = await recibir(t, { servicioId: 'limpieza' });
    bien(await t.ordenes.cambiarEstado(folio, 'en_reparacion'));
    bien(await t.ordenes.cambiarEstado(folio, 'reparacion_terminada'));
    let o = await t.al_dia(folio);
    assert.match(t.ordenes.motivoNoEntregable(o), /cotización/);
    bien(await t.ordenes.cotizar(folio, { servicioId: 'limpieza', manoObra: 200 }));
    o = await t.al_dia(folio);
    assert.equal(o.autorizado.importe, 200);
    assert.equal(o.estado, 'reparacion_terminada');
    t.taller.detenerEscucha(); t.parar();
});

// ─── Dinero ──────────────────────────────────────────────────────────────
test('anticipo y liquidación: el saldo cuadra y no se cobra de más', async () => {
    const t = await taller();
    const folio = await terminada(t);
    let o = await t.al_dia(folio);
    mal(t.ordenes.validarAnticipo(o, 1101), /mayor que el saldo/);
    bien(t.ordenes.validarAnticipo(o, 400));
    bien(t.ventas.agregarCobroOrden(t.ordenes.renglonDeCobro(o, { tipo: 'anticipo', importe: 400 }), { folio, tipo: 'anticipo', clienteNombre: 'Ana' }));
    bien(await t.ventas.finalizarVenta({ metodoPago: 'tarjeta' }));
    o = await t.al_dia(folio);
    assert.equal(m.saldoOrden(o), 700);
    assert.equal(o.abierta, true);
    const r = bien(await entregar(t, folio, { metodoPago: 'transferencia' }));
    assert.equal(r.venta.total, 700);
    const costo = (await t.lista('ventas')).flatMap(v => v.items).reduce((s, i) => s + (i.producto.precioCompra || 0), 0);
    assert.equal(costo, 500, 'el costo de la reparación se cuenta una sola vez');
    t.parar();
});

test('si el saldo cambió en otro equipo, el cobro preparado se rechaza sin guardar nada', async () => {
    const t = await taller();
    const folio = await terminada(t);
    const o = await t.al_dia(folio);
    const v = bien(t.ordenes.validarEntrega(o, ENTREGA));
    bien(t.ventas.agregarCobroOrden(t.ordenes.renglonDeCobro(o, { tipo: 'entrega' }), { folio, tipo: 'entrega', entrega: v.entrega }));
    await sembrar(entorno, db => db.doc(`users/${t.uid}/ordenes/${folio}`).update({ 'pagos.otro': { importe: 100, devuelto: 0 } }));
    mal(await t.ventas.finalizarVenta({ metodoPago: 'efectivo' }), /cambió/);
    assert.equal((await t.lista('ventas')).length, 0);
    t.parar();
});

test('devolución del anticipo de una orden cancelada: baja lo cobrado y permite cerrarla', async () => {
    const t = await taller();
    const folio = await autorizada(t);
    let o = await t.al_dia(folio);
    bien(t.ventas.agregarCobroOrden(t.ordenes.renglonDeCobro(o, { tipo: 'anticipo', importe: 300 }), { folio, tipo: 'anticipo' }));
    const v = bien(await t.ventas.finalizarVenta({ metodoPago: 'efectivo' })).venta;
    await t.al_dia(folio);
    bien(await t.ordenes.cambiarEstado(folio, 'cancelado'));
    o = await t.al_dia(folio);
    assert.match(t.ordenes.motivoNoEntregable(o), /de más/);
    await hasta(() => t.ventas.obtenerTodas().some(x => x.id === v.id));
    const renglones = t.ventas.obtenerRenglonesDevolvibles(t.ventas.obtenerTodas().find(x => x.id === v.id));
    bien(await t.ventas.devolverVenta(v.id, [{ indice: renglones[0].indice ?? 0, cantidad: 1 }], { motivo: 'Canceló' }));
    o = await t.al_dia(folio);
    assert.equal(m.cobradoOrden(o), 0);
    assert.equal(t.ordenes.motivoNoEntregable(o), null);
    t.parar();
});

test('reparación y accesorios se cobran en el mismo ticket; solo el accesorio descuenta inventario al cobrar', async () => {
    const t = await taller({ datos: { 'productos/mica': { clave: 1003, nombre: 'Mica', precioVenta: 100, precioCompra: 20, stock: 4, esGranel: false } } });
    const folio = await terminada(t);
    const o = await t.al_dia(folio);
    const v = bien(t.ordenes.validarEntrega(o, ENTREGA));
    bien(t.ventas.agregarCobroOrden(t.ordenes.renglonDeCobro(o, { tipo: 'entrega' }), { folio, tipo: 'entrega', entrega: v.entrega }));
    bien(t.ventas.agregarItemVenta(t.productos.obtenerPorId('mica'), 1));
    const r = bien(await t.ventas.finalizarVenta({ metodoPago: 'efectivo' }));
    assert.equal(r.venta.total, 1200);
    assert.equal((await t.leer('productos/mica')).stock, 3);
    assert.equal((await t.leer('productos/pant')).stock, 2);
    assert.equal((await t.leer(`ordenes/${folio}`)).pagos[r.venta.id].importe, 1100);
    t.parar();
});

// ─── Inventario ──────────────────────────────────────────────────────────
test('refacciones: sin existencias pide confirmar, quitar la pieza la repone y no se usa dos veces la última', async () => {
    const t = await taller({ datos: { 'productos/pant': { ...PANTALLA, stock: 1 } } });
    const a = await autorizada(t), b = await autorizada(t);
    const r = await Promise.all([a, b].map(f => t.ordenes.usarRefaccion(f, { productoId: 'pant' })));
    assert.equal(r.filter(x => x.success).length, 1, 'una sola orden se queda la última pieza');
    assert.equal(r.find(x => !x.success).sinExistencias, true);
    assert.equal((await t.leer('productos/pant')).stock, 0);
    const ganadora = r[0].success ? a : b;
    const o = await t.al_dia(ganadora);
    bien(await t.ordenes.quitarRefaccion(ganadora, Object.keys(o.refacciones)[0]));
    assert.equal((await t.leer('productos/pant')).stock, 1);
    bien(await t.ordenes.usarRefaccion(a, { productoId: 'pant', cantidad: 2, sinExistencias: true }));
    assert.equal((await t.leer('productos/pant')).stock, -1, 'queda por conciliar, como en la venta');
    t.parar();
});

test('la autorización avisa cuando faltan piezas: pasa a «Esperando refacciones»', async () => {
    const t = await taller({ datos: { 'productos/pant': { ...PANTALLA, stock: 0 } } });
    const folio = await autorizada(t);
    assert.equal((await t.al_dia(folio)).estado, 'esperando_refacciones');
    t.parar();
});

test('productos: datos de refacción se guardan, se buscan por modelo y un producto antiguo sigue editándose', async () => {
    const t = await taller();
    const r = bien(await t.productos.agregar({ nombre: 'Batería genérica', precioVenta: 250, categoria: 'Baterías', marca: 'Samsung', codigoInterno: 'BAT-07', modelosCompatibles: 'A54, A34, a54', ubicacion: 'Cajón 3' }));
    await hasta(() => t.productos.obtenerPorId(r.id));
    const p = t.productos.obtenerPorId(r.id);
    assert.deepEqual(p.modelosCompatibles, ['A54', 'A34']);
    assert.ok(t.productos.buscar('bateria a34').some(x => x.id === r.id));
    assert.ok(t.productos.buscarSugerencias('BAT-07').some(x => x.id === r.id));
    const viejo = t.productos.obtenerPorId('alc');
    const form = { clave: viejo.clave, nombre: 'Alcohol', precioCompra: 10, precioVenta: 0, stock: 5, stockMinimo: '', esGranel: false, categoria: '', marca: '', codigoInterno: '', ubicacion: '', proveedor: '', modelosCompatibles: '' };
    bien(await t.productos.actualizar('alc', form, viejo));
    assert.equal((await t.leer('productos/alc')).nombre, 'Alcohol');
    assert.equal('categoria' in (await t.leer('productos/alc')), false, 'solo se escribe lo que cambió');
    bien(await t.productos.actualizar(r.id, { modelosCompatibles: 'A54, A34, A14' }, p));
    assert.deepEqual((await t.leer(`productos/${r.id}`)).modelosCompatibles, ['A54', 'A34', 'A14']);
    t.parar();
});

// ─── Garantías ───────────────────────────────────────────────────────────
test('garantía que procede: orden ligada, sin cobro, con su costo y su resultado anotado', async () => {
    const t = await taller();
    const original = await terminada(t);
    bien(await entregar(t, original));
    await hasta(() => t.garantias.obtenerPorId(original));
    let g = t.garantias.obtenerPorId(original);
    assert.equal(t.garantias.situacion(g), 'vigente');
    const folio = await recibir(t, { garantia: g, problema: 'La pantalla parpadea', dispositivoId: g.dispositivoId });
    let o = await t.al_dia(folio);
    assert.equal(o.tipo, 'garantia');
    assert.deepEqual(o.garantiaDe, { garantiaId: original, folio: original });
    mal(await t.ordenes.cambiarEstado(folio, 'en_reparacion'), /garantía procede/);
    mal(await t.ordenes.cotizar(folio, COTIZACION), /decide si la garantía/);
    bien(await t.ordenes.resolverGarantia(folio, { procede: true }));
    bien(await t.ordenes.usarRefaccion(folio, { productoId: 'pant' }));
    bien(await t.ordenes.guardarTrabajo(folio, { trabajoRealizado: 'Se cambió la pieza', pruebas: {} }));
    bien(await t.ordenes.cambiarEstado(folio, 'listo_entregar'));
    o = await t.al_dia(folio);
    assert.equal(m.saldoOrden(o), 0);
    const r = bien(await entregar(t, folio));
    assert.equal(r.venta.total, 0);
    assert.equal(r.venta.id, `entrega-${folio}`);
    o = await t.leer(`ordenes/${folio}`);
    assert.equal(o.finanzas.utilidad, -500);
    g = await t.leer(`garantias/${original}`);
    assert.equal(g.atenciones[folio].procede, true);
    assert.equal(g.atenciones[folio].resultado, 'Se cambió la pieza');
    assert.ok(g.atenciones[folio].cerrada);
    assert.equal(await t.leer(`garantias/${folio}`), undefined, 'conserva la garantía original');
    t.parar();
});

test('garantía que no procede: pide motivo y se cotiza como reparación nueva', async () => {
    const t = await taller();
    const original = await terminada(t);
    bien(await entregar(t, original));
    await hasta(() => t.garantias.obtenerPorId(original));
    const folio = await recibir(t, { garantia: t.garantias.obtenerPorId(original), problema: 'No enciende' });
    mal(await t.ordenes.resolverGarantia(folio, { procede: false }), /por qué/);
    bien(await t.ordenes.resolverGarantia(folio, { procede: false, motivo: 'Se mojó' }));
    await t.al_dia(folio);
    bien(await t.ordenes.cotizar(folio, COTIZACION));
    assert.equal((await t.leer(`garantias/${original}`)).atenciones[folio].procede, false);
    t.parar();
});

test('situación de las garantías según los días que faltan', () => {
    const g = new m.GarantiasManager();
    const en = n => { const d = new Date(); d.setDate(d.getDate() + n); return { vence: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, atenciones: {} }; };
    assert.equal(g.situacion(en(40)), 'vigente');
    assert.equal(g.situacion(en(10)), 'por_vencer');
    assert.equal(g.situacion(en(0)), 'por_vencer');
    assert.equal(g.situacion(en(-1)), 'vencida');
    g.garantias = [en(40), en(10), en(-1)];
    assert.deepEqual(g.contar(), { vigente: 2, por_vencer: 1, vencida: 1, atendida: 0 });
});

// ─── Clientes e historial ────────────────────────────────────────────────
test('cambiar los datos del cliente no altera sus órdenes, y no se borra con equipos en el taller', async () => {
    const t = await taller();
    const folio = await recibir(t);
    t.clientes.clientes = [ANA];
    bien(await t.clientes.actualizar('ana', { nombre: 'Ana María', telefono: '55 9999 0000', observaciones: 'Prefiere WhatsApp' }));
    assert.equal((await t.leer(`ordenes/${folio}`)).cliente.nombre, 'Ana López');
    await t.al_dia(folio);
    mal(await t.clientes.eliminar('ana'));
    assert.equal((await t.ordenes.deCliente('ana')).length, 1);
    assert.equal((await t.ordenes.dispositivosDe('ana')).length, 1);
    t.parar();
});

test('editar la recepción guarda el antes y el después', async () => {
    const t = await taller();
    const folio = await recibir(t);
    bien(await t.ordenes.editarRecepcion(folio, { dispositivo: { ...EQUIPO, color: 'Azul' }, problema: 'No carga', servicioId: 'carga' }));
    const o = await t.leer(`ordenes/${folio}`);
    const h = o.historial.at(-1);
    assert.match(h.antes, /Pantalla estrellada/);
    assert.match(h.despues, /No carga/);
    assert.equal(o.servicioId, 'carga');
    t.parar();
});

// ─── Concurrencia ────────────────────────────────────────────────────────
test('recepciones simultáneas: cada orden recibe su propio folio', async () => {
    const t = await taller();
    const otros = [new m.OrdenesManager(), new m.OrdenesManager(), new m.OrdenesManager()];
    const r = await Promise.all(otros.map((x, i) => x.crear({ cliente: ANA, dispositivo: EQUIPO, problema: `Falla ${i}` })));
    r.forEach(bien);
    assert.equal(new Set(r.map(x => x.folio)).size, 3);
    t.parar();
});

test('dos técnicos editan el mismo diagnóstico: el segundo se entera y no lo pisa', async () => {
    const t = await taller();
    const folio = await recibir(t);
    bien(await t.ordenes.guardarDiagnostico(folio, { falla: 'Pantalla' }, null));
    mal(await t.ordenes.guardarDiagnostico(folio, { falla: 'Batería' }, null), /Otra persona/);
    assert.equal((await t.leer(`ordenes/${folio}`)).diagnostico.falla, 'Pantalla');
    t.parar();
});

test('dos equipos entregan la misma orden: solo se cobra una vez', async () => {
    const t = await taller();
    const folio = await terminada(t);
    const o = await t.al_dia(folio);
    const segundo = new m.VentasManager();
    segundo.setAuditoriaManager(new m.AuditoriaManager()); segundo.setProductosManager(t.productos); segundo.setOrdenesManager(t.ordenes);
    const v = bien(t.ordenes.validarEntrega(o, ENTREGA));
    for (const vm of [t.ventas, segundo]) {
        globalThis.localStorage.clear();
        bien(vm.agregarCobroOrden(t.ordenes.renglonDeCobro(o, { tipo: 'entrega' }), { folio, tipo: 'entrega', entrega: v.entrega }));
    }
    const r = await Promise.all([t.ventas, segundo].map(vm => vm.finalizarVenta({ metodoPago: 'efectivo' })));
    assert.equal(r.filter(x => x.success).length, 1);
    assert.equal((await t.lista('ventas')).length, 1);
    t.parar();
});

// ─── Sin conexión ────────────────────────────────────────────────────────
test('sin conexión: recibe, diagnostica y cotiza con folio propio, y todo se sincroniza al volver', async () => {
    const t = await taller();
    await t.db.disableNetwork();
    Object.defineProperty(globalThis.navigator, 'onLine', { value: false, configurable: true });
    let folio;
    try {
        const r = bien(await t.ordenes.crear({ cliente: ANA, dispositivo: EQUIPO, problema: 'No enciende', fotos: [FOTO] }));
        folio = r.folio;
        assert.equal(r.pendiente, true);
        assert.match(folio, /^F-[A-Z2-9]{3}-0001$/);
        assert.ok(await hasta(() => t.ordenes.obtenerPorFolio(folio)), 'la orden aparece en la lista aunque no haya red');
        bien(await t.ordenes.guardarDiagnostico(folio, { falla: 'Batería agotada' }));
        await hasta(() => t.ordenes.obtenerPorFolio(folio).diagnostico);
        bien(await t.ordenes.cotizar(folio, COTIZACION));
        await hasta(() => m.cotizacionPendiente(t.ordenes.obtenerPorFolio(folio)));
        bien(await t.ordenes.resolverCotizacion(folio, m.cotizacionPendiente(t.ordenes.obtenerPorFolio(folio)).id, { autoriza: true }));
        await hasta(() => t.ordenes.obtenerPorFolio(folio).autorizado);
        bien(await t.ordenes.usarRefaccion(folio, { productoId: 'pant' }));
        bien(await t.ordenes.cambiarEstado(folio, 'listo_entregar'));
        await hasta(() => t.ordenes.obtenerPorFolio(folio).estado === 'listo_entregar');
        const o = t.ordenes.obtenerPorFolio(folio);
        const v = bien(t.ordenes.validarEntrega(o, ENTREGA));
        bien(t.ventas.agregarCobroOrden(t.ordenes.renglonDeCobro(o, { tipo: 'entrega' }), { folio, tipo: 'entrega', entrega: v.entrega }));
        assert.equal(bien(await t.ventas.finalizarVenta({ metodoPago: 'efectivo' })).sinConexion, true);
    } finally {
        Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true });
        await t.db.enableNetwork();
    }
    await t.db.waitForPendingWrites();
    await sembrar(entorno, async db => {
        const o = (await db.doc(`users/${t.uid}/ordenes/${folio}`).get()).data();
        assert.equal(o?.estado, 'entregado', 'el servidor aceptó toda la cadena');
        assert.equal((await db.doc(`users/${t.uid}/productos/pant`).get()).data().stock, 2);
        assert.equal((await db.doc(`users/${t.uid}/garantias/${folio}`).get()).exists, true);
        assert.equal((await db.collection(`users/${t.uid}/ventas`).get()).size, 1);
    });
    assert.ok(await hasta(() => t.ordenes.ordenesRechazadas().length === 0));
    t.parar();
});

// ─── Permisos y privacidad ───────────────────────────────────────────────
test('permisos: cada acción respeta el perfil', async () => {
    const t = await taller();
    const folio = await recibir(t);
    perfilEnUso({ id: 'tec', nombre: 'Técnico', rol: 'empleado', permisos: ['ordenes', 'ordenes_reparar'] });
    bien(await t.ordenes.guardarDiagnostico(folio, { falla: 'Flexor' }));
    mal(await t.ordenes.crear({ cliente: ANA, dispositivo: EQUIPO, problema: 'x' }), /permiso/);
    mal(await t.ordenes.cotizar(folio, COTIZACION), /permiso/);
    mal(await t.ordenes.cambiarEstado(folio, 'cancelado'), /permiso/);
    mal(await t.ordenes.asignarTecnico(folio, { id: 'x', nombre: 'X' }), /permiso/);
    mal(t.ordenes.validarAnticipo(await t.orden(folio), 10), /permiso/);
    t.parar();
});

test('no se guardan contraseñas, PIN ni patrones', async () => {
    const t = await taller();
    for (const problema of ['No carga, contraseña: 1234', 'el PIN es 0000', 'patrón en L']) {
        mal(await t.ordenes.crear({ cliente: ANA, dispositivo: EQUIPO, problema }));
    }
    for (const problema of ['No recuerda su cuenta y no enciende', 'Pines de carga doblados', 'Se apaga solo']) await recibir(t, { problema });
    t.parar();
});

test('mensajes de WhatsApp: enlace con el número de México y sin envíos automáticos', () => {
    assert.equal(m.telefonoWhatsApp('55 1234 5678'), '525512345678');
    assert.match(m.enlaceWhatsApp('5512345678', 'Hola & adiós'), /^https:\/\/wa\.me\/525512345678\?text=Hola%20%26%20adi%C3%B3s$/);
    assert.equal(Boolean(m.telefonoWhatsApp('123')), false);
});

test('los comprobantes escapan lo que escribió la gente', async () => {
    const t = await taller();
    const folio = await recibir(t, { problema: '<img src=x onerror=alert(1)>' });
    const html = m.htmlRecepcion(await t.orden(folio), t.taller);
    assert.equal(html.includes('<img src=x'), false);
    assert.ok(html.includes(folio));
    t.parar();
});

// ─── Reglas de la base ───────────────────────────────────────────────────
test('reglas: otra cuenta no ve órdenes, fotos, garantías ni equipos', async () => {
    const t = await taller();
    const folio = await recibir(t, { fotos: [FOTO] });
    const ajena = usarCuenta(entorno, uidNuevo('otra'), claimsDe());
    await assertFails(ajena.doc(`users/${t.uid}/ordenes/${folio}`).get());
    for (const c of ['ordenes', 'fotosOrden', 'garantias', 'dispositivos', 'clientes']) await assertFails(ajena.collection(`users/${t.uid}/${c}`).get());
    const anonima = entorno.unauthenticatedContext().firestore();
    await assertFails(anonima.collection(`users/${t.uid}/fotosOrden`).get());
    t.parar();
});

test('reglas: no se trabaja sin autorización ni se inventa una, aunque se salte la pantalla', async () => {
    const t = await taller();
    const folio = await recibir(t);
    const h = accion => firebase.firestore.FieldValue.arrayUnion({ id: accion, accion });
    const cambiar = d => t.doc(`ordenes/${folio}`).update({ historial: h(JSON.stringify(d)), updatedAt: marca(), ...d });
    await assertFails(cambiar({ estado: 'en_reparacion' }));
    await assertFails(cambiar({ requiereAutorizacion: false }));
    await assertFails(cambiar({ garantiaProcede: true }));
    await assertFails(cambiar({ autorizado: { cotizacionId: 'x', importe: 5 } }));
    await assertFails(cambiar({ 'cotizaciones.x': { estado: 'autorizada', total: 900 }, autorizado: { cotizacionId: 'x', importe: 5 } }));
    await assertFails(cambiar({ folio: 'F-9999' }));
    await assertFails(cambiar({ clienteId: 'otro' }));
    await assertFails(t.doc(`ordenes/${folio}`).update({ estado: 'en_diagnostico', updatedAt: marca() }));   // sin historial
    await assertFails(t.doc(`ordenes/${folio}`).update({ historial: [], updatedAt: marca() }));
    await assertFails(t.doc(`ordenes/${folio}`).delete());
    await assertSucceeds(cambiar({ estado: 'en_diagnostico' }));
    t.parar();
});

test('reglas: una orden cerrada y su garantía no se alteran; las fotos y los ajustes se protegen', async () => {
    const t = await taller();
    const folio = await terminada(t, { fotos: [FOTO] });
    bien(await entregar(t, folio));
    const h = firebase.firestore.FieldValue.arrayUnion({ id: 'z', accion: 'z' });
    await assertFails(t.doc(`ordenes/${folio}`).update({ historial: h, updatedAt: marca(), trabajoRealizado: 'otro' }));
    await assertFails(t.doc(`ordenes/${folio}`).update({ historial: h, updatedAt: marca(), abierta: true, estado: 'en_reparacion' }));
    await assertFails(t.doc(`garantias/${folio}`).update({ vence: '2099-01-01', updatedAt: marca() }));
    await assertFails(t.doc(`garantias/${folio}`).delete());
    await assertFails(t.doc('garantias/F-7777').set({ folio: 'F-7777', inicia: '2026-01-01', vence: '2026-09-01', atenciones: {}, updatedAt: marca() }));
    await assertFails(t.doc('fotosOrden/x').set({ ordenId: folio, datos: 'data:image/jpeg;base64,' + 'A'.repeat(300001) }));
    await assertFails(t.doc('fotosOrden/x').set({ ordenId: 'F-NO', datos: FOTO }));
    const foto = (await t.lista('fotosOrden'))[0];
    await assertFails(t.doc(`fotosOrden/${foto.id}`).update({ datos: FOTO + 'B' }));
    const emp = usarCuenta(entorno, t.uid, claimsDe({ perfilId: 'e', rol: 'empleado', editar: false, eliminar: false, proveedores: false }));
    await assertFails(emp.doc(`users/${t.uid}/fotosOrden/${foto.id}`).delete());
    await assertFails(emp.doc(`users/${t.uid}/configuracion/taller`).set({ sinAutorizacion: ['pantalla'] }));
    t.parar();
});

test('ajustes del taller: se validan, se guardan y mandan en las órdenes nuevas', async () => {
    const t = await taller();
    globalThis.appInstance.usuariosManager.asegurarAdministrador = async () => ({ ok: true });
    bien(await t.taller.guardarNegocio({ nombre: 'Taller Roma', telefono: '5512345678', direccion: '', horario: '', notaRecepcion: 'Nota' }));
    mal(await t.taller.guardarServicio({ nombre: 'Cambio de pantalla', precio: 1, costo: 0, garantiaDias: 30 }), /Ya existe/);
    mal(await t.taller.guardarServicio({ nombre: 'Otro más', precio: 1, costo: 0, garantiaDias: 5000 }), /1095/);
    bien(await t.taller.guardarServicio({ nombre: 'Desbloqueo de red', precio: 150, costo: 20, garantiaDias: 0, sinAutorizacion: true }));
    const s = t.taller.servicios.at(-1);
    assert.deepEqual((await t.leer('configuracion/taller')).sinAutorizacion, [s.id]);
    const o = await t.orden(await recibir(t, { servicioId: s.id }));
    assert.equal(o.requiereAutorizacion, false);
    assert.equal(o.costoManoObra, 20);
    t.parar();
});
