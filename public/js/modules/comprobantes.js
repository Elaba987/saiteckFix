// comprobantes.js - Hojas que se le entregan al cliente: recepción y servicio.
//
// Abre una hoja lista para imprimir o guardar como PDF desde el navegador. No
// lleva costos ni utilidad, solo lo que le toca ver al cliente.

import { escaparHTML as esc } from './util.js';
import {
    ESTADOS_SIN_ARREGLO, cotizacionAutorizada, cobradoOrden, saldoOrden, totalOrden, nombreDispositivo, nombreEstado, textoDanos
} from './estadosOrden.js';

const dinero = n => `$${(Number(n) || 0).toFixed(2)}`;
const fecha = iso => iso ? new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' }) : '';
const fila = (etiqueta, valor) => (valor ? `<tr><th>${esc(etiqueta)}</th><td>${esc(valor)}</td></tr>` : '');
const RESULTADOS = { ok: 'Bien', falla: 'Con falla', na: 'No aplica' };

const ESTILO = `
    *{box-sizing:border-box} body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#111;margin:0;padding:24px;font-size:13px;line-height:1.45}
    main{max-width:720px;margin:0 auto} header{display:flex;justify-content:space-between;gap:16px;border-bottom:2px solid #0a2f7d;padding-bottom:10px}
    h1{font-size:19px;margin:0} h2{font-size:14px;margin:18px 0 6px;color:#0a2f7d} .folio{text-align:right} .folio strong{font-size:19px;display:block}
    table{width:100%;border-collapse:collapse} th,td{text-align:left;padding:4px 6px;border-bottom:1px solid #ddd;vertical-align:top}
    .datos th{width:32%;font-weight:600} .num{text-align:right} .total td{font-weight:700;border-top:2px solid #111}
    .firmas{display:flex;gap:40px;margin-top:56px} .firmas div{flex:1;border-top:1px solid #111;text-align:center;padding-top:4px}
    p{margin:6px 0;white-space:pre-line} @media print{body{padding:0}}`;

function encabezado(negocio, orden, titulo) {
    return `<header>
        <div><h1>${esc(negocio.nombre || 'Taller de reparación')}</h1>
            ${[negocio.direccion, negocio.telefono && `Tel. ${negocio.telefono}`, negocio.horario].filter(Boolean).map(t => `<div>${esc(t)}</div>`).join('')}</div>
        <div class="folio">${esc(titulo)}<strong>${esc(orden.folio)}</strong></div>
    </header>`;
}

function datosEquipo(orden) {
    const d = orden.dispositivo || {};
    return `<h2>Cliente y equipo</h2><table class="datos">
        ${fila('Cliente', orden.cliente?.nombre)}${fila('Teléfono', orden.cliente?.telefono)}
        ${fila('Equipo', `${d.tipo || ''} ${nombreDispositivo(d)}${d.color ? `, ${d.color}` : ''}`.trim())}${fila('Serie o IMEI', d.serie)}
        ${fila('Recibido', fecha(orden.fecha))}${fila('Problema reportado', orden.problema)}
    </table>`;
}

/** Hoja que se da al recibir el equipo */
export function htmlRecepcion(orden, taller) {
    return `${encabezado(taller.negocio, orden, 'Orden de servicio')}${datosEquipo(orden)}
        <h2>Cómo se recibe</h2><table class="datos">
            ${fila('Accesorios', (orden.accesorios || []).join(', ') || 'Ninguno')}
            ${fila('Daños previos', textoDanos(orden.danos) || 'Sin daños visibles')}
            ${fila('Estado físico', orden.estadoFisico)}${fila('Observaciones', orden.observacionesCliente)}
            ${fila('Fecha estimada', fecha(orden.fechaEstimada))}${fila('Recibió', orden.recibio?.nombre)}
        </table>
        <p>${esc(taller.datos.notaRecepcion || '')}</p>
        <div class="firmas"><div>Firma del cliente</div><div>Recibe por el taller</div></div>`;
}

