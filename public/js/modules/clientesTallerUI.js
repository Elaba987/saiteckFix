// clientesTallerUI.js - Directorio de clientes del taller.
//
// Lista con buscador y ficha: datos de contacto, equipos, órdenes, garantías y
// acceso a su cuenta de fiado (que sigue en su ventana de siempre, cajaUI.js).

import { escaparHTML as esc } from './util.js';
import { insigniaEstado, renglon } from './ordenesUI.js';
import { insigniaGarantia } from './garantiasUI.js';
import { nombreDispositivo, totalOrden } from './estadosOrden.js';
import { enlaceWhatsApp, telefonoWhatsApp } from './mensajes.js';

const POR_PAGINA = 100;
const dinero = n => `$${Math.abs(Number(n) || 0).toFixed(2)}`;
const dia = d => (d ? new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

export class ClientesTallerUI {
    constructor(app) {
        this.app = app;
        this._id = null;          // cliente abierto; '' = nuevo
        this._editando = false;
        this._historial = null;   // { id, equipos, ordenes, garantias }
        this._visibles = POR_PAGINA;
        this._enviando = false;
    }

    get ui() { return this.app.uiManager; }
    get clientes() { return this.app.clientesManager; }
    _puede(p) { return this.app.usuariosManager.tienePermiso(p); }

    inicializar() {
        document.getElementById('clientesTallerBuscar').addEventListener('input', () => { this._visibles = POR_PAGINA; this.pintarLista(); });
        document.getElementById('clientes').addEventListener('click', e => {
            const fila = e.target.closest('[data-ficha-cliente]');
            if (fila) this.abrir(fila.dataset.fichaCliente);
            if (e.target.closest('#btnNuevoClienteTaller')) this.nuevo();
            if (e.target.closest('[data-ver-mas]')) { this._visibles += POR_PAGINA; this.pintarLista(); }
        });
        const modal = document.getElementById('modalFichaCliente');
        modal.addEventListener('click', e => { if (e.target === modal || e.target.closest('[data-cerrar-modal]')) this._cerrar(); });
        const ficha = document.getElementById('fichaClienteContenido');
        ficha.addEventListener('click', e => this._click(e));
        ficha.addEventListener('submit', e => { e.preventDefault(); this._guardar(); });
    }

    _cerrar() {
        this._id = null;
        this._editando = false;
        this.app.cerrarModal('modalFichaCliente');
    }

    olvidar() { this._historial = null; this._cerrar(); }

    refrescar() {
        if (this.ui.currentSection === 'clientes') this.pintarLista();
        if (this._id && !this._editando) this._pintarFicha();
    }

    pintarLista() {
        const lista = this.clientes.buscar(document.getElementById('clientesTallerBuscar').value.trim())
            .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
        const enTaller = new Map();
        for (const o of this.app.ordenesManager.abiertas) enTaller.set(o.clienteId, (enTaller.get(o.clienteId) || 0) + 1);
        const cuerpo = document.querySelector('#tablaClientesTaller tbody');
        cuerpo.innerHTML = lista.length ? lista.slice(0, this._visibles).map(c => `<tr>
                <td><strong>${esc(c.nombre)}</strong>${c.observaciones ? `<br><small class="text-muted">${esc(c.observaciones)}</small>` : ''}</td>
                <td>${esc(c.telefono || '')}${c.correo ? `<br><small class="text-muted">${esc(c.correo)}</small>` : ''}</td>
                <td>${enTaller.get(c.id) ? `<span class="badge badge-primary">🔧 ${enTaller.get(c.id)} en el taller</span>` : ''}</td>
                <td class="${c.saldo > 0 ? 'texto-falta' : ''}">${c.saldo > 0 ? `Debe ${dinero(c.saldo)}` : c.saldo < 0 ? `A favor ${dinero(c.saldo)}` : 'Al corriente'}</td>
                <td><button type="button" class="btn btn-primary btn-sm" data-ficha-cliente="${esc(c.id)}">Abrir</button></td></tr>`).join('')
            + (lista.length > this._visibles ? `<tr class="fila-ver-mas"><td colspan="5"><button type="button" class="btn btn-secondary" data-ver-mas>Mostrar más (${lista.length - this._visibles} restantes)</button></td></tr>` : '')
            : `<tr><td colspan="5"><div class="empty-state"><span class="empty-state-icon">👥</span><p>${this.clientes.clientes.length ? 'Nadie coincide con la búsqueda.' : 'Los clientes se registran solos al recibir su equipo.'}</p></div></td></tr>`;
    }

    nuevo() {
        this._id = '';
        this._editando = true;
        this._pintarFicha();
        this.app.abrirModal('modalFichaCliente');
        document.getElementById('fichaNombre').focus();
    }

    async abrir(id) {
        if (!this.clientes.obtenerConCuenta(id)) { this.ui.advertencia('El cliente ya no está registrado'); return; }
        this._id = id;
        this._editando = false;
        this._historial = null;
        this._pintarFicha();
        this.app.abrirModal('modalFichaCliente');
        const m = this.app.ordenesManager;
        try {
            const [equipos, ordenes, garantias] = await Promise.all([m.dispositivosDe(id), m.deCliente(id), this.app.garantiasManager.deCliente(id)]);
            if (this._id !== id) return;
            this._historial = { id, equipos, ordenes, garantias };
        } catch (error) {
            if (this._id !== id) return;
            this._historial = { id, error: m.errorDeLectura(error, 'No se pudo leer el historial.') };
        }
        if (!this._editando) this._pintarFicha();
    }

    _pintarFicha() {
        const cont = document.getElementById('fichaClienteContenido');
        const c = this._id ? this.clientes.obtenerConCuenta(this._id) : {};
        if (!c) { this._cerrar(); return; }
        document.getElementById('fichaClienteTitulo').textContent = this._id ? `👤 ${c.nombre}` : '👤 Nuevo cliente';
        if (this._editando) {
            cont.innerHTML = `<form id="formFichaCliente" autocomplete="off">
                <div class="form-row"><div class="form-group"><label for="fichaNombre">Nombre *</label><input type="text" id="fichaNombre" maxlength="60" required value="${esc(c.nombre || '')}"></div>
                    <div class="form-group"><label for="fichaTelefono">Teléfono</label><input type="tel" id="fichaTelefono" maxlength="20" value="${esc(c.telefono || '')}"></div></div>
                <div class="form-row"><div class="form-group"><label for="fichaCorreo">Correo (opcional)</label><input type="email" id="fichaCorreo" maxlength="100" value="${esc(c.correo || '')}"></div>
                    <div class="form-group"><label for="fichaDireccion">Dirección (opcional)</label><input type="text" id="fichaDireccion" maxlength="160" value="${esc(c.direccion || '')}"></div></div>
                <div class="form-group"><label for="fichaObservaciones">Observaciones (opcional)</label><textarea id="fichaObservaciones" rows="2" maxlength="400">${esc(c.observaciones || '')}</textarea></div>
                ${this._id ? '<p class="field-hint">Las órdenes y los tickets anteriores conservan los datos con los que se hicieron.</p>' : ''}
                <div class="btn-row"><button type="button" class="btn btn-secondary" data-cancelar>Cancelar</button><button type="submit" class="btn btn-primary">Guardar</button></div></form>`;
            return;
        }
        const h = this._historial?.id === this._id ? this._historial : null;
        const lista = (elementos, vacio) => (!h ? '<p class="text-muted">Cargando…</p>' : elementos.length ? `<div>${elementos.join('')}</div>` : `<p class="text-muted">${vacio}</p>`);
        const recibe = this._puede('ordenes_recibir') && !c.eliminado;
        cont.innerHTML = `
            <ul class="caja-lista">${renglon('Teléfono', c.telefono)}${renglon('Correo', c.correo)}${renglon('Dirección', c.direccion)}${renglon('Observaciones', c.observaciones)}
                ${c.saldo !== undefined || this.clientes.saldoDe(c.id) ? renglon('Cuenta de fiado', this.clientes.saldoDe(c.id) > 0 ? `Debe ${dinero(this.clientes.saldoDe(c.id))}` : 'Al corriente') : ''}</ul>
            <div class="btn-row mb-md">
                ${recibe ? '<button type="button" class="btn btn-primary" data-recibir>📥 Recibir equipo</button>' : ''}
                ${telefonoWhatsApp(c.telefono) ? '<button type="button" class="btn btn-success" data-wa>💬 WhatsApp</button>' : ''}
                <button type="button" class="btn btn-secondary" data-fiado>📒 Cuenta de fiado</button>
                ${c.eliminado ? '' : '<button type="button" class="btn btn-secondary" data-editar>✏️ Editar</button><button type="button" class="btn btn-danger" data-eliminar>🗑️ Eliminar</button>'}
            </div>
            ${h?.error ? `<div class="alert alert-warning">${esc(h.error)}</div>` : `
            <h4 class="caja-subtitulo">Equipos</h4>
            ${lista((h?.equipos || []).map(d => `<div class="list-item list-item-row"><div class="list-item-main"><strong>${esc(nombreDispositivo(d))}</strong>
                <small class="text-muted">${esc([d.tipo, d.color, d.serie].filter(Boolean).join(' · '))}</small></div>
                ${recibe ? `<button type="button" class="btn btn-secondary btn-sm" data-recibir="${esc(d.id)}">📥 Recibir</button>` : ''}</div>`), 'Sin equipos registrados.')}
            <h4 class="caja-subtitulo">Órdenes</h4>
            ${lista((h?.ordenes || []).map(o => `<div class="list-item list-item-row"><div class="list-item-main"><strong>${esc(o.folio)}</strong> ${insigniaEstado(o.estado)}
                <br><small class="text-muted">${dia(o.fecha)} · ${esc(nombreDispositivo(o.dispositivo))} · ${esc(o.servicioNombre || o.problema)}${o.diagnostico?.falla ? ` · Diagnóstico: ${esc(o.diagnostico.falla)}` : ''}</small></div>
                <div class="list-item-side">${dinero(totalOrden(o))} ${this._puede('ordenes') ? `<button type="button" class="btn btn-secondary btn-sm" data-orden="${esc(o.id)}">Abrir</button>` : ''}</div></div>`), 'Sin órdenes.')}
            <h4 class="caja-subtitulo">Garantías</h4>
            ${lista((h?.garantias || []).map(g => `<div class="list-item list-item-row"><div class="list-item-main"><strong>${esc(g.folio)}</strong> ${insigniaGarantia(this.app.garantiasManager, g)}
                <br><small class="text-muted">${esc(g.servicio)} · ${esc(nombreDispositivo(g.dispositivo))} · vence el ${dia(g.vence)}</small></div></div>`), 'Sin garantías.')}`}`;
    }

    async _guardar() {
        if (this._enviando) return;
        this._enviando = true;
        try {
            const v = id => document.getElementById(id).value;
            const datos = { nombre: v('fichaNombre'), telefono: v('fichaTelefono'), correo: v('fichaCorreo'), direccion: v('fichaDireccion'), observaciones: v('fichaObservaciones') };
            const r = this._id ? await this.clientes.actualizar(this._id, datos) : await this.clientes.crear(datos);
            if (!r.success) { if (!r.enProceso) this.ui.advertencia(r.message); return; }
            this.ui.exito(r.message);
            if (!this._id) { this._cerrar(); this.pintarLista(); return; }
            this._editando = false;
            this._pintarFicha();
        } finally { this._enviando = false; }
    }

    async _click(e) {
        const c = this._id ? this.clientes.obtenerConCuenta(this._id) : null;
        if (e.target.closest('[data-cancelar]')) { if (!this._id) this._cerrar(); else { this._editando = false; this._pintarFicha(); } return; }
        if (!c) return;
        if (e.target.closest('[data-editar]')) { this._editando = true; this._pintarFicha(); return; }
        if (e.target.closest('[data-wa]')) { window.open(enlaceWhatsApp(c.telefono, `Hola ${c.nombre.split(' ')[0]}, `), '_blank', 'noopener'); return; }
        if (e.target.closest('[data-fiado]')) { this._cerrar(); this.app.cajaUI.abrirCuentaDe(c.id); return; }
        const recibir = e.target.closest('[data-recibir]');
        if (recibir) {
            const d = this._historial?.equipos?.find(x => x.id === recibir.dataset.recibir);
            this._cerrar();
            this.app.ordenesUI.recibir({ cliente: c, ...(d && { dispositivo: d, dispositivoId: d.id }) });
            return;
        }
        const orden = e.target.closest('[data-orden]');
        if (orden) { this._cerrar(); this.app.ordenesUI.abrir(orden.dataset.orden); return; }
        if (e.target.closest('[data-eliminar]')) {
            if (!await this.ui.confirmar(`¿Eliminar a ${c.nombre}? Sus órdenes, tickets y abonos se conservan.`, { tipo: 'peligro', titulo: 'Eliminar cliente', textoAceptar: 'Eliminar' })) return;
            const r = await this.clientes.eliminar(c.id);
            if (!r.success) { if (!r.enProceso && !r.cancelado) this.ui.advertencia(r.message); return; }
            this.ui.exito(r.message);
            this._cerrar();
            this.pintarLista();
        }
    }
}
