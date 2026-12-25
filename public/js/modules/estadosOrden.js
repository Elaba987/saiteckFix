// estadosOrden.js - Estados y cuentas de una orden de reparación (sin base de datos).
//
// Un solo lugar para las reglas del flujo: las usan ordenes.js al guardar, las
// pantallas para mostrar qué sigue y firestore.rules, que repite lo esencial.

import { redondearMoneda } from './util.js';

/** Los 13 estados, en el orden del flujo. `tono` es la variante de .badge del sistema */
export const ESTADOS = Object.freeze({
    recibido:               { nombre: 'Recibido',               icono: '📥', tono: 'primary' },
    pendiente_diagnostico:  { nombre: 'Pendiente de diagnóstico', icono: '🕒', tono: 'primary' },
    en_diagnostico:         { nombre: 'En diagnóstico',         icono: '🔍', tono: 'primary' },
    esperando_autorizacion: { nombre: 'Esperando autorización', icono: '✋', tono: 'warning' },
    esperando_refacciones:  { nombre: 'Esperando refacciones',  icono: '📦', tono: 'warning' },
    listo_reparacion:       { nombre: 'Listo para reparación',  icono: '👍', tono: 'primary' },
    en_reparacion:          { nombre: 'En reparación',          icono: '🔧', tono: 'primary' },
    en_pruebas:             { nombre: 'En pruebas',             icono: '🧪', tono: 'primary' },
    reparacion_terminada:   { nombre: 'Reparación terminada',   icono: '✅', tono: 'success' },
    listo_entregar:         { nombre: 'Listo para entregar',    icono: '📲', tono: 'success' },
    entregado:              { nombre: 'Entregado',              icono: '🤝', tono: 'success' },
    sin_reparacion:         { nombre: 'Sin reparación',         icono: '🚫', tono: 'danger' },
    cancelado:              { nombre: 'Cancelado',              icono: '❌', tono: 'danger' }
});

export const ORDEN_ESTADOS = Object.freeze(Object.keys(ESTADOS));

/** Trabajar en el equipo exige la autorización del cliente (o una excepción del taller) */
export const ESTADOS_DE_TRABAJO = Object.freeze([
    'listo_reparacion', 'en_reparacion', 'en_pruebas', 'reparacion_terminada', 'listo_entregar'
]);

/** El equipo ya no se va a reparar: solo falta devolverlo */
export const ESTADOS_SIN_ARREGLO = Object.freeze(['sin_reparacion', 'cancelado']);

export const nombreEstado = estado => ESTADOS[estado]?.nombre || 'Sin estado';

/** ¿Se puede trabajar en el equipo? */
export function trabajoAutorizado(orden) {
    return Boolean(orden?.autorizado) || orden?.requiereAutorizacion === false || orden?.garantiaProcede === true;
}

/**
 * ¿Se puede pasar la orden a `nuevo`? Los pasos se pueden saltar o regresar (en
 * el mostrador pasa seguido); lo que no se puede es trabajar sin autorización,
 * mover una orden cerrada ni marcarla entregada sin registrar la entrega.
 * @returns {string|null} motivo por el que no se puede, o null
 */
export function motivoCambioInvalido(orden, nuevo) {
    if (!ESTADOS[nuevo]) return 'Estado desconocido';
    if (!orden || orden.abierta === false) return 'La orden ya está cerrada';
    if (orden.estado === nuevo) return 'La orden ya está en ese estado';
    if (nuevo === 'entregado') return 'Para marcarla como entregada registra la entrega del equipo';
    if (ESTADOS_DE_TRABAJO.includes(nuevo) && !trabajoAutorizado(orden)) {
        return orden.tipo === 'garantia' && orden.garantiaProcede == null
            ? 'Primero decide si la garantía procede'
            : 'Falta la autorización del cliente. Registra la cotización y su respuesta.';
    }
    if (nuevo === 'esperando_autorizacion' && !cotizacionPendiente(orden)) {
        return 'Primero registra la cotización que se va a autorizar';
    }
    return null;
}

// ─── COTIZACIONES ────────────────────────────────────────────────────────

/** Cotizaciones de la orden, de la más antigua a la más nueva */
export function cotizacionesDe(orden) {
    return Object.entries(orden?.cotizaciones || {})
        .map(([id, c]) => ({ id, ...c }))
        .sort((a, b) => (a.numero || 0) - (b.numero || 0) || String(a.creada).localeCompare(String(b.creada)));
}

