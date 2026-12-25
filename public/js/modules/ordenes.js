// ordenes.js - Órdenes de reparación: de la recepción a la entrega.
//
// Una orden es UN documento, users/{uid}/ordenes/{folio}, que guarda copia de
// los datos del cliente y del equipo: si después cambian, la orden conserva lo
// que se recibió. El folio es el id del documento, así que no puede repetirse:
//   · con conexión   F-0001   consecutivo, tomado en una transacción
//   · sin conexión   F-K7F-0001   lleva la serie del equipo (como los tickets)
//
// Cada cambio pasa por _aplicar(): con conexión es una transacción (dos equipos
// no se pisan) y sin conexión un lote que Firestore envía al volver la red. En la
// misma escritura van el historial de la orden y la auditoría, y también el
// movimiento de inventario si lo hay.
//
// El cobro se hace en «Realizar Venta»: ventas.js llama a prepararCobro() y la
// orden queda pagada (o entregada) en la misma escritura que guarda el ticket.

import { StorageManager, STORAGE_KEYS } from './storage.js';
import { Reloj } from './reloj.js';
import { mensajeDeError, codigoCompleto } from './errores.js';
import { serieDelDispositivo } from './ventas.js';
import { exigirSinCredenciales } from './privacidad.js';
import { LIMITES } from './limites.js';
import {
    leerNumero, redondearMoneda, redondearCantidad, errorNegocio, resultadoError, esErrorDeRed,
    perfilActual, sinDuplicar, sumarDiasISO, sinAcentos, esFechaISOValida
} from './util.js';
import {
    ESTADOS_SIN_ARREGLO, DANOS, nombreEstado, motivoCambioInvalido, trabajoAutorizado,
    cotizacionPendiente, cotizacionAutorizada, cotizacionesDe, totalCotizacion, totalOrden, cobradoOrden,
    saldoOrden, rentabilidadOrden, nombreDispositivo, textoDanos
} from './estadosOrden.js';

/** Días de órdenes cerradas que se tienen a la mano; las anteriores se consultan al buscarlas */
export const DIAS_CERRADAS = 60;
export const MAXIMO_FOTOS = 6;
const MAXIMO_REFACCIONES = 40;
const GRACIA_SINCRONIZACION_MS = 15000;
const INTENTOS_FOLIO = 25;

const CLAVE_PENDIENTES = uid => `saiteckfix.ordenesPendientes.${uid}`;
const CLAVE_CONTADOR   = uid => `saiteckfix.folioProvisional.${uid}`;

const leerLocal = (clave, porDefecto) => {
    try { return JSON.parse(localStorage.getItem(clave)) ?? porDefecto; } catch (_) { return porDefecto; }
};
const escribirLocal = (clave, valor) => {
    try { localStorage.setItem(clave, JSON.stringify(valor)); return true; } catch (_) { return false; }
};

const idCorto = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const dinero = n => `$${(Number(n) || 0).toFixed(2)}`;
const union = valor => firebase.firestore.FieldValue.arrayUnion(valor);
const borrarCampo = () => firebase.firestore.FieldValue.delete();

/** Texto recortado; si pasa del tope avisa en vez de cortarlo en silencio */
function texto(valor, maximo, etiqueta) {
    const t = String(valor ?? '').trim();
    if (t.length > maximo) throw errorNegocio(`${etiqueta} no puede pasar de ${maximo} caracteres`);
    return t;
}

export class OrdenesManager {
    constructor() {
        this.abiertas = [];
        this.cerradas = [];     // cerradas en los últimos DIAS_CERRADAS días
        this.estadoSync = { pendientes: 0, idsPendientes: [], desdeCache: false };
        this._detener = null;
        this._enCurso = new Set();
        this._auditoria = this._productos = this._taller = null;
    }

    setAuditoriaManager(mgr) { this._auditoria = mgr; }
    setProductosManager(mgr) { this._productos = mgr; }
    setTallerManager(mgr)    { this._taller = mgr; }

    // ─── LECTURA ─────────────────────────────────────────────────────────

    iniciarEscucha(callback) {
        const claves = ['ordenes:abiertas', 'ordenes:cerradas'];
        const grupo = { nombre: 'ordenes', claves };
        const avisar = () => callback?.();
        const abiertas = StorageManager.escuchar(STORAGE_KEYS.ORDENES, (lista, estado) => {
            this.abiertas = lista;
            this.estadoSync = estado;
            this._conciliarPendientes(lista, estado);
            avisar();
        }, { metadata: true, donde: [['abierta', '==', true]], orden: null, incremental: claves[0], grupo });
        const cerradas = StorageManager.escuchar(STORAGE_KEYS.ORDENES, (lista) => {
            this.cerradas = lista;
            avisar();
        }, {
            donde: [['cierreDia', '>=', sumarDiasISO(Reloj.dia(), -DIAS_CERRADAS)]],
            orden: ['cierreDia', 'desc'], incremental: claves[1], grupo
        });
        this._detener = () => { abiertas.detener(); cerradas.detener(); };
        return Promise.all([abiertas.primera, cerradas.primera]);
    }

    detenerEscucha() {
        this._detener?.();
        this._detener = null;
        this.abiertas = [];
        this.cerradas = [];
    }

    /** Órdenes a la mano (abiertas y cerradas recientes), la más nueva primero */
    obtenerTodas() {
        const porFolio = new Map([...this.cerradas, ...this.abiertas].map(o => [o.id, o]));
        return [...porFolio.values()].sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
    }

    obtenerPorFolio(folio) {
        return this.abiertas.find(o => o.id === folio) || this.cerradas.find(o => o.id === folio) || null;
    }

    /** Busca una orden aunque sea antigua (la pide al servidor si no está a la mano) */
    async cargarOrden(folio) {
        const local = this.obtenerPorFolio(folio);
        if (local) return local;
        const snap = await StorageManager.getDocRef(STORAGE_KEYS.ORDENES, folio).get();
        return snap.exists ? { ...snap.data(), id: snap.id } : null;
    }

    /** Todas las órdenes de un cliente, también las antiguas */
    async deCliente(clienteId) {
        const lista = await StorageManager.queryWhere(STORAGE_KEYS.ORDENES, 'clienteId', clienteId);
        return lista.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
    }

    dispositivosDe(clienteId) {
        return StorageManager.queryWhere(STORAGE_KEYS.DISPOSITIVOS, 'clienteId', clienteId);
    }

    /** Órdenes recibidas (o cerradas) entre dos días, ambos incluidos */
    porRango(desdeDia, hastaDia, campo = 'dia') {
        return StorageManager.leerRango(STORAGE_KEYS.ORDENES, campo, desdeDia, sumarDiasISO(hastaDia, 1));
    }

    /** Cuántas órdenes abiertas hay en cada estado */
    contarPorEstado() {
        const cuenta = {};
        for (const o of this.abiertas) cuenta[o.estado] = (cuenta[o.estado] || 0) + 1;
        return cuenta;
    }

    /**
     * Filtra las órdenes a la mano.
     * @param {{texto?, estado?, tecnicoId?, desde?, hasta?, cerradas?: boolean}} f
     */
    filtrar({ texto: buscado = '', estado = '', tecnicoId = '', desde = '', hasta = '' } = {}, lista = this.obtenerTodas()) {
        const palabras = sinAcentos(buscado).split(/\s+/).filter(Boolean);
        return lista.filter(o => {
            if (estado === 'abiertas' ? !o.abierta : estado === 'cerradas' ? o.abierta : estado && o.estado !== estado) return false;
            if (tecnicoId && (tecnicoId === 'sin' ? o.tecnico : o.tecnico?.id !== tecnicoId)) return false;
            if (desde && o.dia < desde) return false;
            if (hasta && o.dia > hasta) return false;
            if (!palabras.length) return true;
            const d = o.dispositivo || {};
            const contenido = sinAcentos([o.folio, o.cliente?.nombre, o.cliente?.telefono, d.tipo, d.marca, d.modelo, d.serie].join(' '));
            return palabras.every(p => contenido.includes(p));
        });
    }

