// garantiasUI.js - Pantalla de Garantías: vigentes, por vencer, vencidas y atendidas.

import { escaparHTML as esc } from './util.js';
import { SITUACIONES } from './garantias.js';
import { nombreDispositivo } from './estadosOrden.js';

const dia = d => new Date(`${d}T12:00:00`).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' });

export function insigniaGarantia(manager, g) {
    const s = SITUACIONES[manager.situacion(g)];
    return `<span class="badge badge-${s.tono}">${esc(s.nombre)}</span>`;
}

const FILTROS = [['vigente', '✅ Vigentes'], ['por_vencer', '⏳ Próximas a vencer'], ['vencida', '⌛ Vencidas'], ['atendida', '🛠️ Atendidas']];

export class GarantiasUI {
    constructor(app) { this.app = app; this._situacion = 'vigente'; this._visibles = 50; }

    get garantias() { return this.app.garantiasManager; }

    inicializar() {
        document.getElementById('garantiasBuscar').addEventListener('input', () => { this._visibles = 50; this.pintar(); });
        document.getElementById('garantias').addEventListener('click', e => {
            const filtro = e.target.closest('[data-situacion]');
            if (filtro) this.ver(filtro.dataset.situacion);
            const atender = e.target.closest('[data-atender]');
            if (atender) this._atender(atender.dataset.atender);
            const orden = e.target.closest('[data-orden]');
            if (orden) this.app.ordenesUI.abrir(orden.dataset.orden);
            if (e.target.closest('[data-ver-mas]')) { this._visibles += 50; this.pintar(); }
        });
    }

    ver(situacion) { this._situacion = situacion; this._visibles = 50; this.pintar(); }

    refrescar() { if (this.app.uiManager.currentSection === 'garantias') this.pintar(); }

    pintar() {
        const cuenta = this.garantias.contar();
        document.getElementById('garantiasFiltros').innerHTML = FILTROS.map(([id, texto]) =>
            `<button type="button" class="chip ${id === this._situacion ? 'is-activo' : ''}" data-situacion="${id}">${texto} <strong>${cuenta[id]}</strong></button>`).join('');
        const texto = document.getElementById('garantiasBuscar').value;
        // Al buscar a alguien se busca en todas, sin importar el filtro
        const lista = this.garantias.filtrar({ texto, situacion: texto.trim() ? '' : this._situacion });
        const contacto = this.app.ordenesUI.veContacto();
        const puede = this.app.usuariosManager.tienePermiso('ordenes_recibir');
        document.querySelector('#tablaGarantias tbody').innerHTML = lista.length ? lista.slice(0, this._visibles).map(g => {
            const restan = this.garantias.diasRestantes(g), veces = this.garantias.atenciones(g), abierta = this.garantias.atencionAbierta(g);
            return `<tr>
                <td><strong>${esc(g.folio)}</strong></td>
                <td>${esc(g.cliente?.nombre)}${contacto && g.cliente?.telefono ? `<br><small class="text-muted">${esc(g.cliente.telefono)}</small>` : ''}</td>
                <td>${esc(nombreDispositivo(g.dispositivo))}<br><small class="text-muted">${esc(g.servicio)}</small></td>
                <td>${insigniaGarantia(this.garantias, g)}<br><small class="text-muted">${dia(g.vence)}${restan >= 0 ? `, ${restan === 0 ? 'vence hoy' : `quedan ${restan} días`}` : ''}</small></td>
                <td>${veces.length ? veces.map(a => `<button type="button" class="btn btn-link btn-sm" data-orden="${esc(a.folio)}">${esc(a.folio)}</button> <small class="text-muted">${a.procede === true ? 'procedió' : a.procede === false ? 'no procedió' : 'en revisión'}</small>`).join('<br>') : '<span class="text-muted">Ninguna</span>'}</td>
                <td><div class="table-actions">
                    ${puede && !abierta ? `<button type="button" class="btn btn-primary btn-sm" data-atender="${esc(g.id)}">🛡️ Atender</button>` : ''}
                    <button type="button" class="btn btn-secondary btn-sm" data-orden="${esc(g.folio)}">Ver orden</button></div></td></tr>`;
        }).join('') + (lista.length > this._visibles ? `<tr class="fila-ver-mas"><td colspan="6"><button type="button" class="btn btn-secondary" data-ver-mas>Mostrar más (${lista.length - this._visibles} restantes)</button></td></tr>` : '')
            : `<tr><td colspan="6"><div class="empty-state"><span class="empty-state-icon">🛡️</span><p>${texto.trim() ? 'Ninguna garantía coincide. Las que vencieron hace más de 30 días están en la ficha del cliente.' : 'No hay garantías en esta lista.'}</p></div></td></tr>`;
    }

    async _atender(id) {
        const g = this.garantias.obtenerPorId(id);
        if (!g) return;
        if (this.garantias.situacion(g) === 'vencida' && !await this.app.uiManager.confirmar(
            `Esta garantía venció el ${dia(g.vence)}. Puedes recibir el equipo y decidir después si procede.`, { titulo: 'Garantía vencida', textoAceptar: 'Recibir equipo' })) return;
        this.app.ordenesUI.recibir({ garantia: g });
    }
}