export const cotizacionPendiente = orden => cotizacionesDe(orden).filter(c => c.estado === 'pendiente').pop() || null;

export function cotizacionAutorizada(orden) {
    const id = orden?.autorizado?.cotizacionId;
    return id && orden.cotizaciones?.[id] ? { id, ...orden.cotizaciones[id] } : null;
}

/** Total de una cotización: mano de obra + refacciones − descuento */
export function totalCotizacion({ manoObra = 0, refacciones = [], descuento = 0 }) {
    const piezas = refacciones.reduce((s, r) => s + (Number(r.precio) || 0) * (Number(r.cantidad) || 0), 0);
    return redondearMoneda((Number(manoObra) || 0) + piezas - (Number(descuento) || 0));
}

// ─── DINERO DE LA ORDEN ──────────────────────────────────────────────────

/** Lo que el cliente debe pagar por la orden */
export function totalOrden(orden) {
    if (ESTADOS_SIN_ARREGLO.includes(orden?.estado)) return redondearMoneda(Number(orden.cargoRevision) || 0);
    if (orden?.garantiaProcede === true) return 0;
    return redondearMoneda(Number(orden?.autorizado?.importe) || 0);
}

/** Cobrado hasta ahora: anticipos y liquidación, menos lo devuelto */
export function cobradoOrden(orden) {
    return redondearMoneda(Object.values(orden?.pagos || {})
        .reduce((s, p) => s + (Number(p.importe) || 0) - (Number(p.devuelto) || 0), 0));
}

/** Positivo: falta cobrar. Negativo: hay que devolverle al cliente. */
export const saldoOrden = orden => redondearMoneda(totalOrden(orden) - cobradoOrden(orden));

export const refaccionesDe = orden => Object.entries(orden?.refacciones || {})
    .map(([id, r]) => ({ id, ...r }))
    .sort((a, b) => String(a.en).localeCompare(String(b.en)));

/** Costos, precio y utilidad de la orden (el punto 5.8 de la especificación) */
export function rentabilidadOrden(orden) {
    const usadas = refaccionesDe(orden);
    const costoRefacciones = redondearMoneda(usadas.reduce((s, r) => s + (Number(r.costo) || 0) * (Number(r.cantidad) || 0), 0));
    const cotizacion = cotizacionAutorizada(orden);
    const sinArreglo = ESTADOS_SIN_ARREGLO.includes(orden?.estado);
    const costoManoObra = sinArreglo ? 0 : redondearMoneda(Number(cotizacion?.costoManoObra ?? orden?.costoManoObra) || 0);
    const total = totalOrden(orden);
    const cubierta = sinArreglo || orden?.garantiaProcede === true;
    return {
        costoRefacciones,
        costoManoObra,
        costoTotal: redondearMoneda(costoRefacciones + costoManoObra),
        manoObra: cubierta ? 0 : redondearMoneda(Number(cotizacion?.manoObra) || 0),
        descuento: cubierta ? 0 : redondearMoneda(Number(cotizacion?.descuento) || 0),
        total,
        cobrado: cobradoOrden(orden),
        utilidad: redondearMoneda(total - costoRefacciones - costoManoObra)
    };
}

// ─── TEXTOS ──────────────────────────────────────────────────────────────

export const nombreDispositivo = d =>
    [d?.marca, d?.modelo].filter(Boolean).join(' ') || d?.tipo || 'Equipo';

export const TIPOS_DISPOSITIVO = Object.freeze(['Celular', 'Tablet', 'Laptop', 'Reloj', 'Consola', 'Audífonos', 'Otro']);

/** Daños que trae el equipo al recibirlo */
export const DANOS = Object.freeze({
    pantalla:  'Pantalla rota',
    carcasa:   'Carcasa dañada',
    cristal:   'Cristal trasero roto',
    botones:   'Botones defectuosos',
    golpes:    'Marcas de golpes',
    otros:     'Otros daños'
});
export const textoDanos = danos => (danos || []).map(d => DANOS[d] || d).join(', ');

export const ACCESORIOS = Object.freeze(['Cargador', 'Cable', 'Funda', 'Mica', 'Tarjeta SIM', 'Memoria', 'Audífonos', 'Caja']);

/** ¿Pasó la fecha prometida y el equipo sigue sin estar listo? */
export function estaAtrasada(orden, hoy) {
    return Boolean(orden?.abierta !== false && orden?.fechaEstimada && orden.fechaEstimada < hoy
        && !['reparacion_terminada', 'listo_entregar', ...ESTADOS_SIN_ARREGLO].includes(orden.estado));
}