/** Comprobante de servicio: qué se hizo, cuánto se pagó y su garantía */
export function htmlServicio(orden, taller) {
    const c = cotizacionAutorizada(orden);
    const sinArreglo = ESTADOS_SIN_ARREGLO.includes(orden.estado);
    const cubierta = orden.garantiaProcede === true;
    const renglon = (nombre, cantidad, importe) => `<tr><td>${esc(nombre)}</td><td class="num">${cantidad}</td><td class="num">${dinero(importe)}</td></tr>`;
    let conceptos;
    if (sinArreglo) conceptos = renglon('Revisión del equipo', 1, totalOrden(orden));
    else if (cubierta) conceptos = renglon(`Reparación cubierta por la garantía de la orden ${orden.garantiaDe?.folio || ''}`, 1, 0);
    else if (c) {
        conceptos = renglon(c.manoObra > 0 && c.refacciones.length ? `${c.servicio} (mano de obra)` : c.servicio, 1, c.manoObra)
            + c.refacciones.map(r => renglon(r.nombre, r.cantidad, r.precio * r.cantidad)).join('')
            + (c.descuento > 0 ? renglon('Descuento', '', -c.descuento) : '');
    } else conceptos = '';
    const pruebas = Object.entries(orden.pruebas || {});
    const g = orden.garantia;
    return `${encabezado(taller.negocio, orden, 'Comprobante de servicio')}${datosEquipo(orden)}
        <h2>Servicio</h2><table class="datos">
            ${fila('Diagnóstico', orden.diagnostico?.falla)}${fila('Trabajo realizado', orden.trabajoRealizado)}
            ${fila('Resultado', nombreEstado(orden.estado))}${fila('Técnico', orden.tecnico?.nombre)}
            ${fila('Pruebas finales', pruebas.map(([p, r]) => `${p}: ${RESULTADOS[r] || r}`).join(', '))}
        </table>
        ${conceptos ? `<h2>Importe</h2><table>
            <tr><th>Concepto</th><th class="num">Cantidad</th><th class="num">Importe</th></tr>${conceptos}
            <tr class="total"><td>Total</td><td></td><td class="num">${dinero(totalOrden(orden))}</td></tr>
            <tr><td>Pagado</td><td></td><td class="num">${dinero(cobradoOrden(orden))}</td></tr>
            ${saldoOrden(orden) > 0 ? `<tr class="total"><td>Por pagar</td><td></td><td class="num">${dinero(saldoOrden(orden))}</td></tr>` : ''}
        </table>` : ''}
        ${orden.entrega ? `<h2>Entrega</h2><table class="datos">
            ${fila('Fecha', fecha(orden.entrega.fecha))}${fila('Entregó', orden.entrega.entrego?.nombre)}
            ${fila('Recibió', orden.entrega.recibe)}${fila('Observaciones', orden.entrega.observaciones)}</table>` : ''}
        ${g ? `<h2>Garantía</h2><p><strong>${esc(String(g.dias))} días, hasta el ${esc(fecha(g.vence))}.</strong> ${esc(g.condiciones || '')}</p>
            <p>Presenta este comprobante para hacerla válida.</p>` : ''}
        <div class="firmas"><div>Recibí de conformidad</div><div>Entrega por el taller</div></div>`;
}

/**
 * Manda la hoja a imprimir desde un marco oculto (no abre ventanas emergentes,
 * que muchos navegadores bloquean).
 */
export function imprimirHoja(contenido, titulo) {
    document.getElementById('hojaImpresion')?.remove();
    const marco = document.createElement('iframe');
    marco.id = 'hojaImpresion';
    marco.title = titulo;
    marco.style.cssText = 'position:fixed;width:0;height:0;border:0;left:-9999px';
    marco.srcdoc = `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><title>${esc(titulo)}</title><style>${ESTILO}</style></head><body><main>${contenido}</main></body></html>`;
    marco.addEventListener('load', () => {
        marco.contentWindow.focus();
        marco.contentWindow.print();
    });
    document.body.appendChild(marco);
}