    // ─── PERMISOS ────────────────────────────────────────────────────────

    _exigir(permiso, accion) {
        const usuarios = window.appInstance?.usuariosManager;
        if (usuarios?.tienePermiso && !usuarios.tienePermiso(permiso)) {
            throw errorNegocio(`Tu perfil no tiene permiso para ${accion}`);
        }
    }

    _registro(accion, detalle = '', cambio = {}) {
        const u = perfilActual();
        return {
            id: idCorto(), en: new Date().toISOString(), por: { id: u.id, nombre: u.nombre },
            accion, ...(detalle && { detalle: String(detalle).slice(0, 600) }), ...cambio
        };
    }

    // ─── GUARDAR UN CAMBIO ───────────────────────────────────────────────

    /**
     * Aplica un cambio a la orden. `preparar(orden, productos)` revisa los datos
     * VIGENTES y devuelve el plan; con conexión corre dentro de la transacción,
     * así que si otro equipo cambió algo se vuelve a revisar.
     * plan = {
     *   cambios:   campos a escribir (acepta rutas 'cotizaciones.abc'),
     *   historial: { accion, detalle?, antes?, despues? },
     *   auditoria: [tipo, detalles],
     *   stock:     [{ id, cantidad }]    negativo descuenta, positivo repone
     *   extra:     (escritor) => void    otras escrituras de la misma operación
     * }
     */
    async _aplicar(folio, preparar, { productos = [] } = {}) {
        const ref = StorageManager.getDocRef(STORAGE_KEYS.ORDENES, folio);
        const refsProducto = productos.map(id => [id, StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, id)]);

