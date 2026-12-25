// rentabilidad.js - Reporte de reparaciones: cobrado, costos y utilidad por orden.
//
// Usa los números que cada orden guardó al cerrarse (`finanzas`), así un cambio
// posterior en el costo de una refacción no altera los meses pasados.

import { aCSV, aFechaISOLocal, escaparHTML as esc, redondearMoneda, cifraTarjeta } from './util.js';
import { rangoDePeriodo, tituloPeriodo } from './fechasUtil.js';
import { nombreDispositivo, nombreEstado, rentabilidadOrden } from './estadosOrden.js';
import { descargarCSV } from './descargas.js';

const MAXIMO_EN_PANTALLA = 200;
const dinero = n => `${n < 0 ? '−' : ''}$${Math.abs(Number(n) || 0).toFixed(2)}`;
const CAMPOS = ['costoRefacciones', 'costoManoObra', 'costoTotal', 'total', 'utilidad'];

function acumular(grupos, llave, f) {
    const g = grupos.get(llave) || { nombre: llave, ordenes: 0, total: 0, costoTotal: 0, utilidad: 0 };
    g.ordenes++;
    for (const c of ['total', 'costoTotal', 'utilidad']) g[c] = redondearMoneda(g[c] + f[c]);
    grupos.set(llave, g);
}

/** Suma las órdenes cerradas; `ordenes` ya viene filtrada por fecha de cierre */
export function resumirRentabilidad(ordenes) {
    const totales = { costoRefacciones: 0, costoManoObra: 0, costoTotal: 0, total: 0, utilidad: 0, garantias: 0, costoGarantias: 0 };
    const servicios = new Map(), tecnicos = new Map();
    const filas = ordenes.map(orden => {
        const f = orden.finanzas || rentabilidadOrden(orden);
        for (const c of CAMPOS) totales[c] = redondearMoneda(totales[c] + (Number(f[c]) || 0));
        if (orden.garantiaProcede === true) {
            totales.garantias++;
            totales.costoGarantias = redondearMoneda(totales.costoGarantias + f.costoTotal);
        }
        acumular(servicios, orden.servicioNombre || 'Sin servicio', f);
        acumular(tecnicos, orden.tecnico?.nombre || 'Sin asignar', f);
        return { orden, f };
    }).sort((a, b) => String(b.orden.cierreDia).localeCompare(String(a.orden.cierreDia)) || String(b.orden.folio).localeCompare(String(a.orden.folio)));
    const ordenar = grupos => [...grupos.values()].sort((a, b) => b.utilidad - a.utilidad);
    return { filas, totales, servicios: ordenar(servicios), tecnicos: ordenar(tecnicos) };
}

export async function generarRentabilidad(ordenesManager, tipo, parametros) {
    const { inicio, fin } = rangoDePeriodo(tipo, parametros);
    const ordenes = await ordenesManager.porRango(aFechaISOLocal(inicio), aFechaISOLocal(fin), 'cierreDia');
    return { titulo: tituloPeriodo(tipo, parametros), ...resumirRentabilidad(ordenes) };
}

const tablaGrupo = (titulo, columna, grupos) => `
    <div class="glass-panel"><h4 class="block-title">${titulo}</h4>
        <div class="table-wrap"><table><thead><tr><th>${columna}</th><th>Órdenes</th><th>Precio</th><th>Costo</th><th>Utilidad</th></tr></thead>
        <tbody>${grupos.map(g => `<tr><td>${esc(g.nombre)}</td><td>${g.ordenes}</td><td>${dinero(g.total)}</td><td>${dinero(g.costoTotal)}</td>
            <td class="${g.utilidad < 0 ? 'text-danger' : 'text-success'} text-bold">${dinero(g.utilidad)}</td></tr>`).join('')}</tbody></table></div></div>`;

export function pintarRentabilidad(reporte, contenedor) {
    const { totales: t, filas } = reporte;
    contenedor.innerHTML = `
        <div class="stats-grid">
            <div class="stat-card is-primary"><h4>🔧 Órdenes cerradas</h4>${cifraTarjeta(filas.length)}<small>${esc(reporte.titulo)}</small></div>
            <div class="stat-card is-success"><h4>💰 Precio de las reparaciones</h4>${cifraTarjeta(dinero(t.total))}</div>
            <div class="stat-card is-danger"><h4>🔩 Costo de refacciones</h4>${cifraTarjeta(dinero(t.costoRefacciones))}</div>
            <div class="stat-card is-warning"><h4>👷 Costo de mano de obra</h4>${cifraTarjeta(dinero(t.costoManoObra))}</div>
            <div class="stat-card ${t.utilidad >= 0 ? 'is-success' : 'is-danger'}"><h4>📈 Utilidad</h4>${cifraTarjeta(dinero(t.utilidad))}</div>
            <div class="stat-card"><h4>🛡️ Garantías atendidas</h4>${cifraTarjeta(t.garantias)}<small>Costaron ${dinero(t.costoGarantias)}</small></div>
        </div>
        ${filas.length ? `${tablaGrupo('Por servicio', 'Servicio', reporte.servicios)}${tablaGrupo('Por técnico', 'Técnico', reporte.tecnicos)}
        <div class="glass-panel"><h4 class="block-title">Por orden</h4>
            <div class="table-wrap"><table><thead><tr><th>Folio</th><th>Cierre</th><th>Equipo</th><th>Refacciones</th><th>Mano de obra</th><th>Precio</th><th>Utilidad</th></tr></thead>
            <tbody>${filas.slice(0, MAXIMO_EN_PANTALLA).map(({ orden: o, f }) => `<tr><td><strong>${esc(o.folio)}</strong><br><small class="text-muted">${esc(nombreEstado(o.estado))}</small></td>
                <td>${esc(o.cierreDia)}</td><td>${esc(nombreDispositivo(o.dispositivo))}<br><small class="text-muted">${esc(o.servicioNombre || '')}</small></td>
                <td>${dinero(f.costoRefacciones)}</td><td>${dinero(f.costoManoObra)}</td><td>${dinero(f.total)}</td>
                <td class="${f.utilidad < 0 ? 'text-danger' : 'text-success'} text-bold">${dinero(f.utilidad)}</td></tr>`).join('')}</tbody></table></div>
            ${filas.length > MAXIMO_EN_PANTALLA ? `<p class="text-muted">Se muestran ${MAXIMO_EN_PANTALLA} de ${filas.length}. El archivo CSV las trae todas.</p>` : ''}</div>`
        : '<div class="empty-state"><span class="empty-state-icon">🔧</span><p>No se cerraron órdenes en este periodo.</p></div>'}
        <div class="note-panel">Se cuentan las órdenes <strong>cerradas</strong> en el periodo. Los anticipos de equipos que siguen en el taller aparecen en el reporte de Ventas.</div>`;
}

export function descargarRentabilidad(reporte) {
    descargarCSV(aCSV(
        ['Folio', 'Recibida', 'Cerrada', 'Estado', 'Cliente', 'Equipo', 'Servicio', 'Técnico', 'Costo refacciones', 'Costo mano de obra', 'Precio', 'Utilidad'],
        reporte.filas.map(({ orden: o, f }) => [o.folio, o.dia, o.cierreDia, nombreEstado(o.estado), o.cliente?.nombre || '', nombreDispositivo(o.dispositivo),
            o.servicioNombre || '', o.tecnico?.nombre || '', f.costoRefacciones, f.costoManoObra, f.total, f.utilidad])
    ), `REPARACIONES_${aFechaISOLocal(new Date())}.csv`);
}
