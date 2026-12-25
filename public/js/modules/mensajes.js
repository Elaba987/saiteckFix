// mensajes.js - Mensajes de WhatsApp preparados para el cliente.
//
// Solo arma el texto y el enlace wa.me: el taller revisa el mensaje y lo envía
// desde su propio WhatsApp. No usa ninguna API ni manda nada por su cuenta.

import { nombreDispositivo, totalOrden, saldoOrden, cotizacionPendiente } from './estadosOrden.js';
import { fechaLocalDesdeISO } from './util.js';

const dinero = n => `$${(Number(n) || 0).toFixed(2)}`;
const fecha = dia => fechaLocalDesdeISO(dia).toLocaleDateString('es-MX', { day: 'numeric', month: 'long' });

const saludo = o => `Hola ${String(o.cliente?.nombre || '').split(' ')[0]}, `.replace('Hola , ', 'Hola, ');
const firma = negocio => (negocio?.nombre ? `\n\n${negocio.nombre}` : '');
const horario = negocio => (negocio?.horario ? `\nHorario: ${negocio.horario}` : '');
const equipo = o => `tu ${nombreDispositivo(o.dispositivo)}`;

/** Cada mensaje: { nombre, texto(orden, negocio) } */
export const MENSAJES = Object.freeze({
    recepcion: {
        nombre: 'Recepción del equipo',
        texto: (o, n) => `${saludo(o)}recibimos ${equipo(o)}. Tu folio es *${o.folio}*.\nFalla reportada: ${o.problema}` +
            `${o.fechaEstimada ? `\nFecha estimada: ${fecha(o.fechaEstimada)}` : ''}\nTe avisamos en cuanto tengamos el diagnóstico.${firma(n)}`
    },
    diagnostico: {
        nombre: 'Diagnóstico terminado',
        texto: (o, n) => `${saludo(o)}terminamos el diagnóstico de ${equipo(o)} (folio *${o.folio}*).` +
            `${o.diagnostico?.falla ? `\nEncontramos: ${o.diagnostico.falla}` : ''}${o.diagnostico?.solucion ? `\nSolución: ${o.diagnostico.solucion}` : ''}\nEnseguida te enviamos la cotización.${firma(n)}`
    },
    cotizacion: {
        nombre: 'Cotización disponible',
        texto: (o, n) => {
            const c = cotizacionPendiente(o);
            return `${saludo(o)}la cotización de ${equipo(o)} (folio *${o.folio}*) está lista.` +
                `${c ? `\n${c.servicio || 'Reparación'}: *${dinero(c.total)}*${c.tiempo ? `\nTiempo estimado: ${c.tiempo}` : ''}${c.observaciones ? `\n${c.observaciones}` : ''}` : ''}${firma(n)}`;
        }
    },
    autorizacion: {
        nombre: 'Solicitud de autorización',
        texto: (o, n) => {
            const c = cotizacionPendiente(o);
            return `${saludo(o)}para continuar con ${equipo(o)} (folio *${o.folio}*) necesitamos tu autorización` +
                `${c ? ` por *${dinero(c.total)}*` : ''}.\nResponde *SÍ* para autorizar o *NO* para rechazar la reparación.${firma(n)}`;
        }
    },
    terminada: {
        nombre: 'Reparación terminada',
        texto: (o, n) => `${saludo(o)}terminamos la reparación de ${equipo(o)} (folio *${o.folio}*).` +
            `${o.trabajoRealizado ? `\nTrabajo realizado: ${o.trabajoRealizado}` : ''}${firma(n)}`
    },
    recoger: {
        nombre: 'Listo para recoger',
        texto: (o, n) => {
            const saldo = saldoOrden(o);
            return `${saludo(o)}${equipo(o)} está listo para recoger. Folio *${o.folio}*.` +
                `${saldo > 0 ? `\nSaldo por pagar: *${dinero(saldo)}*` : totalOrden(o) > 0 ? '\nYa está pagado.' : ''}` +
                `${n?.direccion ? `\nDirección: ${n.direccion}` : ''}${horario(n)}${firma(n)}`;
        }
    },
    recordatorio: {
        nombre: 'Recordatorio de entrega',
        texto: (o, n) => {
            const saldo = saldoOrden(o);
            return `${saludo(o)}te recordamos que ${equipo(o)} (folio *${o.folio}*) te está esperando.` +
                `${saldo > 0 ? `\nSaldo por pagar: *${dinero(saldo)}*` : ''}${n?.direccion ? `\nDirección: ${n.direccion}` : ''}${horario(n)}${firma(n)}`;
        }
    }
});

/** El mensaje que toca según el estado de la orden */
export function mensajeSugerido(orden) {
    const porEstado = {
        recibido: 'recepcion', pendiente_diagnostico: 'recepcion', en_diagnostico: 'diagnostico',
        esperando_autorizacion: 'autorizacion', reparacion_terminada: 'terminada', listo_entregar: 'recoger',
        sin_reparacion: 'recoger', cancelado: 'recoger'
    };
    return porEstado[orden?.estado] || 'recepcion';
}

/** Teléfono de México como lo pide wa.me (52 + 10 dígitos), o null si no sirve */
export function telefonoWhatsApp(telefono) {
    let n = String(telefono ?? '').replace(/\D/g, '');
    if (n.length === 13 && n.startsWith('521')) n = n.slice(3);
    if (n.length === 12 && n.startsWith('52')) n = n.slice(2);
    return n.length === 10 ? `52${n}` : null;
}

/** Enlace de WhatsApp con el mensaje escrito. Sin teléfono válido, WhatsApp deja elegir el contacto. */
export function enlaceWhatsApp(telefono, texto) {
    return `https://wa.me/${telefonoWhatsApp(telefono) || ''}?text=${encodeURIComponent(texto)}`;
}