        const escribir = (escritor, plan, enLinea, vigentes) => {
            const { accion, detalle, ...cambio } = plan.historial;
            escritor.update(ref, {
                ...plan.cambios,
                historial: union(this._registro(accion, detalle, cambio)),
                updatedAt: StorageManager.marcaServidor()
            });
            for (const m of plan.stock || []) {
                escritor.update(StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, m.id), {
                    stock: enLinea
                        ? redondearCantidad((Number(vigentes.get(m.id)?.stock) || 0) + m.cantidad)
                        : StorageManager.incremento(m.cantidad),
                    updatedAt: StorageManager.marcaServidor()
                });
            }
            plan.extra?.(escritor);
            const [tipo, detalles] = plan.auditoria;
            this._auditoria?.registrarEn(escritor, tipo, { folio, ...detalles }, perfilActual());
        };

        if (StorageManager.hayRed()) {
            try {
                return await StorageManager.runTransaction(async tx => {
                    const snap = await tx.get(ref);
                    if (!snap.exists) throw errorNegocio('La orden no existe');
                    const vigentes = new Map();
                    for (const [id, r] of refsProducto) {
                        const p = await tx.get(r);
                        if (p.exists) vigentes.set(id, { ...p.data(), id });
                    }
                    const plan = preparar({ ...snap.data(), id: folio }, vigentes);
                    escribir(tx, plan, true, vigentes);
                    return { pendiente: false, plan };
                });
            } catch (error) {
                if (!esErrorDeRed(error)) throw error;   // se cayó la red: se guarda en el equipo
            }
        }
        if (!(await StorageManager.persistenciaActiva())) {
            throw errorNegocio('No hay conexión y este navegador no puede guardar cambios en el equipo. Espera a que vuelva el internet.');
        }
        const orden = this.obtenerPorFolio(folio);
        if (!orden) throw errorNegocio('Esta orden no está guardada en este equipo. Ábrela cuando vuelva el internet.');
        const vigentes = new Map(productos.map(id => [id, this._productos?.obtenerPorId(id)]).filter(([, p]) => p));
        const plan = preparar(orden, vigentes);
        const lote = StorageManager.lote();
        escribir(lote, plan, false, vigentes);
        await this._confirmarSinRed(lote, folio);
        return { pendiente: true, plan };
    }

    /** Envía el lote sin esperar; si el servidor lo rechaza al volver la red, se avisa */
    async _confirmarSinRed(lote, folio) {
        lote.commit().catch(error => {
            console.error(`[${codigoCompleto('ORD-009', error)}] Un cambio sin conexión de la orden ${folio} fue rechazado`, error);
            window.appInstance?.ordenesUI?.avisarCambioRechazado?.(folio, error);
        });
    }

    /** Envuelve una operación: doble clic, errores y mensaje de éxito */
    async _operar(llave, codigo, mensajeError, mensajeExito, tarea) {
        return sinDuplicar(this._enCurso, llave, async () => {
            try {
                const r = await tarea();
                return {
                    success: true, ...r,
                    message: r?.pendiente ? `${mensajeExito}. Se sincroniza cuando vuelva internet.` : mensajeExito
                };
            } catch (error) {
                return { ...resultadoError(error, mensajeError, codigo), ...(error?.sinExistencias && { sinExistencias: true }) };
            }
        });
    }

    _abierta(orden) {
        if (orden.abierta === false) throw errorNegocio('La orden ya está cerrada y no se puede modificar');
    }

    // ─── RECEPCIÓN ───────────────────────────────────────────────────────

    _limpiarDispositivo(d = {}) {
        const limpio = {
            tipo:   texto(d.tipo || 'Celular', 30, 'El tipo de equipo'),
            marca:  texto(d.marca, 40, 'La marca'),
            modelo: texto(d.modelo, 60, 'El modelo'),
            color:  texto(d.color, 30, 'El color'),
            serie:  texto(d.serie, 40, 'La serie o IMEI')
        };
        if (!limpio.marca && !limpio.modelo) throw errorNegocio('Escribe la marca o el modelo del equipo');
        return limpio;
    }

    _limpiarRecepcion(datos) {
        const problema = texto(datos.problema, 600, 'El problema');
        if (!problema) throw errorNegocio('Escribe qué problema reporta el cliente');
        const fechaEstimada = datos.fechaEstimada || '';
        if (fechaEstimada && !esFechaISOValida(fechaEstimada)) throw errorNegocio('La fecha estimada no es válida');
        const limpio = {
            dispositivo: this._limpiarDispositivo(datos.dispositivo),
            accesorios: [...new Set((datos.accesorios || []).map(a => texto(a, 40, 'El accesorio')).filter(Boolean))].slice(0, 15),
            danos: (datos.danos || []).filter(d => DANOS[d]),
            estadoFisico: texto(datos.estadoFisico, 400, 'El estado físico'),
            problema,
            observacionesCliente: texto(datos.observacionesCliente, 600, 'Las observaciones'),
            fechaEstimada
        };
        exigirSinCredenciales(limpio.problema, limpio.estadoFisico, limpio.observacionesCliente, limpio.accesorios, Object.values(limpio.dispositivo));
        return limpio;
    }

    /** Revisa los datos de la recepción sin guardar nada */
    revisarRecepcion(datos) {
        try { this._limpiarRecepcion(datos); return { success: true }; }
        catch (error) { return resultadoError(error, 'No se pudo revisar la orden', 'ORD-001'); }
    }

    /**
     * Registra una orden nueva.
     * @param {object} datos  cliente {id, nombre, telefono, correo}, dispositivo,
     *   dispositivoId?, problema, servicioId?, tecnico?, fotos? [dataURL],
     *   garantia? (la garantía que se va a revisar)
     */
    async crear(datos) {
        return sinDuplicar(this._enCurso, 'crear', async () => {
            try {
                this._exigir('ordenes_recibir', 'recibir equipos');
                if (!datos.cliente?.id) throw errorNegocio('Elige o registra al cliente');
                const recepcion = this._limpiarRecepcion(datos);
                const servicio = datos.servicioId ? this._taller?.obtenerServicio(datos.servicioId) : null;
                const garantia = datos.garantia || null;
                const usuario = perfilActual();
                const dispositivoRef = StorageManager.getDocRef(STORAGE_KEYS.DISPOSITIVOS, datos.dispositivoId || undefined);
                const fotos = (datos.fotos || []).slice(0, MAXIMO_FOTOS);
                const orden = {
                    tipo: garantia ? 'garantia' : 'reparacion',
                    ...(garantia && { garantiaDe: { garantiaId: garantia.id, folio: garantia.folio }, garantiaProcede: null }),
                    clienteId: datos.cliente.id,
                    cliente: {
                        id: datos.cliente.id, nombre: datos.cliente.nombre,
                        telefono: datos.cliente.telefono || '', correo: datos.cliente.correo || ''
                    },
                    dispositivoId: dispositivoRef.id,
                    ...recepcion,
                    servicioId: servicio?.id || '', servicioNombre: servicio?.nombre || '',
                    costoManoObra: Number(servicio?.costo) || 0,
                    requiereAutorizacion: garantia ? true : this._taller?.exigeAutorizacion(servicio?.id) !== false,
                    tecnico: datos.tecnico?.id ? { id: datos.tecnico.id, nombre: datos.tecnico.nombre } : null,
                    estado: 'recibido', abierta: true,
                    fecha: new Date().toISOString(), dia: Reloj.dia(),
                    recibio: { id: usuario.id, nombre: usuario.nombre },
                    diagnostico: null, autorizado: null, trabajoRealizado: '',
                    cotizaciones: {}, refacciones: {}, pagos: {}, pruebas: {},
                    fotos: fotos.length
                };
                orden.historial = [this._registro('Equipo recibido', garantia ? `Revisión de garantía de la orden ${garantia.folio}` : recepcion.problema)];

                const escribir = (escritor, folio) => {
                    escritor.set(StorageManager.getDocRef(STORAGE_KEYS.ORDENES, folio), {
                        folio, ...orden,
                        createdAt: StorageManager.marcaServidor(), updatedAt: StorageManager.marcaServidor()
                    });
                    escritor.set(dispositivoRef, {
                        clienteId: datos.cliente.id, ...recepcion.dispositivo, ultimaOrden: folio,
                        updatedAt: StorageManager.marcaServidor()
                    }, { merge: true });
                    fotos.forEach(f => this._escribirFoto(escritor, folio, f));
                    if (garantia) {
                        escritor.update(StorageManager.getDocRef(STORAGE_KEYS.GARANTIAS, garantia.id), {
                            [`atenciones.${folio}`]: { fecha: orden.dia, procede: null, resultado: '' },
                            updatedAt: StorageManager.marcaServidor()
                        });
                    }
                    this._auditoria?.registrarEn(escritor, garantia ? 'GARANTIA_REVISAR' : 'ORDEN_CREAR', {
                        folio, cliente: orden.cliente.nombre, equipo: nombreDispositivo(orden.dispositivo), problema: orden.problema
                    }, usuario);
                };

                let folio, pendiente = false;
                if (StorageManager.hayRed()) {
                    try { folio = await this._crearEnLinea(escribir); }
                    catch (error) { if (!esErrorDeRed(error)) throw error; }
                }
                if (!folio) {
                    folio = await this._crearSinConexion(escribir, { ...datos, dispositivoId: dispositivoRef.id });
                    pendiente = true;
                }
                return {
                    success: true, folio, pendiente, orden: { ...orden, folio, id: folio },
                    message: pendiente
                        ? `Orden ${folio} guardada en este equipo. Se sincroniza cuando vuelva internet.`
                        : `Orden ${folio} registrada`
                };
            } catch (error) {
                return resultadoError(error, 'No se pudo registrar la orden', 'ORD-001');
            }
        });
    }

    _crearEnLinea(escribir) {
        const contadorRef = StorageManager.getDocRef('contadores', 'ordenes');
        return StorageManager.runTransaction(async tx => {
            const contador = await tx.get(contadorRef);
            let n = contador.exists ? Number(contador.data().siguiente) || 1 : 1;
            for (let i = 0; i < INTENTOS_FOLIO; i++, n++) {
                const folio = `F-${String(n).padStart(4, '0')}`;
                if ((await tx.get(StorageManager.getDocRef(STORAGE_KEYS.ORDENES, folio))).exists) continue;
                tx.set(contadorRef, { siguiente: n + 1, updatedAt: StorageManager.marcaServidor() }, { merge: true });
                escribir(tx, folio);
                return folio;
            }
            throw errorNegocio('No se pudo asignar un folio. Inténtalo de nuevo.');
        });
    }

    async _crearSinConexion(escribir, datos) {
        if (!(await StorageManager.persistenciaActiva())) {
            throw errorNegocio('No hay conexión y este navegador no puede guardar órdenes en el equipo. Espera a que vuelva el internet.');
        }
        const uid = window.currentUser?.uid;
        const siguiente = (Number(leerLocal(CLAVE_CONTADOR(uid), 0)) || 0) + 1;
        const numero = escribirLocal(CLAVE_CONTADOR(uid), siguiente) ? siguiente : Number(String(Date.now()).slice(-4));
        const folio = `F-${serieDelDispositivo()}-${String(numero).padStart(4, '0')}`;
        // Copia para volver a registrarla si el servidor no la acepta (las fotos pesan mucho y no se copian)
        const { fotos, ...sinFotos } = datos;
        escribirLocal(CLAVE_PENDIENTES(uid), [...this._pendientes(), { folio, datos: sinFotos, guardadaEn: Date.now() }]);
        const lote = StorageManager.lote();
        escribir(lote, folio);
        lote.commit().then(() => this._quitarPendiente(folio), error => this._rechazada(folio, error));
        return folio;
    }

    // ── Órdenes creadas sin conexión: seguimiento ──

    _pendientes() { return leerLocal(CLAVE_PENDIENTES(window.currentUser?.uid), []); }
    _guardarPendientes(lista) { escribirLocal(CLAVE_PENDIENTES(window.currentUser?.uid), lista); }
    _quitarPendiente(folio) { this._guardarPendientes(this._pendientes().filter(p => p.folio !== folio)); }

    ordenesRechazadas() { return this._pendientes().filter(p => p.rechazada); }

    async _rechazada(folio, error) {
        try {
            const snap = await StorageManager.getDocRef(STORAGE_KEYS.ORDENES, folio).get({ source: 'server' });
            const enviada = this._pendientes().find(p => p.folio === folio);
            if (snap.exists && enviada && snap.data().clienteId === enviada.datos.cliente?.id && snap.data().problema === enviada.datos.problema) {
                this._quitarPendiente(folio);
                return;
            }
        } catch (_) { return; /* sin red de nuevo: se revisa en la próxima sincronización */ }
        const lista = this._pendientes();
        const p = lista.find(x => x.folio === folio);
        if (!p || p.rechazada) return;
        p.rechazada = true;
        this._guardarPendientes(lista);
        console.error(`[${codigoCompleto('ORD-010', error)}] El servidor no aceptó la orden ${folio}`, error);
        window.appInstance?.ordenesUI?.avisarOrdenRechazada?.(p);
    }

    /** Tras recargar la página se pierde el aviso del envío: se compara con el servidor */
    _conciliarPendientes(ordenes, estado) {
        if (!estado || estado.desdeCache || this._pendientes().length === 0) return;
        for (const p of this._pendientes()) {
            if (p.rechazada || estado.idsPendientes?.includes(p.folio)) continue;
            if (ordenes.some(o => o.id === p.folio)) this._quitarPendiente(p.folio);
            else if (estado.pendientes === 0 && Date.now() - p.guardadaEn > GRACIA_SINCRONIZACION_MS) this._rechazada(p.folio, null);
        }
    }

    /** Vuelve a registrar una orden que el servidor no aceptó; recibe un folio nuevo */
    async reintentarRechazada(folio) {
        const p = this.ordenesRechazadas().find(x => x.folio === folio);
        if (!p) return { success: false, message: 'Esa orden ya no está pendiente' };
        const r = await this.crear(p.datos);
        if (r.success) this._quitarPendiente(folio);
        return r;
    }

    descartarRechazada(folio) { this._quitarPendiente(folio); }

    /** Corrige los datos de la recepción. El historial guarda qué decía antes. */
    async editarRecepcion(folio, datos) {
        return this._operar(`editar:${folio}`, 'ORD-002', 'No se pudieron guardar los cambios', 'Orden actualizada', async () => {
            this._exigir('ordenes_recibir', 'editar la recepción');
            const nuevo = this._limpiarRecepcion(datos);
            const tecnico = datos.tecnico?.id ? { id: datos.tecnico.id, nombre: datos.tecnico.nombre } : null;
            const servicio = datos.servicioId ? this._taller?.obtenerServicio(datos.servicioId) : null;
            return this._aplicar(folio, (orden) => {
                this._abierta(orden);
                const resumen = o => ({
                    Equipo: `${o.dispositivo.tipo} ${nombreDispositivo(o.dispositivo)} ${o.dispositivo.color} ${o.dispositivo.serie}`.replace(/\s+/g, ' ').trim(),
                    Problema: o.problema, Accesorios: (o.accesorios || []).join(', '), Daños: textoDanos(o.danos),
                    'Estado físico': o.estadoFisico, Observaciones: o.observacionesCliente,
                    'Fecha estimada': o.fechaEstimada, Técnico: o.tecnico?.nombre || 'Sin asignar', Servicio: o.servicioNombre
                });
                const cambios = { ...nuevo, tecnico };
                // Con cotización ya hecha, el servicio lo define la cotización
                if (!Object.keys(orden.cotizaciones || {}).length && (servicio?.id || '') !== orden.servicioId) {
                    Object.assign(cambios, {
                        servicioId: servicio?.id || '', servicioNombre: servicio?.nombre || '', costoManoObra: Number(servicio?.costo) || 0,
                        ...(orden.tipo !== 'garantia' && !trabajoAutorizado(orden) && {
                            requiereAutorizacion: this._taller?.exigeAutorizacion(servicio?.id) !== false
                        })
                    });
                }
                const antes = resumen(orden), despues = resumen({ ...orden, ...cambios });
                const distintos = Object.keys(antes).filter(k => antes[k] !== despues[k]);
                if (!distintos.length) throw errorNegocio('No hay cambios que guardar');
                const lista = o => distintos.map(k => `${k}: ${o[k] || '(vacío)'}`).join(' · ').slice(0, 900);
                return {
                    cambios,
                    historial: { accion: 'Datos de recepción corregidos', antes: lista(antes), despues: lista(despues) },
                    auditoria: ['ORDEN_EDITAR', { cambios: distintos.join(', ') }]
                };
            });
        });
    }

    async asignarTecnico(folio, tecnico) {
        return this._operar(`tecnico:${folio}`, 'ORD-002', 'No se pudo asignar el técnico', 'Técnico asignado', async () => {
            this._exigir('ordenes_gestionar', 'asignar técnicos');
            return this._aplicar(folio, (orden) => {
                this._abierta(orden);
                const nuevo = tecnico?.id ? { id: tecnico.id, nombre: tecnico.nombre } : null;
                return {
                    cambios: { tecnico: nuevo },
                    historial: { accion: 'Técnico asignado', antes: orden.tecnico?.nombre || 'Sin asignar', despues: nuevo?.nombre || 'Sin asignar' },
                    auditoria: ['ORDEN_EDITAR', { tecnico: nuevo?.nombre || 'Sin asignar' }]
                };
            });
        });
    }

    // ─── FOTOS ───────────────────────────────────────────────────────────

    _escribirFoto(escritor, folio, datosURL) {
        escritor.set(StorageManager.getDocRef(STORAGE_KEYS.FOTOS), {
            ordenId: folio, datos: datosURL, en: new Date().toISOString(),
            por: perfilActual().nombre, createdAt: StorageManager.marcaServidor()
        });
    }

    async agregarFotos(folio, fotos) {
        return this._operar(`fotos:${folio}`, 'ORD-003', 'No se pudieron guardar las fotos', 'Fotos guardadas', async () => {
            this._exigir('ordenes_recibir', 'agregar fotos');
            return this._aplicar(folio, (orden) => {
                this._abierta(orden);
                const total = (Number(orden.fotos) || 0) + fotos.length;
                if (total > MAXIMO_FOTOS) throw errorNegocio(`Cada orden admite hasta ${MAXIMO_FOTOS} fotos`);
                return {
                    cambios: { fotos: total },
                    historial: { accion: 'Fotos agregadas', detalle: `${fotos.length} foto(s), estado: ${nombreEstado(orden.estado)}` },
                    auditoria: ['ORDEN_FOTOS', { cantidad: fotos.length }],
                    extra: (escritor) => fotos.forEach(f => this._escribirFoto(escritor, folio, f))
                };
            });
        });
    }

    /** Las fotos se descargan solo al abrirlas: pesan más que la orden */
    async fotosDe(folio) {
        const fotos = await StorageManager.queryWhere(STORAGE_KEYS.FOTOS, 'ordenId', folio);
        return fotos.sort((a, b) => String(a.en).localeCompare(String(b.en)));
    }

    // ─── DIAGNÓSTICO Y ESTADOS ───────────────────────────────────────────

    /** @param {string|null} base `en` del diagnóstico que se estaba editando: detecta que otro lo cambió */
    async guardarDiagnostico(folio, datos, base = null) {
        return this._operar(`diagnostico:${folio}`, 'ORD-004', 'No se pudo guardar el diagnóstico', 'Diagnóstico guardado', async () => {
            this._exigir('ordenes_reparar', 'registrar diagnósticos');
            const d = {
                falla:         texto(datos.falla, 600, 'La falla'),
                causa:         texto(datos.causa, 600, 'La causa'),
                pruebas:       texto(datos.pruebas, 600, 'Las pruebas'),
                componentes:   texto(datos.componentes, 400, 'Los componentes'),
                solucion:      texto(datos.solucion, 600, 'La solución'),
                refacciones:   texto(datos.refacciones, 400, 'Las refacciones'),
                observaciones: texto(datos.observaciones, 600, 'Las observaciones')
            };
            if (!d.falla) throw errorNegocio('Escribe la falla que encontraste');
            exigirSinCredenciales(Object.values(d));
            const u = perfilActual();
            return this._aplicar(folio, (orden) => {
                this._abierta(orden);
                const previo = orden.diagnostico;
                if ((previo?.en || null) !== base) throw errorNegocio('Otra persona cambió el diagnóstico mientras lo editabas. Vuelve a abrirlo.');
                const legible = x => ['falla', 'causa', 'pruebas', 'componentes', 'solucion', 'refacciones', 'observaciones']
                    .filter(k => x?.[k]).map(k => `${k}: ${x[k]}`).join(' · ').slice(0, 900);
                const avanzar = ['recibido', 'pendiente_diagnostico'].includes(orden.estado);
                return {
                    cambios: {
                        diagnostico: { ...d, en: new Date().toISOString(), por: { id: u.id, nombre: u.nombre } },
                        ...(avanzar && { estado: 'en_diagnostico' })
                    },
                    historial: previo
                        ? { accion: 'Diagnóstico modificado', antes: legible(previo), despues: legible(d) }
                        : { accion: 'Diagnóstico registrado', detalle: legible(d) },
                    auditoria: ['ORDEN_DIAGNOSTICO', { falla: d.falla }]
                };
            });
        });
    }

    async cambiarEstado(folio, nuevo, { nota = '', cargoRevision = 0 } = {}) {
        return this._operar(`estado:${folio}`, 'ORD-005', 'No se pudo cambiar el estado', `Orden en «${nombreEstado(nuevo)}»`, async () => {
            this._exigir(nuevo === 'cancelado' ? 'ordenes_gestionar' : 'ordenes_reparar',
                nuevo === 'cancelado' ? 'cancelar órdenes' : 'cambiar el estado de las órdenes');
            const detalle = texto(nota, 400, 'La nota');
            exigirSinCredenciales(detalle);
            const cargo = redondearMoneda(leerNumero(cargoRevision === '' ? 0 : cargoRevision));
            if (!(cargo >= 0 && cargo <= LIMITES.precio)) throw errorNegocio('El cobro por revisión no es válido');
            return this._aplicar(folio, (orden) => {
                const motivo = motivoCambioInvalido(orden, nuevo);
                if (motivo) throw errorNegocio(motivo);
                return {
                    cambios: { estado: nuevo, ...(ESTADOS_SIN_ARREGLO.includes(nuevo) && { cargoRevision: cargo }) },
                    historial: {
                        accion: 'Cambio de estado', antes: nombreEstado(orden.estado), despues: nombreEstado(nuevo),
                        ...(detalle && { detalle })
                    },
                    auditoria: ['ORDEN_ESTADO', { antes: nombreEstado(orden.estado), despues: nombreEstado(nuevo), ...(detalle && { nota: detalle }) }]
                };
            });
        });
    }

    async guardarTrabajo(folio, { trabajoRealizado, pruebas }) {
        return this._operar(`trabajo:${folio}`, 'ORD-005', 'No se pudo guardar el trabajo realizado', 'Trabajo guardado', async () => {
            this._exigir('ordenes_reparar', 'registrar el trabajo realizado');
            const trabajo = texto(trabajoRealizado, 800, 'El trabajo realizado');
            exigirSinCredenciales(trabajo);
            const resultados = Object.fromEntries(Object.entries(pruebas || {})
                .filter(([, v]) => ['ok', 'falla', 'na'].includes(v)).map(([k, v]) => [String(k).slice(0, 40), v]));
            const legible = x => Object.entries(x || {}).map(([k, v]) => `${k}: ${{ ok: 'bien', falla: 'con falla', na: 'no aplica' }[v]}`).join(', ');
            return this._aplicar(folio, (orden) => {
                this._abierta(orden);
                if (trabajo && !trabajoAutorizado(orden)) throw errorNegocio('Falta la autorización del cliente para registrar trabajo');
                return {
                    cambios: { trabajoRealizado: trabajo, pruebas: resultados },
                    historial: {
                        accion: 'Trabajo y pruebas registrados',
                        antes: [orden.trabajoRealizado, legible(orden.pruebas)].filter(Boolean).join(' · ') || '(vacío)',
                        despues: [trabajo, legible(resultados)].filter(Boolean).join(' · ') || '(vacío)'
                    },
                    auditoria: ['ORDEN_TRABAJO', { trabajo: trabajo || '(vacío)' }]
                };
            });
        });
    }

    // ─── COTIZACIÓN Y AUTORIZACIÓN ───────────────────────────────────────

    /**
     * Registra una cotización con el TOTAL de la reparación. Si ya había una
     * autorizada, sigue vigente hasta que el cliente responda la nueva.
     */
    async cotizar(folio, datos) {
        return this._operar(`cotizar:${folio}`, 'ORD-006', 'No se pudo guardar la cotización', 'Cotización guardada', async () => {
            this._exigir('ordenes_cotizar', 'cotizar');
            const servicio = datos.servicioId ? this._taller?.obtenerServicio(datos.servicioId) : null;
            const leer = (v, etiqueta) => {
                const n = redondearMoneda(leerNumero(v === '' || v == null ? 0 : v));
                if (!(n >= 0 && n <= LIMITES.precio)) throw errorNegocio(`${etiqueta} no es válido`);
                return n;
            };
            const refacciones = (datos.refacciones || []).map(r => {
                const cantidad = leerNumero(r.cantidad);
                if (!(Number.isInteger(cantidad) && cantidad > 0 && cantidad <= 999)) throw errorNegocio(`La cantidad de "${r.nombre}" debe ser un número entero mayor a 0`);
                const nombre = texto(r.nombre, LIMITES.nombreProducto, 'La refacción');
                if (!nombre) throw errorNegocio('Escribe el nombre de cada refacción');
                return { productoId: r.productoId || '', nombre, cantidad, precio: leer(r.precio, `El precio de "${nombre}"`) };
            });
            if (refacciones.length > MAXIMO_REFACCIONES) throw errorNegocio(`Una cotización admite hasta ${MAXIMO_REFACCIONES} refacciones`);
            const c = {
                servicioId: servicio?.id || '',
                servicio: texto(datos.servicio || servicio?.nombre || 'Reparación', 80, 'El servicio') || 'Reparación',
                manoObra: leer(datos.manoObra, 'La mano de obra'),
                costoManoObra: Number(servicio?.costo) || 0,
                refacciones,
                descuento: leer(datos.descuento, 'El descuento'),
                tiempo: texto(datos.tiempo, 60, 'El tiempo estimado'),
                observaciones: texto(datos.observaciones, 600, 'Las observaciones')
            };
            exigirSinCredenciales(c.servicio, c.observaciones);
            c.total = totalCotizacion(c);
            if (c.total < 0) throw errorNegocio('El descuento no puede ser mayor que el total');
            if (c.total === 0 && c.descuento === 0) throw errorNegocio('Escribe el precio de la mano de obra o de las refacciones');
            const u = perfilActual();
            const id = idCorto();
            return this._aplicar(folio, (orden) => {
                this._abierta(orden);
                if (orden.garantiaProcede === true) throw errorNegocio('La garantía cubre esta reparación: no se cobra. Si no procede, cámbialo antes de cotizar.');
                if (orden.tipo === 'garantia' && orden.garantiaProcede == null) throw errorNegocio('Primero decide si la garantía procede');
                if (c.total < cobradoOrden(orden)) throw errorNegocio(`El cliente ya pagó ${dinero(cobradoOrden(orden))}: la cotización no puede ser menor`);
                const numero = cotizacionesDe(orden).reduce((m, x) => Math.max(m, x.numero || 0), 0) + 1;
                const exenta = orden.requiereAutorizacion === false && !orden.autorizado;
                const ahora = new Date().toISOString();
                const pendiente = cotizacionPendiente(orden);
                const cambios = {
                    [`cotizaciones.${id}`]: {
                        ...c, numero, creada: ahora, por: { id: u.id, nombre: u.nombre }, estado: exenta ? 'autorizada' : 'pendiente',
                        ...(exenta && { resolucion: { fecha: ahora, medio: 'Servicio sin autorización previa', observaciones: '', importe: c.total, por: u.nombre } })
                    },
                    ...(pendiente && { [`cotizaciones.${pendiente.id}.estado`]: 'reemplazada' }),
                    ...(c.servicioId && { servicioId: c.servicioId, servicioNombre: c.servicio }),
                    ...(exenta
                        ? { autorizado: { cotizacionId: id, importe: c.total, fecha: ahora } }
                        : { estado: 'esperando_autorizacion', ...(!orden.autorizado ? {} : { estadoPrevio: orden.estado === 'esperando_autorizacion' ? orden.estadoPrevio || 'en_reparacion' : orden.estado }) })
                };
                return {
                    cambios,
                    historial: { accion: orden.autorizado ? 'Cotización adicional' : 'Cotización registrada', detalle: `#${numero} ${c.servicio}: ${dinero(c.total)}` },
                    auditoria: ['ORDEN_COTIZAR', { cotizacion: `#${numero}`, servicio: c.servicio, total: dinero(c.total) }]
                };
            });
        });
    }

    /** Anota la respuesta del cliente a la cotización pendiente */
    async resolverCotizacion(folio, cotizacionId, { autoriza, medio = 'En el mostrador', observaciones = '' }) {
        return this._operar(`resolver:${folio}`, 'ORD-006', 'No se pudo registrar la respuesta',
            autoriza ? 'Reparación autorizada' : 'Rechazo registrado', async () => {
                this._exigir('ordenes_cotizar', 'registrar autorizaciones');
                const obs = texto(observaciones, 400, 'Las observaciones');
                exigirSinCredenciales(obs);
                const u = perfilActual();
                return this._aplicar(folio, (orden) => {
                    this._abierta(orden);
                    const c = orden.cotizaciones?.[cotizacionId];
                    if (!c || c.estado !== 'pendiente') throw errorNegocio('Esa cotización ya no está pendiente. Vuelve a abrir la orden.');
                    const ahora = new Date().toISOString();
                    const cambios = {
                        [`cotizaciones.${cotizacionId}.estado`]: autoriza ? 'autorizada' : 'rechazada',
                        [`cotizaciones.${cotizacionId}.resolucion`]: {
                            fecha: ahora, medio: texto(medio, 40, 'El medio'), observaciones: obs, importe: c.total, por: u.nombre
                        }
                    };
                    if (autoriza) {
                        cambios.autorizado = { cotizacionId, importe: c.total, fecha: ahora };
                        if (orden.autorizado?.cotizacionId) cambios[`cotizaciones.${orden.autorizado.cotizacionId}.estado`] = 'reemplazada';
                        cambios.estado = this._faltanRefacciones(c, orden).length ? 'esperando_refacciones'
                            : orden.autorizado ? orden.estadoPrevio || 'en_reparacion' : 'listo_reparacion';
                    } else {
                        // Con una autorización anterior el trabajo ya aceptado continúa
                        cambios.estado = orden.autorizado ? orden.estadoPrevio || 'en_reparacion' : 'sin_reparacion';
                        if (!orden.autorizado) cambios.cargoRevision = 0;
                    }
                    return {
                        cambios,
                        historial: {
                            accion: autoriza ? 'Cliente autorizó' : 'Cliente rechazó',
                            detalle: `Cotización #${c.numero} por ${dinero(c.total)} · ${medio}${obs ? ` · ${obs}` : ''}`,
                            antes: nombreEstado(orden.estado), despues: nombreEstado(cambios.estado)
                        },
                        auditoria: [autoriza ? 'ORDEN_AUTORIZAR' : 'ORDEN_RECHAZAR', { cotizacion: `#${c.numero}`, importe: dinero(c.total), medio }]
                    };
                });
            });
    }

    /** Refacciones cotizadas que no alcanzan en el inventario (sin contar lo ya usado en la orden) */
    _faltanRefacciones(cotizacion, orden) {
        const usado = {};
        for (const r of Object.values(orden?.refacciones || {})) usado[r.productoId] = (usado[r.productoId] || 0) + r.cantidad;
        return (cotizacion?.refacciones || []).filter(r => {
            if (!r.productoId) return false;
            const p = this._productos?.obtenerPorId(r.productoId);
            return (Number(p?.stock) || 0) < r.cantidad - (usado[r.productoId] || 0);
        });
    }

    faltanRefacciones(orden) { return this._faltanRefacciones(cotizacionAutorizada(orden), orden); }

    // ─── REFACCIONES (descuentan inventario) ─────────────────────────────

    /**
     * Usa una pieza del inventario en la orden. Los consumibles (pegamento,
     * alcohol…) se pueden usar desde el diagnóstico; una refacción necesita la
     * autorización del cliente.
     */
    async usarRefaccion(folio, { productoId, cantidad = 1, consumible = false, sinExistencias = false }) {
        return this._operar(`usar:${folio}:${productoId}`, 'ORD-007', 'No se pudo usar la refacción', 'Refacción descontada del inventario', async () => {
            this._exigir('ordenes_reparar', 'usar refacciones');
            const n = leerNumero(cantidad);
            if (!(n > 0 && n <= 999)) throw errorNegocio('La cantidad debe ser mayor a 0');
            const id = idCorto();
            const u = perfilActual();
            return this._aplicar(folio, (orden, productos) => {
                this._abierta(orden);
                if (ESTADOS_SIN_ARREGLO.includes(orden.estado)) throw errorNegocio('Esta orden ya no se va a reparar');
                if (!consumible && !trabajoAutorizado(orden)) throw errorNegocio('Falta la autorización del cliente para usar refacciones');
                if (Object.keys(orden.refacciones || {}).length >= MAXIMO_REFACCIONES) throw errorNegocio(`Una orden admite hasta ${MAXIMO_REFACCIONES} refacciones`);
                const p = productos.get(productoId);
                if (!p) throw errorNegocio('La refacción ya no existe en el inventario');
                if (!p.esGranel && !Number.isInteger(n)) throw errorNegocio('La cantidad debe ser un número entero');
                const disponible = Math.max(0, Number(p.stock) || 0);
                if (n > disponible && !(sinExistencias && window.configuracionManager?.permitirVentaSinExistencias?.() !== false)) {
                    throw errorNegocio(`Solo hay ${disponible} de "${p.nombre}"`, { sinExistencias: true });
                }
                return {
                    cambios: {
                        [`refacciones.${id}`]: {
                            productoId, nombre: p.nombre, clave: p.clave, cantidad: n,
                            costo: Number(p.precioCompra) || 0, precio: Number(p.precioVenta) || 0,
                            consumible: consumible === true, en: new Date().toISOString(), por: u.nombre
                        }
                    },
                    stock: [{ id: productoId, cantidad: -n }],
                    historial: {
                        accion: consumible ? 'Consumible usado' : 'Refacción usada',
                        detalle: `${p.nombre} ×${n}${n > disponible ? ' (sin existencias registradas: por conciliar)' : ''}`
                    },
                    auditoria: ['ORDEN_REFACCION_USAR', { producto: p.nombre, cantidad: n, consumible: consumible ? 'Sí' : 'No' }]
                };
            }, { productos: [productoId] });
        });
    }

    /** Quita una pieza de la orden y la regresa al inventario (si se dañó, después se da de baja en Productos) */
    async quitarRefaccion(folio, refaccionId) {
        const orden = this.obtenerPorFolio(folio);
        const productoId = orden?.refacciones?.[refaccionId]?.productoId;
        return this._operar(`quitar:${folio}:${refaccionId}`, 'ORD-007', 'No se pudo quitar la refacción', 'Refacción devuelta al inventario', async () => {
            this._exigir('ordenes_reparar', 'quitar refacciones');
            if (!productoId) throw errorNegocio('Esa refacción ya no está en la orden');
            return this._aplicar(folio, (o, productos) => {
                this._abierta(o);
                const r = o.refacciones?.[refaccionId];
                if (!r) throw errorNegocio('Esa refacción ya no está en la orden');
                const existe = productos.has(productoId);
                return {
                    cambios: { [`refacciones.${refaccionId}`]: borrarCampo() },
                    stock: existe ? [{ id: productoId, cantidad: r.cantidad }] : [],
                    historial: { accion: 'Refacción devuelta', detalle: `${r.nombre} ×${r.cantidad}${existe ? '' : ' (el producto ya no existe: no se repuso)'}` },
                    auditoria: ['ORDEN_REFACCION_QUITAR', { producto: r.nombre, cantidad: r.cantidad }]
                };
            }, { productos: [productoId] });
        });
    }

    // ─── GARANTÍA: ¿PROCEDE? ─────────────────────────────────────────────

    async resolverGarantia(folio, { procede, motivo = '' }) {
        return this._operar(`garantia:${folio}`, 'ORD-008', 'No se pudo guardar la decisión',
            procede ? 'La garantía procede: la reparación no se cobra' : 'La garantía no procede: cotiza la reparación', async () => {
                this._exigir('garantias', 'atender garantías');
                const razon = texto(motivo, 400, 'El motivo');
                exigirSinCredenciales(razon);
                if (!procede && !razon) throw errorNegocio('Escribe por qué no procede la garantía');
                return this._aplicar(folio, (orden) => {
                    this._abierta(orden);
                    if (orden.tipo !== 'garantia') throw errorNegocio('Esta orden no es una revisión de garantía');
                    if (orden.autorizado) throw errorNegocio('El cliente ya autorizó una cotización en esta orden');
                    if (Object.values(orden.refacciones || {}).some(r => !r.consumible) && !procede) {
                        throw errorNegocio('Ya se usaron refacciones con la garantía. Devuélvelas al inventario antes de cambiar la decisión.');
                    }
                    return {
                        cambios: {
                            garantiaProcede: procede === true, garantiaMotivo: razon,
                            estado: procede ? 'listo_reparacion' : 'en_diagnostico'
                        },
                        historial: { accion: procede ? 'Garantía aceptada' : 'Garantía rechazada', ...(razon && { detalle: razon }) },
                        auditoria: ['GARANTIA_RESOLVER', { procede: procede ? 'Sí' : 'No', ordenOriginal: orden.garantiaDe?.folio, ...(razon && { motivo: razon }) }],
                        extra: (escritor) => escritor.update(StorageManager.getDocRef(STORAGE_KEYS.GARANTIAS, orden.garantiaDe.garantiaId), {
                            [`atenciones.${folio}.procede`]: procede === true,
                            [`atenciones.${folio}.resultado`]: razon || 'En reparación por garantía',
                            updatedAt: StorageManager.marcaServidor()
                        })
                    };
                });
            });
    }

    // ─── COBRO Y ENTREGA ─────────────────────────────────────────────────

    /** Motivo por el que el equipo no se puede entregar todavía, o null */
    motivoNoEntregable(orden) {
        if (!orden || orden.abierta === false) return 'La orden ya está cerrada';
        if (!['reparacion_terminada', 'listo_entregar', ...ESTADOS_SIN_ARREGLO].includes(orden.estado)) {
            return 'Marca la reparación como terminada antes de entregar el equipo';
        }
        if (!ESTADOS_SIN_ARREGLO.includes(orden.estado) && orden.garantiaProcede !== true && !orden.autorizado) {
            return 'Registra la cotización para saber cuánto cobrar';
        }
        const saldo = saldoOrden(orden);
        if (saldo < 0) return `El cliente pagó ${dinero(-saldo)} de más. Registra la devolución de su anticipo en Reportes → tickets.`;
        return null;
    }

    /**
     * Renglón que se cobra en «Realizar Venta»: el saldo de la orden, en uno solo
     * (el desglose va en el comprobante de servicio). No mueve inventario, porque
     * cada pieza ya se descontó al usarla. El costo real de la reparación se
     * anota al entregar, para que los reportes de ganancia lo tomen en cuenta.
     */
    renglonDeCobro(orden, { tipo, importe = 0 }) {
        const cuentas = rentabilidadOrden(orden);
        const servicio = cotizacionAutorizada(orden)?.servicio || orden.servicioNombre || 'Reparación';
        const esAnticipo = tipo === 'anticipo';
        const precio = esAnticipo ? redondearMoneda(importe) : saldoOrden(orden);
        const nombre = esAnticipo ? `Anticipo: ${servicio}`
            : ESTADOS_SIN_ARREGLO.includes(orden.estado) ? 'Revisión del equipo'
                : orden.garantiaProcede === true ? `Garantía: ${orden.servicioNombre || 'reparación'}` : servicio;
        return {
            producto: {
                id: null, clave: esAnticipo ? 'ANTICIPO' : `SERVICIO-${orden.servicioId || 'otro'}`, nombre,
                precioCompra: esAnticipo ? 0 : cuentas.costoTotal, precioVenta: precio, stock: null, esGranel: false
            },
            cantidad: 1, subtotal: precio, esGranel: false, deOrden: true
        };
    }

    _limpiarEntrega(datos = {}) {
        const recibe = texto(datos.recibe, 60, 'El nombre de quien recibe');
        if (!recibe) throw errorNegocio('Escribe quién recibe el equipo');
        const observaciones = texto(datos.observaciones, 400, 'Las observaciones');
        exigirSinCredenciales(recibe, observaciones);
        const dias = leerNumero(datos.garantiaDias === '' || datos.garantiaDias == null ? 0 : datos.garantiaDias);
        if (!(Number.isInteger(dias) && dias >= 0 && dias <= 1095)) throw errorNegocio('La garantía debe ser de 0 a 1095 días');
        return { recibe, observaciones, garantiaDias: dias, condiciones: texto(datos.condiciones, 400, 'Las condiciones') };
    }

    /** Valida los datos de la entrega antes de pasar al cobro */
    validarEntrega(orden, datos) {
        try {
            this._exigir('ordenes_entregar', 'entregar equipos');
            const motivo = this.motivoNoEntregable(orden);
            if (motivo) throw errorNegocio(motivo);
            return { success: true, entrega: this._limpiarEntrega(datos) };
        } catch (error) { return resultadoError(error, 'No se pudo preparar la entrega', 'ORD-011'); }
    }

    /** Plan de cierre de la orden; `pago` = { ventaId, importe, metodo, ticket } si hubo ticket */
    _planEntrega(orden, datos, pago = null) {
        const motivo = this.motivoNoEntregable(orden);
        if (motivo) throw errorNegocio(motivo);
        const entrega = this._limpiarEntrega(datos);
        const u = perfilActual();
        const dia = Reloj.dia();
        const arreglado = !ESTADOS_SIN_ARREGLO.includes(orden.estado);
        const cierre = arreglado ? 'entregado' : orden.estado;
        // La reparación cubierta por garantía conserva la garantía original
        const conGarantia = arreglado && orden.garantiaProcede !== true && entrega.garantiaDias > 0;
        const garantia = conGarantia ? {
            folio: orden.folio, clienteId: orden.clienteId,
            cliente: { nombre: orden.cliente.nombre, telefono: orden.cliente.telefono },
            dispositivo: orden.dispositivo, dispositivoId: orden.dispositivoId,
            servicio: cotizacionAutorizada(orden)?.servicio || orden.servicioNombre || 'Reparación',
            servicioId: orden.servicioId, trabajoRealizado: orden.trabajoRealizado || '',
            dias: entrega.garantiaDias, condiciones: entrega.condiciones,
            inicia: dia, vence: sumarDiasISO(dia, entrega.garantiaDias), atenciones: {}
        } : null;
        return {
            cambios: {
                estado: cierre, abierta: false, cierreDia: dia,
                entrega: {
                    fecha: new Date().toISOString(), entrego: { id: u.id, nombre: u.nombre }, recibe: entrega.recibe,
                    observaciones: entrega.observaciones, importe: pago?.importe ?? 0,
                    metodo: pago?.importe > 0 ? pago.metodo : '', ticket: pago?.ticket ?? '', estadoFinal: cierre
                },
                finanzas: rentabilidadOrden(orden),
                ...(garantia && { garantia: { id: orden.folio, dias: garantia.dias, vence: garantia.vence, condiciones: garantia.condiciones } })
            },
            historial: {
                accion: arreglado ? 'Equipo entregado' : 'Equipo devuelto sin reparar',
                detalle: `Recibió ${entrega.recibe}${pago?.importe > 0 ? ` · pagó ${dinero(pago.importe)} (ticket ${pago.ticket})` : ''}${garantia ? ` · garantía hasta ${garantia.vence}` : ''}`
            },
            auditoria: ['ORDEN_ENTREGAR', { cliente: orden.cliente.nombre, recibio: entrega.recibe, importe: dinero(pago?.importe || 0), estado: nombreEstado(cierre) }],
            extra: (escritor) => {
                if (garantia) {
                    escritor.set(StorageManager.getDocRef(STORAGE_KEYS.GARANTIAS, orden.folio), {
                        ...garantia, createdAt: StorageManager.marcaServidor(), updatedAt: StorageManager.marcaServidor()
                    });
                }
                if (orden.tipo === 'garantia') {
                    escritor.update(StorageManager.getDocRef(STORAGE_KEYS.GARANTIAS, orden.garantiaDe.garantiaId), {
                        [`atenciones.${orden.folio}.resultado`]: orden.trabajoRealizado || nombreEstado(cierre),
                        [`atenciones.${orden.folio}.cerrada`]: dia,
                        updatedAt: StorageManager.marcaServidor()
                    });
                }
            }
        };
    }

    /** ¿La entrega necesita ticket? No, si no hay dinero ni costos de por medio */
    entregaSinTicket(orden) {
        return totalOrden(orden) === 0 && cobradoOrden(orden) === 0 && rentabilidadOrden(orden).costoTotal === 0;
    }

    /** Entrega sin ticket: equipo devuelto sin reparar y sin costo */
    async entregarSinCobro(folio, datos) {
        return this._operar(`entregar:${folio}`, 'ORD-011', 'No se pudo registrar la entrega', 'Entrega registrada', async () => {
            this._exigir('ordenes_entregar', 'entregar equipos');
            return this._aplicar(folio, (orden) => {
                if (orden.abierta !== false && !this.entregaSinTicket(orden)) throw errorNegocio('La orden cambió: vuelve a abrir la entrega');
                return this._planEntrega(orden, datos);
            });
        });
    }

    validarAnticipo(orden, importe) {
        try {
            this._exigir('ordenes_entregar', 'cobrar órdenes');
            const n = redondearMoneda(leerNumero(importe));
            if (!(n > 0)) throw errorNegocio('Escribe un anticipo mayor a 0');
            this._revisarAnticipo(orden, n);
            return { success: true, importe: n };
        } catch (error) { return resultadoError(error, 'No se pudo preparar el anticipo', 'ORD-011'); }
    }

    _revisarAnticipo(orden, importe) {
        this._abierta(orden);
        if (!orden.autorizado) throw errorNegocio('El anticipo se cobra cuando el cliente ya autorizó la cotización');
        const saldo = saldoOrden(orden);
        if (importe > saldo) throw errorNegocio(`El anticipo no puede ser mayor que el saldo (${dinero(saldo)})`);
    }

    /**
     * Lo llama ventas.js DENTRO de la escritura del ticket. Revisa la orden
     * vigente y devuelve la función que la actualiza en la misma operación.
     * @param {object|null} tx  transacción, o null sin conexión
     * @param {{folio, tipo, entrega?}} cobro
     * @param {object[]} items  renglones del ticket
     */
    async prepararCobro(tx, cobro, items) {
        const ref = StorageManager.getDocRef(STORAGE_KEYS.ORDENES, cobro.folio);
        let orden;
        if (tx) {
            const snap = await tx.get(ref);
            orden = snap.exists ? { ...snap.data(), id: snap.id } : null;
        } else {
            orden = this.obtenerPorFolio(cobro.folio);
        }
        if (!orden) throw errorNegocio(`La orden ${cobro.folio} no está disponible`);
        const importe = redondearMoneda(items.filter(i => i.deOrden).reduce((s, i) => s + i.subtotal, 0));
        if (cobro.tipo === 'anticipo') this._revisarAnticipo(orden, importe);
        else {
            const motivo = this.motivoNoEntregable(orden);
            if (motivo) throw errorNegocio(motivo);
            if (importe !== saldoOrden(orden)) {
                throw errorNegocio(`La orden ${cobro.folio} cambió y ahora el saldo es ${dinero(saldoOrden(orden))}. Quita el cobro de la orden y vuelve a abrirlo.`);
            }
        }
        return (escritor, { ventaId, ticket, metodo }) => {
            const u = perfilActual();
            const plan = cobro.tipo === 'anticipo'
                ? {
                    cambios: {},
                    historial: { accion: 'Anticipo cobrado', detalle: `${dinero(importe)} · ticket ${ticket}` },
                    auditoria: ['ORDEN_ANTICIPO', { importe: dinero(importe), ticket: `#${ticket}` }]
                }
                : this._planEntrega(orden, cobro.entrega, { ventaId, importe, metodo, ticket });
            const { accion, detalle } = plan.historial;
            escritor.update(ref, {
                ...plan.cambios,
                [`pagos.${ventaId}`]: {
                    tipo: cobro.tipo === 'anticipo' ? 'anticipo' : 'liquidacion', importe, metodo, ticket: String(ticket),
                    fecha: new Date().toISOString(), por: u.nombre, devuelto: 0
                },
                historial: union(this._registro(accion, detalle)),
                updatedAt: StorageManager.marcaServidor()
            });
            plan.extra?.(escritor);
            this._auditoria?.registrarEn(escritor, plan.auditoria[0], { folio: cobro.folio, ...plan.auditoria[1] }, u);
        };
    }

    /**
     * Devolución de un ticket ligado a una orden (ventas.js, misma transacción):
     * el saldo de la orden refleja lo que se regresó.
     */
    async prepararDevolucion(tx, ordenId, ventaId) {
        const ref = StorageManager.getDocRef(STORAGE_KEYS.ORDENES, ordenId);
        const snap = await tx.get(ref);
        const pago = snap.exists ? snap.data().pagos?.[ventaId] : null;
        if (!pago) return () => {};
        return (importe, ticket) => tx.update(ref, {
            [`pagos.${ventaId}.devuelto`]: redondearMoneda((Number(pago.devuelto) || 0) + importe),
            historial: union(this._registro('Devolución al cliente', `${dinero(importe)} · ticket ${ticket}`)),
            updatedAt: StorageManager.marcaServidor()
        });
    }

    /** Falla al leer (consulta de historial, fotos…): texto listo para mostrar */
    errorDeLectura(error, mensaje) { return mensajeDeError('ORD-012', mensaje, error); }
}
