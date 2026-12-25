// tallerUI.js - Ajustes del taller dentro de Configuración: datos del negocio,
// servicios con su garantía, y pruebas finales. Solo los cambia un administrador.

import { escaparHTML as esc } from './util.js';
import { DIAS_GARANTIA } from './taller.js';

const dinero = n => `$${(Number(n) || 0).toFixed(2)}`;
const valor = id => document.getElementById(id).value;

export class TallerUI {
    constructor(app) {
        this.app = app;
        this._enviando = false;
        this._servicioId = null;
    }

    get taller() { return this.app.tallerManager; }
    get ui() { return this.app.uiManager; }
    get esAdmin() { return this.app.usuariosManager.usuarioActual?.rol === 'administrador'; }

    inicializar() {
        const enviar = (id, tarea) => document.getElementById(id).addEventListener('submit', e => { e.preventDefault(); this._guardar(tarea); });
        enviar('formDatosTaller', () => this.taller.guardarNegocio({
            nombre: valor('tallerNombre'), telefono: valor('tallerTelefono'), direccion: valor('tallerDireccion'),
            horario: valor('tallerHorario'), notaRecepcion: valor('tallerNota')
        }));
        enviar('formPruebasTaller', () => this.taller.guardarPruebasYGarantia({
            pruebas: valor('tallerPruebas'), diasAvisoGarantia: valor('tallerDiasAviso')
        }));
        enviar('formServicio', async () => {
            const r = await this.taller.guardarServicio({
                id: this._servicioId, nombre: valor('servicioNombre'), precio: valor('servicioPrecio'), costo: valor('servicioCosto'),
                garantiaDias: valor('servicioGarantia'), condiciones: valor('servicioCondiciones'),
                sinAutorizacion: document.getElementById('servicioSinAutorizacion').checked
            });
            if (r.success) this.app.cerrarModal('modalServicio');
            return r;
        });
        document.getElementById('btnNuevoServicio').addEventListener('click', () => this._abrirServicio(null));
        document.getElementById('listaServicios').addEventListener('click', e => {
            const editar = e.target.closest('[data-editar-servicio]'), quitar = e.target.closest('[data-quitar-servicio]');
            if (editar) this._abrirServicio(editar.dataset.editarServicio);
            if (quitar) this._quitarServicio(quitar.dataset.quitarServicio);
        });
        const modal = document.getElementById('modalServicio');
        modal.addEventListener('click', e => { if (e.target === modal || e.target.closest('[data-cerrar-modal]')) this.app.cerrarModal('modalServicio'); });
    }

    async _guardar(tarea) {
        if (this._enviando) return;
        this._enviando = true;
        try {
            const r = await tarea();
            if (r.success) { this.ui.exito(r.message); this.pintar(true); }
            else if (!r.cancelado) this.ui.advertencia(r.message);
        } finally { this._enviando = false; }
    }

    /** No pisa un formulario que alguien está llenando, salvo que se acabe de guardar */
    pintar(forzar = false) {
        const t = this.taller, admin = this.esAdmin;
        const escribiendo = !forzar && document.activeElement?.closest('#formDatosTaller, #formPruebasTaller');
        if (!escribiendo) {
            const poner = (id, v) => { document.getElementById(id).value = v ?? ''; };
            poner('tallerNombre', t.negocio.nombre); poner('tallerTelefono', t.negocio.telefono);
            poner('tallerDireccion', t.negocio.direccion); poner('tallerHorario', t.negocio.horario);
            poner('tallerNota', t.datos.notaRecepcion);
            poner('tallerPruebas', t.pruebas.join('\n')); poner('tallerDiasAviso', t.diasAvisoGarantia);
        }
        document.querySelectorAll('#formDatosTaller input, #formDatosTaller textarea, #formDatosTaller button, #formPruebasTaller input, #formPruebasTaller textarea, #formPruebasTaller button, #btnNuevoServicio')
            .forEach(campo => { campo.disabled = !admin; });
        document.getElementById('listaServicios').innerHTML = t.servicios.map(s => `<div class="list-item list-item-row">
            <div class="list-item-main"><strong>${esc(s.nombre)}</strong>
                <br><small class="text-muted">Mano de obra ${s.precio ? dinero(s.precio) : 'sin precio fijo'} · ${s.garantiaDias ? `garantía de ${s.garantiaDias} días` : 'sin garantía'}</small>
                ${s.sinAutorizacion ? '<br><span class="badge badge-warning">No espera autorización</span>' : ''}</div>
            ${admin ? `<div class="btn-row"><button type="button" class="btn btn-primary btn-sm" data-editar-servicio="${esc(s.id)}">✏️ Editar</button>
                <button type="button" class="btn btn-danger btn-sm" data-quitar-servicio="${esc(s.id)}">🗑️ Quitar</button></div>` : ''}</div>`).join('');
    }

    _abrirServicio(id) {
        const s = (id && this.taller.obtenerServicio(id)) || {};
        this._servicioId = s.id || null;
        document.getElementById('servicioTitulo').textContent = s.id ? '✏️ Editar servicio' : '➕ Nuevo servicio';
        document.getElementById('servicioNombre').value = s.nombre || '';
        document.getElementById('servicioPrecio').value = s.precio || '';
        document.getElementById('servicioCosto').value = s.costo || '';
        document.getElementById('servicioGarantia').value = s.garantiaDias ?? DIAS_GARANTIA;
        document.getElementById('servicioCondiciones').value = s.condiciones ?? this.taller.servicios[0]?.condiciones ?? '';
        document.getElementById('servicioSinAutorizacion').checked = s.sinAutorizacion === true;
        this.app.abrirModal('modalServicio');
        document.getElementById('servicioNombre').focus();
    }

    async _quitarServicio(id) {
        const s = this.taller.obtenerServicio(id);
        if (!s || !await this.ui.confirmar(`¿Quitar "${s.nombre}" de la lista? Las órdenes que ya lo usan no cambian.`,
            { tipo: 'peligro', titulo: 'Quitar servicio', textoAceptar: 'Quitar' })) return;
        this._guardar(() => this.taller.eliminarServicio(id));
    }
}
