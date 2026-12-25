// datos-ejemplo.mjs - Datos ficticios para probar la app en esta computadora.
// Nombres, teléfonos y números de serie son inventados.

import { rentabilidadOrden, totalCotizacion } from '../public/js/modules/estadosOrden.js';
import { TALLER_INICIAL } from '../public/js/modules/taller.js';

const CORREO = 'taller@demo.mx', CLAVE = 'demo1234';
const PERMISOS_TECNICO = ['dashboard', 'ordenes', 'ordenes_recibir', 'ordenes_reparar', 'garantias', 'productos', 'ventas'];

const hace = (dias, hora = 11) => { const f = new Date(); f.setDate(f.getDate() - dias); f.setHours(hora, 15, 0, 0); return f; };
const diaDe = f => `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;

/** Crea la cuenta de demostración una sola vez. Devuelve true si la creó. */
export async function sembrar(admin, nip) {
    try { await admin.auth().getUserByEmail(CORREO); return false; } catch { /* aún no existe */ }
    const { uid } = await admin.auth().createUser({ email: CORREO, password: CLAVE });
    const db = admin.firestore(), marca = admin.firestore.FieldValue.serverTimestamp();
    const raiz = db.doc(`users/${uid}`);
    const lote = db.batch();
    const poner = (ruta, datos) => lote.set(raiz.collection(ruta.split('/')[0]).doc(ruta.split('/')[1]), { ...datos, updatedAt: marca });

    lote.set(raiz, { accesoTotal: true, creadoEn: marca });
    const rosa = { id: 'principal', nombre: 'Rosa' }, memo = { id: 'memo', nombre: 'Memo' };
    lote.set(raiz.collection('perfiles').doc('principal'), { nombre: 'Rosa', rol: 'administrador', permisos: [], esPrincipal: true, nipConfigurado: true, createdAt: marca });
    lote.set(raiz.collection('perfiles').doc('memo'), { nombre: 'Memo', rol: 'empleado', permisos: PERMISOS_TECNICO, esPrincipal: false, nipConfigurado: true, createdAt: marca });
    for (const [id, clave] of [['principal', '1234'], ['memo', '2222']]) {
        lote.set(raiz.collection('seguridad').doc(id), { ...await nip.hashearNIP(clave), fallos: 0, rondas: 0, bloqueadoHasta: 0 });
    }

    poner('configuracion/taller', {
        ...TALLER_INICIAL, sinAutorizacion: [],
        servicios: TALLER_INICIAL.servicios.map(s => ({ ...s, ...({ pantalla: { precio: 350, costo: 100 }, bateria: { precio: 200, costo: 60 }, carga: { precio: 300, costo: 90 }, limpieza: { precio: 150, costo: 40 } }[s.id]) })),
        negocio: { nombre: 'Taller Demo Roma', telefono: '55 0000 0000', direccion: 'Calle Ejemplo 10, CDMX', horario: 'Lunes a sábado de 10 a 19 h' }
    });

    const productos = {
        pantA54: [1001, 'Pantalla Galaxy A54 OLED', 780, 1250, 3, 'Pantallas', 'Samsung', ['Galaxy A54'], 'PAN-A54'],
        pantIp11: [1002, 'Pantalla iPhone 11 incell', 520, 950, 2, 'Pantallas', 'Apple', ['iPhone 11'], 'PAN-IP11'],
        batIp11: [1003, 'Batería iPhone 11', 210, 450, 4, 'Baterías', 'Apple', ['iPhone 11'], 'BAT-IP11'],
        batG60: [1004, 'Batería Moto G60', 160, 350, 1, 'Baterías', 'Motorola', ['Moto G60', 'Moto G40'], 'BAT-G60'],
        cargaA54: [1005, 'Centro de carga Galaxy A54', 95, 250, 0, 'Centros de carga', 'Samsung', ['Galaxy A54', 'Galaxy A34'], 'CC-A54'],
        flexG60: [1006, 'Flexor de encendido Moto G60', 40, 120, 5, 'Flexores', 'Motorola', ['Moto G60'], 'FLX-G60'],
        alcohol: [1007, 'Alcohol isopropílico (uso)', 8, 0, 20, 'Herramientas', '', [], 'CON-01'],
        mica: [1008, 'Mica de vidrio templado', 15, 80, 40, 'Accesorios', '', [], 'ACC-01'],
        funda: [1009, 'Funda transparente', 25, 120, 25, 'Accesorios', '', [], 'ACC-02'],
        cable: [1010, 'Cable USB-C 1 m', 30, 110, 18, 'Accesorios', '', [], 'ACC-03']
    };
    for (const [id, [clave, nombre, precioCompra, precioVenta, stock, categoria, marcaP, modelosCompatibles, codigoInterno]] of Object.entries(productos)) {
        poner(`productos/${id}`, { clave, nombre, precioCompra, precioVenta, stock, stockMinimo: 2, esGranel: false, categoria, marca: marcaP, modelosCompatibles, codigoInterno, ubicacion: categoria === 'Accesorios' ? 'Mostrador' : 'Cajón 1', proveedor: 'Refacciones Demo', createdAt: marca });
        lote.set(raiz.collection('clavesProducto').doc(String(clave)), { productoId: id });
    }

    const clientes = {
        ana: ['Ana Ejemplo', '55 0000 0001', 'Prefiere que le escriban por WhatsApp'], beto: ['Beto Ejemplo', '55 0000 0002', ''],
        carla: ['Carla Ejemplo', '55 0000 0003', ''], dario: ['Darío Ejemplo', '55 0000 0004', ''], elena: ['Elena Ejemplo', '55 0000 0005', 'Factura cada mes']
    };
    for (const [id, [nombre, telefono, observaciones]] of Object.entries(clientes)) poner(`clientes/${id}`, { nombre, telefono, correo: '', direccion: '', observaciones, createdAt: marca });

    let numero = 0, ticket = 0;
    const servicioDe = id => TALLER_INICIAL.servicios.find(s => s.id === id);
    const equipo = (marcaE, modelo, color, serie) => ({ tipo: 'Celular', marca: marcaE, modelo, color, serie });
    /** Arma una orden con todo lo que habría guardado la app hasta ese estado */
    const orden = ({ cliente, dispositivo, servicio, problema, dias, estado, falla, pieza, manoObra = 0, autorizada = false, pendiente = false, usada = false, danos = [], accesorios = [], prometida = 2, entregadaHace = null }) => {
        const folio = `F-${String(++numero).padStart(4, '0')}`;
        const fecha = hace(dias), en = fecha.toISOString(), s = servicioDe(servicio), d = `equipo${numero}`;
        const [nombre, telefono] = clientes[cliente];
        const p = pieza && productos[pieza];
        const historial = [{ id: 'h1', en, por: rosa, accion: 'Equipo recibido', detalle: problema }];
        const paso = (accion, detalle) => historial.push({ id: `h${historial.length + 1}`, en: new Date(fecha.getTime() + historial.length * 3600e3).toISOString(), por: memo, accion, detalle });
        const cotizacion = (autorizada || pendiente) && {
            numero: 1, creada: en, por: rosa, servicioId: servicio, servicio: s.nombre, manoObra, costoManoObra: Math.round(manoObra * 0.3),
            refacciones: p ? [{ productoId: pieza, nombre: p[1], cantidad: 1, precio: p[3] }] : [], descuento: 0, tiempo: '1 día', observaciones: '',
            estado: autorizada ? 'autorizada' : 'pendiente'
        };
        if (cotizacion) {
            cotizacion.total = totalCotizacion(cotizacion);
            if (autorizada) cotizacion.resolucion = { fecha: en, medio: 'WhatsApp', observaciones: '', importe: cotizacion.total, por: 'Rosa' };
        }
        if (falla) paso('Diagnóstico registrado', falla);
        if (cotizacion) paso('Cotización registrada', `#1 ${s.nombre}: $${cotizacion.total.toFixed(2)}`);
        if (autorizada) paso('Cliente autorizó', 'Por WhatsApp');
        if (usada) paso('Refacción usada', `${p[1]} ×1`);
        const o = {
            folio, tipo: 'reparacion', clienteId: cliente, cliente: { id: cliente, nombre, telefono, correo: '' }, dispositivoId: d, dispositivo,
            accesorios, danos, estadoFisico: '', problema, observacionesCliente: '', fechaEstimada: diaDe(hace(dias - prometida)),
            servicioId: servicio, servicioNombre: s.nombre, costoManoObra: 0, requiereAutorizacion: true, tecnico: memo,
            estado, abierta: true, fecha: en, dia: diaDe(fecha), recibio: rosa,
            diagnostico: falla ? { falla, causa: '', pruebas: '', componentes: '', solucion: s.nombre, refacciones: p?.[1] || '', observaciones: '', en, por: memo } : null,
            cotizaciones: cotizacion ? { c1: cotizacion } : {}, autorizado: autorizada ? { cotizacionId: 'c1', importe: cotizacion.total, fecha: en } : null,
            trabajoRealizado: '', refacciones: usada ? { r1: { productoId: pieza, nombre: p[1], clave: p[0], cantidad: 1, costo: p[2], precio: p[3], consumible: false, en, por: 'Memo' } } : {},
            pagos: {}, pruebas: {}, fotos: 0, historial, createdAt: marca
        };
        if (entregadaHace !== null) {
            const cierre = hace(entregadaHace, 17), dia = diaDe(cierre), importe = cotizacion.total, venta = `demo-${folio}`;
            const vence = new Date(cierre); vence.setDate(vence.getDate() + s.garantiaDias);
            const garantia = { dias: s.garantiaDias, vence: diaDe(vence), condiciones: s.condiciones };
            const f = rentabilidadOrden(o);
            ticket++;
            Object.assign(o, {
                abierta: false, cierreDia: dia, trabajoRealizado: `${s.nombre}. Equipo probado con el cliente.`, pruebas: { Pantalla: 'ok', Táctil: 'ok', Carga: 'ok' },
                pagos: { [venta]: { tipo: 'liquidacion', importe, metodo: 'efectivo', ticket: String(ticket), fecha: cierre.toISOString(), por: 'Rosa', devuelto: 0 } },
                entrega: { fecha: cierre.toISOString(), entrego: rosa, recibe: nombre, observaciones: '', importe, metodo: 'efectivo', ticket, estadoFinal: 'entregado' },
                finanzas: { ...f, cobrado: importe }, garantia: { id: folio, ...garantia }
            });
            paso('Equipo entregado', `Recibió ${nombre}`);
            poner(`garantias/${folio}`, { folio, clienteId: cliente, cliente: { nombre, telefono }, dispositivo, dispositivoId: d, servicio: s.nombre, servicioId: servicio, trabajoRealizado: o.trabajoRealizado, ...garantia, inicia: dia, atenciones: {}, createdAt: marca });
            poner(`ventas/${venta}`, {
                items: [{ producto: { id: null, clave: `SERVICIO-${folio}`, nombre: s.nombre, precioVenta: importe, precioCompra: f.costoTotal, esGranel: false }, cantidad: 1, subtotal: importe, deOrden: true }],
                total: importe, pago: importe, cambio: 0, metodoPago: 'efectivo', fecha: cierre.toISOString(), dia, numeroTicket: ticket,
                usuario: { ...rosa, rol: 'administrador' }, orden: { folio, tipo: 'entrega', cliente: nombre }, firma: venta, createdAt: marca
            });
        }
        poner(`dispositivos/${d}`, { clienteId: cliente, ...dispositivo, ultimaOrden: folio });
        poner(`ordenes/${folio}`, o);
    };

    orden({ cliente: 'ana', dispositivo: equipo('Motorola', 'Moto G60', 'Gris', '350000000000011'), servicio: 'bateria', problema: 'Se apaga con 30% de batería', dias: 82, estado: 'entregado', falla: 'Batería inflada', pieza: 'batG60', manoObra: 200, autorizada: true, usada: true, entregadaHace: 80 });
    orden({ cliente: 'beto', dispositivo: equipo('Apple', 'iPhone 11', 'Rojo', '350000000000012'), servicio: 'pantalla', problema: 'Pantalla estrellada', dias: 9, estado: 'entregado', falla: 'Display roto', pieza: 'pantIp11', manoObra: 350, autorizada: true, usada: true, entregadaHace: 7 });
    orden({ cliente: 'ana', dispositivo: equipo('Samsung', 'Galaxy A54', 'Negro', '350000000000013'), servicio: 'carga', problema: 'No carga', dias: 5, estado: 'esperando_refacciones', falla: 'Centro de carga dañado', pieza: 'cargaA54', manoObra: 300, autorizada: true, prometida: 3 });
    orden({ cliente: 'carla', dispositivo: equipo('Apple', 'iPhone 11', 'Blanco', '350000000000014'), servicio: 'bateria', problema: 'Dura muy poco la batería', dias: 2, estado: 'esperando_autorizacion', falla: 'Batería al 68%', pieza: 'batIp11', manoObra: 200, pendiente: true, accesorios: ['Funda'] });
    orden({ cliente: 'dario', dispositivo: equipo('Samsung', 'Galaxy A54', 'Verde', '350000000000015'), servicio: 'pantalla', problema: 'Se cayó y no se ve nada', dias: 1, estado: 'en_reparacion', falla: 'Display roto, táctil sin respuesta', pieza: 'pantA54', manoObra: 350, autorizada: true, usada: true, danos: ['pantalla', 'golpes'] });
    orden({ cliente: 'elena', dispositivo: equipo('Motorola', 'Moto G60', 'Azul', '350000000000016'), servicio: 'limpieza', problema: 'Se escucha muy bajo', dias: 1, estado: 'en_diagnostico', falla: 'Bocina obstruida' });
    orden({ cliente: 'beto', dispositivo: equipo('Xiaomi', 'Redmi Note 12', 'Negro', '350000000000017'), servicio: 'otro', problema: 'No enciende', dias: 0, estado: 'recibido', danos: ['carcasa'], accesorios: ['Cargador'] });

    lote.set(raiz.collection('contadores').doc('ordenes'), { siguiente: numero + 1 });
    lote.set(raiz.collection('contadores').doc('ventas'), { ultimoTicket: ticket });
    await lote.commit();
    return true;
}
