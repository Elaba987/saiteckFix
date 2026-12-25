// ordenesUI.js - Pantalla de Reparaciones: lista, recepción y ficha de la orden.
//
// La ficha siempre dice cuál es el siguiente paso en un solo botón; las pestañas
// son para quien quiere ver o corregir algo. No calcula ni guarda nada por su
// cuenta: las reglas viven en estadosOrden.js y ordenes.js.

import { escaparHTML as esc, sumarDiasISO, resultadoError } from './util.js';
import { Reloj } from './reloj.js';
import { prepararFoto, esFotoValida } from './fotos.js';
import { DIAS_CERRADAS, MAXIMO_FOTOS } from './ordenes.js';
import { MENSAJES, mensajeSugerido, enlaceWhatsApp } from './mensajes.js';
import { htmlRecepcion, htmlServicio, imprimirHoja } from './comprobantes.js';
import {
    ESTADOS, ORDEN_ESTADOS, ESTADOS_SIN_ARREGLO, TIPOS_DISPOSITIVO, DANOS, ACCESORIOS, nombreEstado, nombreDispositivo,
    textoDanos, motivoCambioInvalido, trabajoAutorizado, cotizacionesDe, cotizacionPendiente, cotizacionAutorizada,
    totalOrden, cobradoOrden, saldoOrden, refaccionesDe, rentabilidadOrden, totalCotizacion, estaAtrasada
} from './estadosOrden.js';

const POR_PAGINA = 50;
const dinero = n => `${n < 0 ? '−' : ''}$${Math.abs(Number(n) || 0).toFixed(2)}`;
const dia = iso => (iso ? new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
const fechaHora = iso => (iso ? new Date(iso).toLocaleString('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const opciones = (lista, elegido) => lista.map(([v, t]) => `<option value="${esc(v)}" ${v === elegido ? 'selected' : ''}>${esc(t)}</option>`).join('');

export const insigniaEstado = estado => {
    const e = ESTADOS[estado];
    return e ? `<span class="badge badge-${e.tono}">${e.icono} ${esc(e.nombre)}</span>` : '';
};
export const renglon = (etiqueta, valor) => (valor ? `<li><span class="text-muted">${esc(etiqueta)}</span><span class="orden-dato">${esc(valor)}</span></li>` : '');

const PESTANAS = [
    ['resumen', '📋 Resumen'], ['diagnostico', '🔍 Diagnóstico'], ['cotizacion', '🧾 Cotización'],
    ['trabajo', '🔧 Reparación'], ['entrega', '🤝 Entrega'], ['fotos', '📷 Fotos'], ['historial', '🕒 Historial']
];

export class OrdenesUI {
    constructor(app) {
        this.app = app;
        this._visibles = POR_PAGINA;
        this._antiguas = null;          // { clave, lista } consultadas al filtrar por fechas viejas
        this._folio = null;
        this._pestana = 'resumen';
        this._ordenAbierta = null;      // copia mostrada (o la única, si es una orden antigua)
        this._sucio = false;            // hay algo escrito en la ficha sin guardar
        this._enviando = false;
        this._recepcion = null;         // { modo: 'nueva'|'editar'|'garantia', cliente, fotos, … }
    }

    get ui() { return this.app.uiManager; }
    get ordenes() { return this.app.ordenesManager; }
    get taller() { return this.app.tallerManager; }
    _puede(p) { return this.app.usuariosManager.tienePermiso(p); }
    /** El teléfono y el correo solo los ve quien recibe equipos o lleva clientes */
    veContacto() { return this._puede('clientes') || this._puede('ordenes_recibir'); }

    async _una(fn) {
        if (this._enviando) return undefined;
        this._enviando = true;
        document.body.classList.add('guardando');
        try { return await fn(); }
        finally { this._enviando = false; document.body.classList.remove('guardando'); }
    }

    /** Avisa el resultado de una operación. Devuelve true si salió bien. */
    _avisar(r) {
        if (r.success) this.ui.exito(r.message);
        else if (!r.enProceso && !r.cancelado) this.ui.advertencia(r.message);
        return r.success;
    }

    inicializar() {
        const seccion = document.getElementById('ordenes');
        seccion.addEventListener('click', e => this._clickLista(e));
        ['ordenesBuscar', 'ordenesEstado', 'ordenesTecnico', 'ordenesDesde', 'ordenesHasta'].forEach(id =>
            document.getElementById(id).addEventListener('input', () => { this._visibles = POR_PAGINA; this._filtrosCambiaron(); }));
        document.getElementById('ordenesEstado').innerHTML = opciones([
            ['abiertas', 'En el taller'], ['', 'Todas'], ['cerradas', 'Cerradas'],
            ...ORDEN_ESTADOS.map(e => [e, `${ESTADOS[e].icono} ${ESTADOS[e].nombre}`])
        ], 'abiertas');

        for (const id of ['modalOrden', 'modalRecepcion']) {
            const modal = document.getElementById(id);
            modal.addEventListener('click', e => { if (e.target === modal || e.target.closest('[data-cerrar-modal]')) this._cerrar(id); });
        }
        const ficha = document.getElementById('ordenContenido');
        ficha.addEventListener('click', e => this._clickFicha(e));
        ficha.addEventListener('submit', e => { e.preventDefault(); this._submitFicha(e.target, e.submitter?.value); });
        ficha.addEventListener('input', e => this._inputFicha(e));
        ficha.addEventListener('change', e => this._changeFicha(e));

        const recepcion = document.getElementById('recepcionContenido');
        recepcion.addEventListener('click', e => this._clickRecepcion(e));
        recepcion.addEventListener('input', e => { if (e.target.id === 'recCliente') this._sugerirClientes(); });
        recepcion.addEventListener('change', e => { if (e.target.id === 'recFotos') this._agregarFotosRecepcion(e.target); });
        recepcion.addEventListener('submit', e => { e.preventDefault(); this._guardarRecepcion(); });
    }

    async _cerrar(id) {
        if (id === 'modalOrden' && this._sucio
            && !await this.ui.confirmar('Escribiste algo que no se ha guardado. ¿Cerrar la orden?', { textoAceptar: 'Cerrar sin guardar' })) return;
        if (id === 'modalOrden') { this._folio = null; this._sucio = false; }
        this.app.cerrarModal(id);
    }

    /** Al cambiar de perfil no queda abierto nada del anterior */
    olvidar() {
        this._folio = this._ordenAbierta = this._recepcion = this._antiguas = null;
        this._sucio = false;
        ['modalOrden', 'modalRecepcion'].forEach(id => this.app.cerrarModal(id));
    }

    /** Llegaron cambios: se redibuja lo visible sin borrar lo que alguien esté escribiendo */
    refrescar() {
        if (this.ui.currentSection === 'ordenes') this.pintarLista();
        if (this._folio && !this._sucio && !this._enviando) this._pintarFicha();
    }

    // ═════════════════════════════════════════════════════════════
    // LISTA
    // ═════════════════════════════════════════════════════════════

    _filtros() {
        const v = id => document.getElementById(id).value;
        return { texto: v('ordenesBuscar'), estado: v('ordenesEstado'), tecnicoId: v('ordenesTecnico'), desde: v('ordenesDesde'), hasta: v('ordenesHasta') };
    }

    verEstado(estado) {
        for (const id of ['ordenesBuscar', 'ordenesTecnico', 'ordenesDesde', 'ordenesHasta']) document.getElementById(id).value = '';
        document.getElementById('ordenesEstado').value = estado;
        this._visibles = POR_PAGINA;
        this.pintarLista();
    }

    /** Con fechas anteriores a lo que hay en el equipo, las órdenes se piden al servidor */
    async _filtrosCambiaron() {
        const f = this._filtros();
        const limite = sumarDiasISO(Reloj.dia(), -DIAS_CERRADAS);
        const clave = f.desde ? `${f.desde}|${f.hasta || Reloj.dia()}` : null;
        if (!clave || f.desde >= limite || (f.hasta && f.hasta < f.desde)) { this._antiguas = null; this.pintarLista(); return; }
        if (this._antiguas?.clave !== clave) {
            this._antiguas = { clave, lista: null };
            this.pintarLista();
            try {
                const lista = await this.ordenes.porRango(f.desde, f.hasta || Reloj.dia());
                if (this._antiguas?.clave !== clave) return;
                this._antiguas.lista = lista.reverse();
            } catch (error) {
                if (this._antiguas?.clave !== clave) return;
                this._antiguas = null;
                this.ui.error(this.ordenes.errorDeLectura(error, 'No se pudieron leer las órdenes de esas fechas.'));
            }
        }
        this.pintarLista();
    }

    pintarLista() {
        const tecnico = document.getElementById('ordenesTecnico');
        const elegido = tecnico.value;
        tecnico.innerHTML = opciones([['', 'Todos los técnicos'], ['sin', 'Sin asignar'],
            ...this.app.usuariosManager.obtenerTodos().map(u => [u.id, u.nombre])], elegido);
        document.getElementById('btnRecibirEquipo').classList.toggle('hidden', !this._puede('ordenes_recibir'));

        const cuenta = this.ordenes.contarPorEstado();
        const f = this._filtros();
        document.getElementById('ordenesResumen').innerHTML = ORDEN_ESTADOS.filter(e => cuenta[e]).map(e =>
            `<button type="button" class="chip ${f.estado === e ? 'is-activo' : ''}" data-ver-estado="${e}">${ESTADOS[e].icono} ${esc(ESTADOS[e].nombre)} <strong>${cuenta[e]}</strong></button>`).join('')
            || '<span class="text-muted">No hay equipos en el taller.</span>';

        const cuerpo = document.querySelector('#tablaOrdenes tbody');
        const cargando = this._antiguas && !this._antiguas.lista;
        const lista = this.ordenes.filtrar(f, this._antiguas?.lista || this.ordenes.obtenerTodas());
        const hoy = Reloj.dia();
        if (!lista.length) {
            const esFolio = /^f-/i.test(f.texto.trim());
            cuerpo.innerHTML = `<tr><td colspan="7"><div class="empty-state"><span class="empty-state-icon">🔧</span>
                <p>${cargando ? 'Buscando órdenes…' : f.texto || f.desde || f.tecnicoId ? 'Ninguna orden coincide con la búsqueda.' : 'Aquí aparecerán los equipos que recibas.'}</p>
                ${esFolio ? `<button type="button" class="btn btn-secondary" data-buscar-folio>Buscar ${esc(f.texto.trim().toUpperCase())} entre las anteriores</button>` : ''}
                </div></td></tr>`;
            return;
        }
        const pendientes = new Set(this.ordenes.estadoSync.idsPendientes);
        cuerpo.innerHTML = lista.slice(0, this._visibles).map(o => {
            const saldo = saldoOrden(o);
            return `<tr>
                <td><strong>${esc(o.folio)}</strong>${o.tipo === 'garantia' ? ' <span class="badge badge-warning">🛡️ Garantía</span>' : ''}${pendientes.has(o.id) ? ' <span title="Se sincroniza cuando vuelva internet">⏳</span>' : ''}</td>
                <td>${esc(o.cliente?.nombre)}${this.veContacto() && o.cliente?.telefono ? `<br><small class="text-muted">${esc(o.cliente.telefono)}</small>` : ''}</td>
                <td>${esc(nombreDispositivo(o.dispositivo))}<br><small class="text-muted">${esc(o.servicioNombre || o.problema)}</small></td>
                <td>${insigniaEstado(o.estado)}${o.abierta === false && o.estado !== 'entregado' ? '<br><small class="text-muted">Devuelto</small>' : ''}${estaAtrasada(o, hoy) ? '<br><small class="text-danger">⏰ Atrasada</small>' : ''}</td>
                <td>${esc(o.tecnico?.nombre || 'Sin asignar')}</td>
                <td>${dia(o.fecha)}${o.abierta !== false && o.fechaEstimada ? `<br><small class="text-muted">Para el ${dia(o.fechaEstimada)}</small>` : ''}</td>
                <td><div class="table-actions"><button type="button" class="btn btn-primary btn-sm" data-abrir-orden="${esc(o.id)}">Abrir</button>
                    ${o.abierta !== false && saldo > 0 ? `<small class="text-muted">Saldo ${dinero(saldo)}</small>` : ''}</div></td>
            </tr>`;
        }).join('') + (lista.length > this._visibles ? `<tr class="fila-ver-mas"><td colspan="7">
            <button type="button" class="btn btn-secondary" data-ver-mas>Mostrar más (${lista.length - this._visibles} restantes)</button></td></tr>` : '');
    }

    _clickLista(e) {
        const estado = e.target.closest('[data-ver-estado]');
        if (estado) {
            const select = document.getElementById('ordenesEstado');
            select.value = select.value === estado.dataset.verEstado ? 'abiertas' : estado.dataset.verEstado;
            this._visibles = POR_PAGINA;
            this.pintarLista();
        }
        const abrir = e.target.closest('[data-abrir-orden]');
        if (abrir) this.abrir(abrir.dataset.abrirOrden);
        if (e.target.closest('[data-ver-mas]')) { this._visibles += POR_PAGINA; this.pintarLista(); }
        if (e.target.closest('#btnRecibirEquipo')) this.recibir();
        if (e.target.closest('[data-buscar-folio]')) this.abrir(document.getElementById('ordenesBuscar').value.trim().toUpperCase());
    }

    // ═════════════════════════════════════════════════════════════
    // RECEPCIÓN
    // ═════════════════════════════════════════════════════════════

    /** Formulario de recepción. `previo`: { cliente?, garantia?, dispositivo? } */
    recibir(previo = {}) {
        if (!this._puede('ordenes_recibir')) { this.ui.advertencia('Tu perfil no tiene permiso para recibir equipos'); return; }
        // Cerrar la ventana por error no pierde lo capturado
        if (this._recepcion?.modo === 'nueva' && !previo.cliente && !previo.garantia) { this.app.abrirModal('modalRecepcion'); return; }
        const g = previo.garantia || null;
        this._recepcion = {
            modo: g ? 'garantia' : 'nueva', garantia: g, fotos: [],
            cliente: g ? { id: g.clienteId, nombre: g.cliente.nombre, telefono: g.cliente.telefono } : previo.cliente || null,
            dispositivo: g?.dispositivo || previo.dispositivo || {}, dispositivoId: g?.dispositivoId || previo.dispositivoId || null,
            valores: g ? { servicioId: g.servicioId } : {}
        };
        this._pintarRecepcion();
        this.app.abrirModal('modalRecepcion');
        document.getElementById(this._recepcion.cliente ? 'recProblema' : 'recCliente')?.focus();
        if (this._recepcion.cliente && !g) this._cargarEquiposDelCliente();
    }

    _editarRecepcion(orden) {
        this._recepcion = {
            modo: 'editar', folio: orden.folio, cliente: orden.cliente, fotos: [], dispositivo: orden.dispositivo,
            valores: { ...orden, tecnicoId: orden.tecnico?.id || '' }, servicioFijo: Object.keys(orden.cotizaciones || {}).length > 0
        };
        this._pintarRecepcion();
        this.app.abrirModal('modalRecepcion');
    }

    _htmlCliente() {
        const r = this._recepcion;
        if (r.cliente) {
            return `<div class="info-panel is-primary"><strong>${esc(r.cliente.nombre)}</strong>${r.cliente.telefono ? ` · ${esc(r.cliente.telefono)}` : ''}
                ${r.modo === 'nueva' ? '<button type="button" class="btn btn-link btn-sm" data-cambiar-cliente>cambiar</button>' : ''}</div>
                <div id="recEquipos" class="chips"></div>`;
        }
        return `<div class="form-group">
                <label for="recCliente">Nombre o teléfono del cliente *</label>
                <div class="buscador-venta">
                    <input type="text" id="recCliente" autocomplete="off" maxlength="60" placeholder="Escribe para buscarlo o registrarlo">
                    <ul id="recClientesLista" class="sugerencias hidden"></ul>
                </div>
            </div>
            <div class="form-group"><label for="recTelefono">Teléfono</label>
                <input type="tel" id="recTelefono" maxlength="20" inputmode="tel" placeholder="Para avisarle por WhatsApp">
                <small class="field-hint">Si el cliente es nuevo, se registra al guardar.</small></div>`;
    }

    _pintarRecepcion() {
        const r = this._recepcion, d = r.dispositivo || {}, v = r.valores;
        const casilla = (grupo, valor, texto, marcada) =>
            `<label><input type="checkbox" data-grupo="${grupo}" value="${esc(valor)}" ${marcada ? 'checked' : ''}> ${esc(texto)}</label>`;
        document.getElementById('recepcionTitulo').textContent =
            r.modo === 'editar' ? `✏️ Editar recepción de ${r.folio}` : r.modo === 'garantia' ? `🛡️ Garantía de la orden ${r.garantia.folio}` : '📥 Recibir equipo';
        const extra = (v.accesorios || []).filter(a => !ACCESORIOS.includes(a)).join(', ');
        document.getElementById('recepcionContenido').innerHTML = `
        <form id="formRecepcion" autocomplete="off">
            ${r.garantia ? `<div class="info-panel">Se reparó: <strong>${esc(r.garantia.servicio)}</strong>. Garantía hasta el ${dia(r.garantia.vence)}.<br><small>${esc(r.garantia.condiciones || '')}</small></div>` : ''}
            <div id="recClienteZona">${this._htmlCliente()}</div>
            <div class="form-row">
                <div class="form-group"><label for="recTipo">Equipo</label><select id="recTipo">${opciones(TIPOS_DISPOSITIVO.map(t => [t, t]), d.tipo || 'Celular')}</select></div>
                <div class="form-group"><label for="recMarca">Marca *</label><input type="text" id="recMarca" maxlength="40" list="recMarcas" value="${esc(d.marca || '')}" placeholder="Samsung, Apple, Motorola…">
                    <datalist id="recMarcas">${['Apple', 'Samsung', 'Motorola', 'Xiaomi', 'Huawei', 'Honor', 'Oppo', 'Realme', 'ZTE', 'Nokia'].map(m => `<option value="${m}">`).join('')}</datalist></div>
            </div>
            <div class="form-row">
                <div class="form-group"><label for="recModelo">Modelo</label><input type="text" id="recModelo" maxlength="60" value="${esc(d.modelo || '')}" placeholder="Galaxy A54"></div>
                <div class="form-group"><label for="recColor">Color</label><input type="text" id="recColor" maxlength="30" value="${esc(d.color || '')}"></div>
            </div>
            <div class="form-group"><label for="recProblema">¿Qué problema reporta el cliente? *</label>
                <textarea id="recProblema" rows="2" maxlength="600" placeholder="No carga, pantalla estrellada…">${esc(v.problema || '')}</textarea></div>
            <div class="form-group"><label for="recServicio">Servicio</label>
                <select id="recServicio" ${r.servicioFijo ? 'disabled' : ''}>${opciones([['', 'Por definir en el diagnóstico'], ...this.taller.servicios.map(s => [s.id, s.nombre])], v.servicioId || '')}</select>
                ${r.servicioFijo ? '<small class="field-hint">Ya hay una cotización: el servicio se cambia ahí.</small>' : ''}</div>
            <div class="form-group"><label>¿Qué deja además del equipo?</label>
                <div class="checkbox-grid">${ACCESORIOS.map(a => casilla('accesorios', a, a, (v.accesorios || []).includes(a))).join('')}</div>
                <input type="text" id="recOtrosAccesorios" maxlength="120" value="${esc(extra)}" placeholder="Otros, separados por comas" aria-label="Otros accesorios"></div>
            <div class="form-group"><label>Daños que ya trae</label>
                <div class="checkbox-grid">${Object.entries(DANOS).map(([k, t]) => casilla('danos', k, t, (v.danos || []).includes(k))).join('')}</div>
                <input type="text" id="recEstadoFisico" maxlength="400" value="${esc(v.estadoFisico || '')}" placeholder="Detalles: raya en la esquina, sin tornillos…" aria-label="Detalles del estado físico"></div>
            ${r.modo === 'editar' ? '' : `<div class="form-group"><label for="recFotos">Fotos del equipo (hasta ${MAXIMO_FOTOS})</label>
                <input type="file" id="recFotos" accept="image/*" multiple><div id="recFotosLista" class="orden-fotos"></div></div>`}
            <details class="orden-mas" ${r.modo === 'editar' ? 'open' : ''}><summary>Más datos (opcional)</summary>
                <div class="form-row">
                    <div class="form-group"><label for="recSerie">Serie o IMEI</label><input type="text" id="recSerie" maxlength="40" value="${esc(d.serie || '')}" placeholder="Marca *#06#"></div>
                    <div class="form-group"><label for="recFecha">Fecha estimada de entrega</label><input type="date" id="recFecha" min="${v.fechaEstimada && v.fechaEstimada < Reloj.dia() ? v.fechaEstimada : Reloj.dia()}" value="${esc(v.fechaEstimada || '')}"></div>
                </div>
                <div class="form-group"><label for="recTecnico">Técnico</label><select id="recTecnico">${opciones([['', 'Sin asignar'], ...this.app.usuariosManager.obtenerTodos().map(u => [u.id, u.nombre])], v.tecnicoId || '')}</select></div>
                <div class="form-group"><label for="recObservaciones">Observaciones del cliente</label><textarea id="recObservaciones" rows="2" maxlength="600">${esc(v.observacionesCliente || '')}</textarea></div>
            </details>
            <p class="field-hint">🔒 No anotes contraseñas, PIN ni patrones. Si hace falta, el cliente desbloquea el equipo.</p>
            <div class="btn-row form-actions">
                <button type="button" class="btn btn-secondary" data-cancelar-recepcion>Cancelar</button>
                <button type="submit" class="btn btn-primary">${r.modo === 'editar' ? 'Guardar cambios' : '✅ Registrar orden'}</button>
            </div>
        </form>`;
        this._pintarFotosRecepcion();
    }

    _sugerirClientes() {
        const lista = document.getElementById('recClientesLista');
        const texto = document.getElementById('recCliente').value.trim();
        const encontrados = texto.length < 2 ? [] : this.app.clientesManager.buscar(texto).filter(c => !c.eliminado).slice(0, 6);
        lista.classList.toggle('hidden', !encontrados.length);
        lista.innerHTML = encontrados.map(c => `<li class="sugerencia-item" data-elegir-cliente="${esc(c.id)}">
            <span class="sugerencia-nombre">${esc(c.nombre)}</span><span class="sugerencia-meta">${esc(c.telefono || 'sin teléfono')}</span></li>`).join('');
    }

    _clickRecepcion(e) {
        const elegido = e.target.closest('[data-elegir-cliente]');
        if (elegido) {
            const c = this.app.clientesManager.obtenerPorId(elegido.dataset.elegirCliente);
            if (!c) return;
            this._recepcion.cliente = c;
            document.getElementById('recClienteZona').innerHTML = this._htmlCliente();
            this._cargarEquiposDelCliente();
            document.getElementById('recMarca').focus();
            return;
        }
        if (e.target.closest('[data-cambiar-cliente]')) {
            this._recepcion.cliente = null;
            this._recepcion.dispositivoId = null;
            document.getElementById('recClienteZona').innerHTML = this._htmlCliente();
            document.getElementById('recCliente').focus();
            return;
        }
        const equipo = e.target.closest('[data-equipo]');
        if (equipo) {
            const d = this._recepcion.equipos.find(x => x.id === equipo.dataset.equipo);
            this._recepcion.dispositivoId = d.id;
            for (const [id, campo] of [['recTipo', 'tipo'], ['recMarca', 'marca'], ['recModelo', 'modelo'], ['recColor', 'color'], ['recSerie', 'serie']]) {
                document.getElementById(id).value = d[campo] || '';
            }
            document.getElementById('recProblema').focus();
            return;
        }
        const quitar = e.target.closest('[data-quitar-foto]');
        if (quitar) { this._recepcion.fotos.splice(Number(quitar.dataset.quitarFoto), 1); this._pintarFotosRecepcion(); return; }
        if (e.target.closest('[data-cancelar-recepcion]')) { this._recepcion = null; this._cerrar('modalRecepcion'); }
    }

    /** Equipos que el cliente ya trajo: un toque llena los datos */
    async _cargarEquiposDelCliente() {
        const r = this._recepcion;
        try {
            r.equipos = await this.ordenes.dispositivosDe(r.cliente.id);
        } catch (_) { return; /* sin conexión: se captura a mano */ }
        const zona = document.getElementById('recEquipos');
        if (!zona || this._recepcion !== r) return;
        zona.innerHTML = r.equipos.map(d => `<button type="button" class="chip" data-equipo="${esc(d.id)}">📱 ${esc(nombreDispositivo(d))}</button>`).join('');
    }

    async _leerFotos(campo, lugar) {
        const listas = [];
        for (const archivo of [...campo.files].slice(0, lugar)) {
            try { listas.push(await prepararFoto(archivo)); }
            catch (error) { this.ui.advertencia(resultadoError(error, 'No se pudo leer la foto', 'ORD-003').message); }
        }
        if (campo.files.length > lugar) this.ui.info(`Cada orden admite hasta ${MAXIMO_FOTOS} fotos.`);
        campo.value = '';
        return listas;
    }

    async _agregarFotosRecepcion(campo) {
        const r = this._recepcion;
        r.leyendo = this._leerFotos(campo, MAXIMO_FOTOS - r.fotos.length);
        r.fotos.push(...await r.leyendo);
        r.leyendo = null;
        if (this._recepcion === r) this._pintarFotosRecepcion();
    }

    _pintarFotosRecepcion() {
        const zona = document.getElementById('recFotosLista');
        if (zona) zona.innerHTML = this._recepcion.fotos.map((f, i) => `<figure><img src="${f}" alt="Foto ${i + 1}">
            <button type="button" class="btn btn-danger btn-sm" data-quitar-foto="${i}">Quitar</button></figure>`).join('');
    }

    async _guardarRecepcion() {
        await this._una(async () => {
            const r = this._recepcion;
            await r.leyendo;
            const v = id => document.getElementById(id)?.value ?? '';
            const marcadas = grupo => [...document.querySelectorAll(`#formRecepcion [data-grupo="${grupo}"]:checked`)].map(c => c.value);
            const tecnico = this.app.usuariosManager.obtenerPorId(v('recTecnico'));
            const datos = {
                dispositivo: { tipo: v('recTipo'), marca: v('recMarca'), modelo: v('recModelo'), color: v('recColor'), serie: v('recSerie') },
                dispositivoId: r.dispositivoId, problema: v('recProblema'), servicioId: v('recServicio'),
                accesorios: [...marcadas('accesorios'), ...v('recOtrosAccesorios').split(',').map(a => a.trim()).filter(Boolean)],
                danos: marcadas('danos'), estadoFisico: v('recEstadoFisico'), observacionesCliente: v('recObservaciones'),
                fechaEstimada: v('recFecha'), tecnico: tecnico ? { id: tecnico.id, nombre: tecnico.nombre } : null
            };
            if (r.modo === 'editar') {
                const res = await this.ordenes.editarRecepcion(r.folio, datos);
                if (!this._avisar(res)) return;
                this._recepcion = null;
                this.app.cerrarModal('modalRecepcion');
                this._pintarFicha();
                return;
            }
            // Se revisa la orden antes de dar de alta al cliente: si falta algo no queda un cliente a medias
            const revision = this.ordenes.revisarRecepcion(datos);
            if (!revision.success) { this.ui.advertencia(revision.message); return; }
            if (!r.cliente) {
                const c = await this.app.clientesManager.crear({ nombre: v('recCliente'), telefono: v('recTelefono') });
                if (c.duplicado) {
                    const usar = await this.ui.confirmar(`Ya hay un cliente llamado ${c.cliente.nombre}${c.cliente.telefono ? ` (${c.cliente.telefono})` : ''}. ¿Es la misma persona?`,
                        { titulo: 'Cliente registrado', textoAceptar: 'Sí, usarlo', textoCancelar: 'No, revisar' });
                    if (!usar) { this.ui.info('Escribe su teléfono o su nombre completo para distinguirlos.'); return; }
                } else if (!c.success) { if (!c.enProceso) this.ui.advertencia(c.message); return; }
                r.cliente = c.cliente;
            }
            const res = await this.ordenes.crear({ ...datos, cliente: r.cliente, fotos: r.fotos, garantia: r.garantia });
            if (!res.success) { this._avisar(res); return; }
            this._recepcion = null;
            this.app.cerrarModal('modalRecepcion');
            this.app.actualizarDashboard();
            if (this.ui.currentSection === 'ordenes') this.pintarLista();
            await this._ofrecerTrasRecibir(res);
        });
    }

    async _ofrecerTrasRecibir({ orden, message }) {
        const r = await this.ui.dialogo({
            tipo: 'exito', titulo: `Orden ${orden.folio}`, mensaje: message,
            detalles: [{ etiqueta: 'Cliente', valor: orden.cliente.nombre }, { etiqueta: 'Equipo', valor: nombreDispositivo(orden.dispositivo) }],
            botones: [
                { id: 'listo', texto: 'Listo', variante: 'secondary' },
                { id: 'whatsapp', texto: '💬 Avisar por WhatsApp', variante: 'secondary' },
                { id: 'imprimir', texto: '🖨️ Imprimir hoja', variante: 'primary', predeterminado: true }
            ]
        });
        if (r?.id === 'imprimir') imprimirHoja(htmlRecepcion(orden, this.taller), `Orden ${orden.folio}`);
        if (r?.id === 'whatsapp') this._abrirWhatsApp(orden, MENSAJES.recepcion.texto(orden, this.taller.negocio));
    }

    // ═════════════════════════════════════════════════════════════
    // FICHA DE LA ORDEN
    // ═════════════════════════════════════════════════════════════

    async abrir(folio, pestana = 'resumen') {
        if (!this._puede('ordenes') && !this._puede('garantias')) { this.ui.advertencia('Tu perfil no puede ver las órdenes'); return; }
        try {
            const orden = await this.ordenes.cargarOrden(folio);
            if (!orden) { this.ui.advertencia(`No existe la orden ${folio}`); return; }
            this._ordenAbierta = orden;
        } catch (error) {
            this.ui.error(this.ordenes.errorDeLectura(error, 'No se pudo abrir la orden.'));
            return;
        }
        this._folio = folio;
        this._pestana = pestana;
        this._sucio = false;
        this._fotos = null;
        this._pintarFicha();
        this.app.abrirModal('modalOrden');
    }

    _orden() {
        const local = this.ordenes.obtenerPorFolio(this._folio);
        if (local) this._ordenAbierta = local;
        return this._ordenAbierta;
    }

    /** Qué toca hacer ahora: { texto, pestana } abre una pestaña; { texto, estado } avanza la orden */
    siguientePaso(o) {
        if (o.abierta === false) return null;
        if (ESTADOS_SIN_ARREGLO.includes(o.estado)) return { texto: '🤝 Devolver el equipo', pestana: 'entrega' };
        if (cotizacionPendiente(o)) return { texto: '✋ Registrar la respuesta del cliente', pestana: 'cotizacion' };
        if (!o.diagnostico && !trabajoAutorizado(o)) return { texto: '🔍 Registrar diagnóstico', pestana: 'diagnostico' };
        if (o.tipo === 'garantia' && o.garantiaProcede == null) return { texto: '🛡️ Decidir si procede la garantía', pestana: 'diagnostico' };
        if (!trabajoAutorizado(o)) return { texto: '🧾 Hacer la cotización', pestana: 'cotizacion' };
        return {
            esperando_refacciones: { texto: '📦 Ya llegaron las refacciones', estado: 'listo_reparacion' },
            en_reparacion:         { texto: '🧪 Pasar a pruebas', estado: 'en_pruebas' },
            en_pruebas:            { texto: '✅ Reparación terminada', estado: 'reparacion_terminada' },
            reparacion_terminada:  { texto: '📲 Listo para entregar', estado: 'listo_entregar' },
            listo_entregar:        { texto: '🤝 Cobrar y entregar', pestana: 'entrega' }
        }[o.estado] || { texto: '🔧 Empezar la reparación', estado: 'en_reparacion' };
    }

    _pintarFicha() {
        const o = this._orden();
        if (!o) return;
        this._sucio = false;
        document.getElementById('ordenTitulo').textContent = `🔧 Orden ${o.folio}`;
        const paso = this.siguientePaso(o);
        const contenido = {
            resumen: () => this._htmlResumen(o), diagnostico: () => this._htmlDiagnostico(o), cotizacion: () => this._htmlCotizacion(o),
            trabajo: () => this._htmlTrabajo(o), entrega: () => this._htmlEntrega(o), fotos: () => this._htmlFotos(o), historial: () => this._htmlHistorial(o)
        }[this._pestana]();
        document.getElementById('ordenContenido').innerHTML = `
            <div class="info-panel ${o.abierta === false ? '' : 'is-primary'} orden-encabezado">
                <div><strong>${esc(o.cliente?.nombre)}</strong> · ${esc(nombreDispositivo(o.dispositivo))}<br>${insigniaEstado(o.estado)}
                    ${o.tipo === 'garantia' ? `<button type="button" class="btn btn-link btn-sm" data-abrir="${esc(o.garantiaDe.folio)}">🛡️ Garantía de ${esc(o.garantiaDe.folio)}</button>` : ''}</div>
                ${paso ? `<button type="button" class="btn btn-primary" data-paso>${paso.texto}</button>` : ''}
            </div>
            <div class="detalle-tabs" role="tablist">${PESTANAS.map(([id, texto]) =>
                `<button type="button" role="tab" aria-selected="${id === this._pestana}" class="detalle-tab-btn ${id === this._pestana ? 'active' : ''}" data-pestana="${id}">${texto}</button>`).join('')}</div>
            <div id="ordenPestana">${contenido}</div>`;
        if (this._pestana === 'fotos') this._cargarFotos(o);
        if (this._pestana === 'cotizacion') this._recalcularCotizacion();
    }

    _htmlResumen(o) {
        const abierta = o.abierta !== false;
        const estados = ORDEN_ESTADOS.filter(e => !motivoCambioInvalido(o, e) && (e !== 'cancelado' || this._puede('ordenes_gestionar')));
        const d = o.dispositivo || {};
        const clave = mensajeSugerido(o);
        return `
            <ul class="caja-lista">
                ${renglon('Recibida', `${fechaHora(o.fecha)}${o.recibio?.nombre ? `, por ${o.recibio.nombre}` : ''}`)}
                ${this.veContacto() ? renglon('Teléfono', o.cliente?.telefono) + renglon('Correo', o.cliente?.correo) : ''}
                ${renglon('Equipo', [d.tipo, nombreDispositivo(d), d.color].filter(Boolean).join(', '))}${renglon('Serie o IMEI', d.serie)}
                ${renglon('Problema reportado', o.problema)}${renglon('Servicio', o.servicioNombre)}
                ${renglon('Accesorios', (o.accesorios || []).join(', ') || 'Ninguno')}${renglon('Daños previos', textoDanos(o.danos) || 'Ninguno')}
                ${renglon('Estado físico', o.estadoFisico)}${renglon('Observaciones', o.observacionesCliente)}
                ${renglon('Entrega estimada', dia(o.fechaEstimada))}${renglon('Técnico', o.tecnico?.nombre || 'Sin asignar')}
                ${o.garantiaProcede != null ? renglon('Garantía', `${o.garantiaProcede ? 'Procede' : 'No procede'}${o.garantiaMotivo ? `: ${o.garantiaMotivo}` : ''}`) : ''}
                ${o.garantia ? renglon('Garantía hasta', dia(o.garantia.vence)) : ''}
            </ul>
            <div class="btn-row mb-md">
                ${abierta && this._puede('ordenes_recibir') ? '<button type="button" class="btn btn-secondary" data-editar-recepcion>✏️ Editar recepción</button>' : ''}
                <button type="button" class="btn btn-secondary" data-imprimir="recepcion">🖨️ Hoja de recepción</button>
                <button type="button" class="btn btn-secondary" data-imprimir="servicio">🧾 Comprobante de servicio</button>
            </div>
            ${abierta && this._puede('ordenes_reparar') && estados.length ? `
            <form data-form="estado" class="config-section"><h4>Cambiar estado</h4>
                <div class="form-row">
                    <div class="form-group"><label for="ordenEstado">Nuevo estado</label>
                        <select id="ordenEstado">${opciones(estados.map(e => [e, `${ESTADOS[e].icono} ${ESTADOS[e].nombre}`]), estados[0])}</select></div>
                    <div class="form-group"><label for="ordenEstadoNota">Nota (opcional)</label><input type="text" id="ordenEstadoNota" maxlength="400"></div>
                </div>
                <div class="form-group ${ESTADOS_SIN_ARREGLO.includes(estados[0]) ? '' : 'hidden'}" id="grupoCargoRevision"><label for="ordenCargoRevision">Cobro por la revisión (opcional)</label>
                    <input type="number" id="ordenCargoRevision" min="0" step="0.01" placeholder="0.00"></div>
                <button type="submit" class="btn btn-secondary">Cambiar estado</button>
                ${trabajoAutorizado(o) ? '' : '<small class="field-hint">Los estados de reparación aparecen cuando el cliente autoriza.</small>'}
            </form>` : ''}
            ${abierta && this._puede('ordenes_gestionar') ? `
            <form data-form="tecnico" class="config-section"><h4>Técnico</h4><div class="caja-form-fila">
                <select id="ordenTecnico" aria-label="Técnico">${opciones([['', 'Sin asignar'], ...this.app.usuariosManager.obtenerTodos().map(u => [u.id, u.nombre])], o.tecnico?.id || '')}</select>
                <button type="submit" class="btn btn-secondary">Asignar</button></div></form>` : ''}
            ${this.veContacto() ? `
            <div class="config-section"><h4>💬 Avisar por WhatsApp</h4>
                <div class="form-group"><label for="ordenMensaje">Mensaje</label>
                    <select id="ordenMensaje">${opciones(Object.entries(MENSAJES).map(([k, m]) => [k, m.nombre]), clave)}</select></div>
                <textarea id="ordenMensajeTexto" rows="5" maxlength="1200" aria-label="Texto del mensaje" data-libre>${esc(MENSAJES[clave].texto(o, this.taller.negocio))}</textarea>
                <button type="button" class="btn btn-success mt-sm" data-whatsapp>Abrir WhatsApp</button>
                <small class="field-hint">Se abre con el mensaje escrito: tú decides si lo envías.</small></div>` : ''}`;
    }

    _htmlDiagnostico(o) {
        const d = o.diagnostico || {};
        const puede = o.abierta !== false && this._puede('ordenes_reparar');
        const campos = [['falla', 'Falla encontrada *', 600], ['causa', 'Causa probable', 600], ['pruebas', 'Pruebas que hiciste', 600],
            ['componentes', 'Componentes revisados', 400], ['solucion', 'Solución propuesta', 600], ['refacciones', 'Refacciones necesarias', 400],
            ['observaciones', 'Observaciones', 600]];
        const campo = ([k, t, max]) => `<div class="form-group"><label for="diag_${k}">${t}</label><textarea id="diag_${k}" rows="2" maxlength="${max}">${esc(d[k] || '')}</textarea></div>`;
        return `
            <div class="info-panel">El cliente reportó: <strong>${esc(o.problema)}</strong></div>
            ${puede ? `<form data-form="diagnostico" data-base="${esc(d.en || '')}">
                ${campo(campos[0])}${campo(campos[4])}
                <details class="orden-mas" ${d.causa || d.pruebas || d.componentes || d.refacciones || d.observaciones ? 'open' : ''}><summary>Más detalle (opcional)</summary>
                    ${[1, 2, 3, 5, 6].map(i => campo(campos[i])).join('')}</details>
                <button type="submit" class="btn btn-primary">Guardar diagnóstico</button>
            </form>` : o.diagnostico ? `<ul class="caja-lista">${campos.map(([k, t]) => renglon(t.replace(' *', ''), d[k])).join('')}</ul>` : '<p class="text-muted">Sin diagnóstico.</p>'}
            ${d.en ? `<p class="field-hint">Última modificación: ${fechaHora(d.en)}, por ${esc(d.por?.nombre || '')}. Las versiones anteriores están en Historial.</p>` : ''}
            ${o.tipo === 'garantia' && o.abierta !== false && this._puede('garantias') ? `
            <form data-form="garantia" class="config-section"><h4>🛡️ ¿Procede la garantía?</h4>
                <div class="form-group"><label for="garantiaMotivo">Motivo o resultado de la revisión</label>
                    <textarea id="garantiaMotivo" rows="2" maxlength="400" placeholder="Si no procede, explica por qué">${esc(o.garantiaMotivo || '')}</textarea></div>
                <div class="btn-row"><button type="submit" class="btn btn-success" value="si">✅ Procede, no se cobra</button>
                    <button type="submit" class="btn btn-warning" value="no">🚫 No procede, cotizar</button></div></form>` : ''}`;
    }

    // ── Cotización ──

    _htmlCotizacion(o) {
        const pendiente = cotizacionPendiente(o);
        const puede = o.abierta !== false && this._puede('ordenes_cotizar');
        const insignia = { pendiente: 'warning', autorizada: 'success', rechazada: 'danger', reemplazada: 'primary' };
        const previas = cotizacionesDe(o).reverse().map(c => `
            <div class="list-item"><div class="list-item-header">
                <div><strong>#${c.numero} ${esc(c.servicio)}</strong> <span class="badge badge-${insignia[c.estado]}">${esc(c.estado)}</span></div>
                <strong class="list-item-total">${dinero(c.total)}</strong></div>
                <div class="list-item-body">Mano de obra ${dinero(c.manoObra)}${c.refacciones.map(r => ` · ${esc(r.nombre)} ×${r.cantidad} ${dinero(r.precio * r.cantidad)}`).join('')}${c.descuento ? ` · Descuento ${dinero(-c.descuento)}` : ''}
                    ${c.tiempo ? `<br>Tiempo estimado: ${esc(c.tiempo)}` : ''}${c.observaciones ? `<br>${esc(c.observaciones)}` : ''}
                    <br><small class="text-muted">${fechaHora(c.creada)}, por ${esc(c.por?.nombre || '')}</small>
                    ${c.resolucion ? `<br><small class="text-muted">${c.estado === 'rechazada' ? 'Rechazada' : 'Autorizada'} el ${fechaHora(c.resolucion.fecha)} por ${dinero(c.resolucion.importe)}. ${esc(c.resolucion.medio)}${c.resolucion.observaciones ? `: ${esc(c.resolucion.observaciones)}` : ''}</small>` : ''}</div></div>`).join('');
        const cubierta = o.garantiaProcede === true;
        const porDecidir = o.tipo === 'garantia' && o.garantiaProcede == null;
        return `
            ${pendiente && puede ? `
            <form data-form="respuesta" data-cotizacion="${esc(pendiente.id)}" class="config-section"><h4>✋ ¿Qué respondió el cliente a ${dinero(pendiente.total)}?</h4>
                <div class="form-row">
                    <div class="form-group"><label for="respuestaMedio">Cómo respondió</label><select id="respuestaMedio">${opciones(['En el mostrador', 'Por WhatsApp', 'Por teléfono'].map(x => [x, x]), 'En el mostrador')}</select></div>
                    <div class="form-group"><label for="respuestaObs">Observaciones (opcional)</label><input type="text" id="respuestaObs" maxlength="400"></div>
                </div>
                <div class="btn-row"><button type="submit" class="btn btn-success" value="si">✅ Autorizó</button><button type="submit" class="btn btn-danger" value="no">🚫 Rechazó</button></div>
            </form>` : ''}
            ${previas}
            ${cubierta ? '<div class="info-panel is-success">🛡️ La garantía cubre esta reparación: no se cotiza ni se cobra.</div>' : ''}
            ${porDecidir ? '<div class="info-panel is-warning">Primero decide en Diagnóstico si procede la garantía.</div>' : ''}
            ${puede && !cubierta && !porDecidir && !ESTADOS_SIN_ARREGLO.includes(o.estado) ? this._htmlFormCotizacion(o, pendiente) : ''}
            ${!previas && !puede ? '<p class="text-muted">Sin cotizaciones.</p>' : ''}`;
    }

    _htmlFormCotizacion(o, pendiente) {
        const base = pendiente || cotizacionAutorizada(o);
        const servicio = this.taller.obtenerServicio(base?.servicioId || o.servicioId);
        const c = base || { servicioId: servicio?.id || '', servicio: servicio?.nombre || '', manoObra: servicio?.precio || '', refacciones: [], descuento: 0, tiempo: '', observaciones: '' };
        const titulo = pendiente ? 'Cambiar la cotización' : o.autorizado ? 'Cotización adicional' : 'Nueva cotización';
        const formulario = `<form data-form="cotizacion">
            ${o.autorizado ? '<p class="section-desc">Escribe el total de la reparación ya con lo nuevo. Lo autorizado sigue vigente hasta que el cliente responda.</p>' : ''}
            <div class="form-row">
                <div class="form-group"><label for="cotServicio">Servicio</label><select id="cotServicio">${opciones([['', 'Otro (escríbelo abajo)'], ...this.taller.servicios.map(s => [s.id, s.nombre])], c.servicioId || '')}</select></div>
                <div class="form-group"><label for="cotManoObra">Mano de obra</label><input type="number" id="cotManoObra" min="0" step="0.01" value="${esc(c.manoObra)}" placeholder="0.00"></div>
            </div>
            <div class="form-group"><label for="cotNombre">Cómo aparece para el cliente</label><input type="text" id="cotNombre" maxlength="80" value="${esc(c.servicio)}" placeholder="Cambio de pantalla"></div>
            <h4 class="block-title">🔩 Refacciones</h4>
            <div class="buscador-venta"><input type="text" id="cotBuscar" aria-label="Buscar refacción" autocomplete="off" maxlength="80" placeholder="Busca en el inventario, o escribe una que vas a pedir">
                <ul class="sugerencias hidden" data-sugerencias></ul></div>
            <div id="cotRefacciones">${c.refacciones.map(r => this._filaRefaccion(r)).join('')}</div>
            <div class="form-row mt-sm">
                <div class="form-group"><label for="cotDescuento">Descuento</label><input type="number" id="cotDescuento" min="0" step="0.01" value="${c.descuento || ''}" placeholder="0.00"></div>
                <div class="form-group"><label for="cotTiempo">Tiempo estimado</label><input type="text" id="cotTiempo" maxlength="60" value="${esc(c.tiempo)}" placeholder="2 horas, mañana…"></div>
            </div>
            <div class="form-group"><label for="cotObs">Observaciones</label><textarea id="cotObs" rows="2" maxlength="600">${esc(c.observaciones)}</textarea></div>
            <div class="info-panel is-primary">Total: <span class="info-panel-total" id="cotTotal">$0.00</span></div>
            <button type="submit" class="btn btn-primary">Guardar cotización</button></form>`;
        return base ? `<details class="orden-mas"><summary>${titulo}</summary>${formulario}</details>` : `<h4 class="block-title">${titulo}</h4>${formulario}`;
    }

    _filaRefaccion(r) {
        return `<div class="caja-form-fila orden-refaccion" data-producto="${esc(r.productoId || '')}" data-nombre="${esc(r.nombre)}">
            <span class="orden-refaccion-nombre">${esc(r.nombre)}${r.productoId ? '' : ' <small class="text-muted">(por pedir)</small>'}</span>
            <input type="number" min="1" step="1" value="${esc(r.cantidad)}" data-cot="cantidad" aria-label="Cantidad de ${esc(r.nombre)}">
            <input type="number" min="0" step="0.01" value="${esc(r.precio)}" data-cot="precio" aria-label="Precio de ${esc(r.nombre)}">
            <button type="button" class="btn btn-danger btn-sm" data-quitar-cotizada aria-label="Quitar ${esc(r.nombre)}">✕</button></div>`;
    }

    _leerCotizacion() {
        const v = id => document.getElementById(id)?.value ?? '';
        return {
            servicioId: v('cotServicio'), servicio: v('cotNombre'), manoObra: v('cotManoObra'), descuento: v('cotDescuento'),
            tiempo: v('cotTiempo'), observaciones: v('cotObs'),
            refacciones: [...document.querySelectorAll('#cotRefacciones .orden-refaccion')].map(f => ({
                productoId: f.dataset.producto, nombre: f.dataset.nombre,
                cantidad: f.querySelector('[data-cot="cantidad"]').value, precio: f.querySelector('[data-cot="precio"]').value
            }))
        };
    }

    _recalcularCotizacion() {
        const total = document.getElementById('cotTotal');
        if (total) total.textContent = dinero(totalCotizacion(this._leerCotizacion()));
    }

    // ── Reparación: refacciones, trabajo y pruebas ──

    _htmlTrabajo(o) {
        const puede = o.abierta !== false && this._puede('ordenes_reparar') && !ESTADOS_SIN_ARREGLO.includes(o.estado);
        const autorizado = trabajoAutorizado(o);
        const usadas = refaccionesDe(o);
        const costos = this._puede('ordenes_costos');
        const pruebas = [...new Set([...this.taller.pruebas, ...Object.keys(o.pruebas || {})])];
        const c = cotizacionAutorizada(o);
        const pendientes = (c?.refacciones || []).map(r => {
            const n = r.productoId ? usadas.filter(u => u.productoId === r.productoId).reduce((s, u) => s + u.cantidad, 0) : 0;
            return { ...r, falta: r.cantidad - n };
        }).filter(r => r.productoId && r.falta > 0);
        return `
            <h4 class="block-title">🔩 Refacciones y consumibles usados</h4>
            ${usadas.length ? `<ul class="caja-lista">${usadas.map(r => `<li><span>${esc(r.nombre)} ×${esc(r.cantidad)}${r.consumible ? ' <small class="text-muted">consumible</small>' : ''}</span>
                <span>${costos ? `${dinero(r.costo * r.cantidad)} ` : ''}${puede ? `<button type="button" class="btn btn-link btn-sm" data-quitar-usada="${esc(r.id)}">devolver</button>` : ''}</span></li>`).join('')}</ul>` : '<p class="text-muted">Todavía no se ha usado ninguna.</p>'}
            ${puede ? `
                ${pendientes.length ? `<div class="chips">${pendientes.map(r => `<button type="button" class="chip" data-usar-cotizada="${esc(r.productoId)}" data-cantidad="${r.falta}">➕ Usar ${esc(r.nombre)} ×${r.falta}</button>`).join('')}</div>` : ''}
                <form data-form="usar" class="catalogo-form glass-panel">
                    <div class="buscador-venta"><input type="text" id="usarBuscar" autocomplete="off" maxlength="80" placeholder="Busca por nombre, código o modelo" aria-label="Buscar refacción">
                        <ul class="sugerencias hidden" data-sugerencias></ul></div>
                    <div class="caja-form-fila">
                        <input type="number" id="usarCantidad" min="0.001" step="any" value="1" aria-label="Cantidad">
                        <label class="check-label"><input type="checkbox" id="usarConsumible" ${autorizado ? '' : 'checked disabled'}> Es consumible</label>
                        <button type="submit" class="btn btn-secondary">Descontar del inventario</button>
                    </div>
                    ${autorizado ? '' : '<small class="field-hint">Sin autorización del cliente solo se pueden usar consumibles (alcohol, pegamento…).</small>'}
                </form>
                <form data-form="trabajo">
                    <div class="form-group"><label for="trabajoTexto">Trabajo realizado</label>
                        <textarea id="trabajoTexto" rows="3" maxlength="800" ${autorizado ? '' : 'disabled'} placeholder="Se cambió la pantalla y se limpió el conector…">${esc(o.trabajoRealizado || '')}</textarea></div>
                    <h4 class="block-title">🧪 Pruebas finales</h4>
                    <div class="form-row">${pruebas.map((p, i) => `<div class="form-group"><label for="prueba_${i}">${esc(p)}</label>
                        <select id="prueba_${i}" data-prueba="${esc(p)}">${opciones([['', 'Sin probar'], ['ok', '✅ Funciona'], ['falla', '❌ Con falla'], ['na', 'No aplica']], o.pruebas?.[p] || '')}</select></div>`).join('')}</div>
                    <div class="btn-row"><button type="submit" class="btn btn-primary">Guardar trabajo y pruebas</button>
                        <button type="button" class="btn btn-secondary" data-todo-bien>Todo funciona</button></div>
                </form>` : `<ul class="caja-lista">${renglon('Trabajo realizado', o.trabajoRealizado)}
                    ${Object.entries(o.pruebas || {}).map(([p, r]) => renglon(p, { ok: '✅ Funciona', falla: '❌ Con falla', na: 'No aplica' }[r])).join('')}</ul>`}`;
    }

    // ── Cobro y entrega ──

    _htmlEntrega(o) {
        const total = totalOrden(o), pagado = cobradoOrden(o), saldo = saldoOrden(o);
        const abierta = o.abierta !== false, puede = this._puede('ordenes_entregar');
        const motivo = this.ordenes.motivoNoEntregable(o);
        const pagos = Object.values(o.pagos || {}).sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
        const servicio = this.taller.obtenerServicio(cotizacionAutorizada(o)?.servicioId || o.servicioId);
        const conGarantia = !ESTADOS_SIN_ARREGLO.includes(o.estado) && o.garantiaProcede !== true;
        const conFalla = Object.entries(o.pruebas || {}).filter(([, r]) => r === 'falla').map(([p]) => p);
        const r = rentabilidadOrden(o);
        return `
            <table class="caja-tabla"><tbody>
                <tr><td>Total</td><td class="num">${dinero(total)}</td></tr>
                ${pagos.map(p => `<tr><td>${p.tipo === 'anticipo' ? 'Anticipo' : 'Pago'} · ticket ${esc(p.ticket)} · ${esc(p.metodo)}<br><small class="text-muted">${fechaHora(p.fecha)}${p.devuelto > 0 ? ` · se devolvieron ${dinero(p.devuelto)}` : ''}</small></td><td class="num">${dinero(-(p.importe - (p.devuelto || 0)))}</td></tr>`).join('')}
                <tr class="total"><td>${saldo < 0 ? 'A favor del cliente' : 'Por cobrar'}</td><td class="num">${dinero(Math.abs(saldo))}</td></tr></tbody></table>
            ${this._puede('ordenes_costos') ? `<details class="orden-mas"><summary>💹 Costos y utilidad</summary><table class="caja-tabla"><tbody>
                <tr><td>Precio al cliente</td><td class="num">${dinero(r.total)}</td></tr>
                <tr><td>Costo de refacciones y consumibles</td><td class="num">${dinero(-r.costoRefacciones)}</td></tr>
                <tr><td>Costo de mano de obra</td><td class="num">${dinero(-r.costoManoObra)}</td></tr>
                <tr class="total"><td>Utilidad de la reparación</td><td class="num">${dinero(r.utilidad)}</td></tr></tbody></table></details>` : ''}
            ${o.entrega ? `<ul class="caja-lista">${renglon('Entregado', fechaHora(o.entrega.fecha))}${renglon('Entregó', o.entrega.entrego?.nombre)}${renglon('Recibió', o.entrega.recibe)}
                ${renglon('Observaciones', o.entrega.observaciones)}${o.garantia ? renglon('Garantía', `${o.garantia.dias} días, hasta el ${dia(o.garantia.vence)}`) : ''}</ul>
                <button type="button" class="btn btn-primary" data-imprimir="servicio">🧾 Comprobante de servicio</button>` : ''}
            ${abierta && puede && o.autorizado && saldo > 0 && !ESTADOS_SIN_ARREGLO.includes(o.estado) ? `
            <form data-form="anticipo" class="config-section"><h4>💵 Cobrar un anticipo</h4><div class="caja-form-fila">
                <input type="number" id="anticipoImporte" min="0.01" max="${saldo}" step="0.01" placeholder="Importe" aria-label="Importe del anticipo">
                <button type="submit" class="btn btn-secondary">Ir a cobrar</button></div></form>` : ''}
            ${abierta && puede && !motivo ? `
            <form data-form="entrega" class="config-section"><h4>🤝 Entregar el equipo</h4>
                ${conFalla.length ? `<div class="alert alert-warning">⚠️ Quedaron con falla: ${esc(conFalla.join(', '))}. Avísale al cliente.</div>` : ''}
                <div class="form-group"><label for="entregaRecibe">¿Quién lo recibe? *</label><input type="text" id="entregaRecibe" maxlength="60" value="${esc(o.cliente?.nombre)}"></div>
                ${conGarantia ? `<div class="form-row"><div class="form-group"><label for="entregaDias">Garantía (días)</label><input type="number" id="entregaDias" min="0" max="1095" step="1" value="${servicio?.garantiaDias ?? 0}"></div>
                    <div class="form-group"><label for="entregaCondiciones">Condiciones</label><textarea id="entregaCondiciones" rows="2" maxlength="400">${esc(servicio?.condiciones || '')}</textarea></div></div>` : ''}
                <div class="form-group"><label for="entregaObs">Observaciones (opcional)</label><input type="text" id="entregaObs" maxlength="400"></div>
                <button type="submit" class="btn btn-primary">${saldo > 0 ? `💰 Cobrar ${dinero(saldo)} y entregar` : '🤝 Registrar entrega'}</button>
            </form>` : ''}
            ${abierta && motivo ? `<div class="info-panel is-warning">${esc(motivo)}</div>` : ''}`;
    }

    // ── Fotos e historial ──

    _htmlFotos(o) {
        const lugar = MAXIMO_FOTOS - (Number(o.fotos) || 0);
        return `<div id="ordenFotos" class="orden-fotos"><p class="text-muted">${o.fotos ? 'Cargando fotos…' : 'Esta orden no tiene fotos.'}</p></div>
            ${o.abierta !== false && this._puede('ordenes_recibir') ? (lugar > 0
                ? `<div class="form-group"><label for="ordenFotosNuevas">Agregar fotos (quedan ${lugar})</label><input type="file" id="ordenFotosNuevas" accept="image/*" multiple></div>`
                : `<p class="field-hint">Ya tiene el máximo de ${MAXIMO_FOTOS} fotos.</p>`) : ''}`;
    }

    async _cargarFotos(o) {
        if (!o.fotos) return;
        const pintar = lista => {
            const zona = document.getElementById('ordenFotos');
            if (zona) zona.innerHTML = lista.filter(f => esFotoValida(f.datos)).map(f =>
                `<figure><img src="${f.datos}" alt="Foto del equipo"><figcaption>${fechaHora(f.en)}<br>${esc(f.por || '')}</figcaption></figure>`).join('');
        };
        if (this._fotos?.folio === o.folio && this._fotos.cuantas === o.fotos) { pintar(this._fotos.lista); return; }
        try {
            const lista = await this.ordenes.fotosDe(o.folio);
            if (this._folio !== o.folio) return;
            this._fotos = { folio: o.folio, cuantas: o.fotos, lista };
            pintar(lista);
        } catch (error) {
            const zona = document.getElementById('ordenFotos');
            if (zona) zona.innerHTML = `<p class="text-danger">${esc(this.ordenes.errorDeLectura(error, 'No se pudieron abrir las fotos.'))}</p>`;
        }
    }

    _htmlHistorial(o) {
        const lista = [...(o.historial || [])].sort((a, b) => String(b.en).localeCompare(String(a.en)));
        return lista.map(h => `<div class="list-item"><div class="list-item-header"><strong>${esc(h.accion)}</strong><small class="text-muted">${fechaHora(h.en)} · ${esc(h.por?.nombre || '')}</small></div>
            ${h.detalle ? `<div class="list-item-body">${esc(h.detalle)}</div>` : ''}
            ${h.antes || h.despues ? `<div class="list-item-body"><span class="text-muted">Antes:</span> ${esc(h.antes || '')}<br><span class="text-muted">Después:</span> ${esc(h.despues || '')}</div>` : ''}</div>`).join('');
    }

    // ═════════════════════════════════════════════════════════════
    // ACCIONES DE LA FICHA
    // ═════════════════════════════════════════════════════════════

    async _irAPestana(id) {
        if (this._sucio && !await this.ui.confirmar('Escribiste algo que no se ha guardado. ¿Cambiar de pestaña?', { textoAceptar: 'Cambiar sin guardar' })) return;
        this._pestana = id;
        this._pintarFicha();
    }

    /** Guarda, avisa y redibuja. `despues` es la pestaña a la que conviene pasar. */
    async _guardar(tarea, despues = null) {
        return this._una(async () => {
            const r = await tarea();
            if (!this._avisar(r)) return r;
            this._sucio = false;
            if (despues) this._pestana = despues;
            // Una orden antigua no se escucha: se vuelve a leer
            if (!this.ordenes.obtenerPorFolio(this._folio)) {
                try { this._ordenAbierta = await this.ordenes.cargarOrden(this._folio) || this._ordenAbierta; } catch (_) { /* se queda la copia */ }
            }
            this._pintarFicha();
            this.app.actualizarDashboard();
            return r;
        });
    }

    async _clickFicha(e) {
        const o = this._orden();
        const pestana = e.target.closest('[data-pestana]');
        if (pestana) { await this._irAPestana(pestana.dataset.pestana); return; }
        if (e.target.closest('[data-paso]')) {
            const paso = this.siguientePaso(o);
            if (paso?.estado) await this._guardar(() => this.ordenes.cambiarEstado(o.folio, paso.estado));
            else if (paso) await this._irAPestana(paso.pestana);
            return;
        }
        const abrir = e.target.closest('[data-abrir]');
        if (abrir) { this.abrir(abrir.dataset.abrir); return; }
        if (e.target.closest('[data-editar-recepcion]')) { this._editarRecepcion(o); return; }
        const imprimir = e.target.closest('[data-imprimir]');
        if (imprimir) { this.imprimir(o, imprimir.dataset.imprimir); return; }
        if (e.target.closest('[data-whatsapp]')) { this._abrirWhatsApp(o, document.getElementById('ordenMensajeTexto').value); return; }
        const sugerida = e.target.closest('[data-sugerida]');
        if (sugerida) { this._elegirSugerida(sugerida); return; }
        if (e.target.closest('[data-quitar-cotizada]')) {
            e.target.closest('.orden-refaccion').remove();
            this._sucio = true;
            this._recalcularCotizacion();
            return;
        }
        const usar = e.target.closest('[data-usar-cotizada]');
        if (usar) { await this._usar({ productoId: usar.dataset.usarCotizada, cantidad: usar.dataset.cantidad }); return; }
        const quitar = e.target.closest('[data-quitar-usada]');
        if (quitar) {
            const r = o.refacciones?.[quitar.dataset.quitarUsada];
            if (r && await this.ui.confirmar(`¿Devolver ${r.nombre} ×${r.cantidad} al inventario? Si se dañó, después dala de baja en Productos.`, { titulo: 'Devolver refacción', textoAceptar: 'Devolver' })) {
                await this._guardar(() => this.ordenes.quitarRefaccion(o.folio, quitar.dataset.quitarUsada));
            }
            return;
        }
        if (e.target.closest('[data-todo-bien]')) {
            document.querySelectorAll('#ordenPestana [data-prueba]').forEach(s => { if (!s.value) s.value = 'ok'; });
            this._sucio = true;
        }
    }

    _inputFicha(e) {
        const id = e.target.id;
        if (!e.target.closest('[data-libre]') && !['ordenMensaje', 'ordenEstado', 'ordenTecnico', 'usarBuscar', 'cotBuscar'].includes(id)) this._sucio = true;
        if (id === 'usarBuscar' || id === 'cotBuscar') { delete e.target.dataset.producto; this._sugerirRefacciones(e.target); }
        if (e.target.closest('[data-form="cotizacion"]')) this._recalcularCotizacion();
    }

    _changeFicha(e) {
        const o = this._orden();
        if (e.target.id === 'ordenMensaje') {
            document.getElementById('ordenMensajeTexto').value = MENSAJES[e.target.value].texto(o, this.taller.negocio);
        }
        if (e.target.id === 'ordenEstado') {
            document.getElementById('grupoCargoRevision').classList.toggle('hidden', !ESTADOS_SIN_ARREGLO.includes(e.target.value));
        }
        if (e.target.id === 'cotServicio') {
            const s = this.taller.obtenerServicio(e.target.value);
            if (s) {
                document.getElementById('cotNombre').value = s.nombre;
                if (s.precio > 0) document.getElementById('cotManoObra').value = s.precio;
                this._recalcularCotizacion();
            }
        }
        if (e.target.id === 'ordenFotosNuevas') this._agregarFotos(o, e.target);
    }

    async _agregarFotos(o, campo) {
        const fotos = await this._leerFotos(campo, MAXIMO_FOTOS - (Number(o.fotos) || 0));
        this._sucio = false;
        if (fotos.length) await this._guardar(() => this.ordenes.agregarFotos(o.folio, fotos));
    }

    _sugerirRefacciones(campo) {
        const lista = campo.parentElement.querySelector('[data-sugerencias]');
        const texto = campo.value.trim();
        const hallados = texto.length < 2 ? [] : this.app.productosManager.buscarSugerencias(texto, 8);
        const libre = campo.id === 'cotBuscar' && texto.length >= 2
            ? `<li class="sugerencia-item" data-sugerida="" data-nombre="${esc(texto)}"><span class="sugerencia-nombre">➕ «${esc(texto)}»</span><span class="sugerencia-meta">no está en inventario, por pedir</span></li>` : '';
        lista.innerHTML = hallados.map(p => `<li class="sugerencia-item" data-sugerida="${esc(p.id)}"><span class="sugerencia-nombre">${esc(p.nombre)}</span>
            <span class="sugerencia-meta">${dinero(p.precioVenta)} · hay ${esc(Math.max(0, Number(p.stock) || 0))}</span></li>`).join('') + libre;
        lista.classList.toggle('hidden', !lista.innerHTML);
    }

    _elegirSugerida(el) {
        const campo = el.closest('.buscador-venta').querySelector('input');
        el.parentElement.classList.add('hidden');
        const p = this.app.productosManager.obtenerPorId(el.dataset.sugerida);
        if (campo.id === 'usarBuscar') { campo.value = p.nombre; campo.dataset.producto = p.id; document.getElementById('usarCantidad').focus(); return; }
        const r = p ? { productoId: p.id, nombre: p.nombre, cantidad: 1, precio: p.precioVenta } : { productoId: '', nombre: el.dataset.nombre, cantidad: 1, precio: '' };
        document.getElementById('cotRefacciones').insertAdjacentHTML('beforeend', this._filaRefaccion(r));
        campo.value = '';
        this._sucio = true;
        this._recalcularCotizacion();
    }

    async _usar(datos) {
        const folio = this._folio;
        let r = await this._una(() => this.ordenes.usarRefaccion(folio, datos));
        if (!r) return;
        if (!r.success && r.sinExistencias && window.configuracionManager?.permitirVentaSinExistencias?.() !== false) {
            if (!await this.ui.confirmar(`${r.message}. ¿Usarla de todos modos? Quedará por conciliar en el inventario.`, { titulo: 'Sin existencias', textoAceptar: 'Usar' })) return;
            r = await this._una(() => this.ordenes.usarRefaccion(folio, { ...datos, sinExistencias: true }));
            if (!r) return;
        }
        await this._guardar(async () => r);
    }

    /** `decision`: valor del botón que se pulsó («si» o «no») */
    async _submitFicha(form, decision) {
        const o = this._orden(), folio = o.folio;
        const v = id => document.getElementById(id)?.value ?? '';
        const m = this.ordenes;
        switch (form.dataset.form) {
            case 'estado': {
                const nuevo = v('ordenEstado');
                if (ESTADOS_SIN_ARREGLO.includes(nuevo) && !await this.ui.confirmar(`¿Pasar la orden a «${nombreEstado(nuevo)}»? El equipo queda pendiente de devolver.`, { textoAceptar: 'Sí, cambiar' })) return;
                await this._guardar(() => m.cambiarEstado(folio, nuevo, { nota: v('ordenEstadoNota'), cargoRevision: v('ordenCargoRevision') }));
                return;
            }
            case 'tecnico': await this._guardar(() => m.asignarTecnico(folio, this.app.usuariosManager.obtenerPorId(v('ordenTecnico')))); return;
            case 'diagnostico': {
                const datos = Object.fromEntries(['falla', 'causa', 'pruebas', 'componentes', 'solucion', 'refacciones', 'observaciones'].map(k => [k, v(`diag_${k}`)]));
                await this._guardar(() => m.guardarDiagnostico(folio, datos, form.dataset.base || null));
                return;
            }
            case 'garantia': await this._guardar(() => m.resolverGarantia(folio, { procede: decision === 'si', motivo: v('garantiaMotivo') })); return;
            case 'cotizacion': await this._guardar(() => m.cotizar(folio, this._leerCotizacion())); return;
            case 'respuesta':
                await this._guardar(() => m.resolverCotizacion(folio, form.dataset.cotizacion, { autoriza: decision === 'si', medio: v('respuestaMedio'), observaciones: v('respuestaObs') }));
                return;
            case 'usar': {
                const productoId = document.getElementById('usarBuscar').dataset.producto;
                if (!productoId) { this.ui.advertencia('Elige la refacción de la lista'); return; }
                await this._usar({ productoId, cantidad: v('usarCantidad'), consumible: document.getElementById('usarConsumible').checked });
                return;
            }
            case 'trabajo': {
                const pruebas = Object.fromEntries([...form.querySelectorAll('[data-prueba]')].map(s => [s.dataset.prueba, s.value]));
                await this._guardar(() => m.guardarTrabajo(folio, { trabajoRealizado: v('trabajoTexto'), pruebas }));
                return;
            }
            case 'anticipo': {
                const r = m.validarAnticipo(o, v('anticipoImporte'));
                if (!r.success) { this.ui.advertencia(r.message); return; }
                this._llevarACobro(o, { tipo: 'anticipo', importe: r.importe });
                return;
            }
            case 'entrega': await this._entregar(o); return;
            default:
        }
    }

    // ── Cobro en «Realizar Venta» ──

    _llevarACobro(o, { tipo, importe, entrega }) {
        if (!this._puede('ventas')) { this.ui.advertencia('Tu perfil no puede cobrar. Pide a un compañero con permiso de ventas que lo haga.'); return; }
        const r = this.app.ventasManager.agregarCobroOrden(this.ordenes.renglonDeCobro(o, { tipo, importe }),
            { folio: o.folio, tipo, clienteNombre: o.cliente.nombre, ...(entrega && { entrega }) });
        if (!r.success) { this.ui.advertencia(r.message); return; }
        this._sucio = false;
        this._folio = null;
        this.app.cerrarModal('modalOrden');
        this.app.actualizarVistaVentaActual();
        this.app._navegarA('ventas');
        this.ui.info(tipo === 'anticipo' ? 'Cobra el anticipo como cualquier venta.' : 'Al cobrar, la orden queda entregada.', { titulo: `Orden ${o.folio}` });
    }

    async _entregar(o) {
        const v = id => document.getElementById(id)?.value ?? '';
        const datos = { recibe: v('entregaRecibe'), observaciones: v('entregaObs'), garantiaDias: v('entregaDias'), condiciones: v('entregaCondiciones') };
        const revision = this.ordenes.validarEntrega(o, datos);
        if (!revision.success) { this.ui.advertencia(revision.message); return; }
        if (saldoOrden(o) > 0) { this._llevarACobro(o, { tipo: 'entrega', entrega: revision.entrega }); return; }
        const r = await this._guardar(async () => {
            if (this.ordenes.entregaSinTicket(o)) return this.ordenes.entregarSinCobro(o.folio, datos);
            const cobro = { folio: o.folio, tipo: 'entrega', clienteNombre: o.cliente.nombre, entrega: revision.entrega };
            const x = await this.app.ventasManager.cerrarOrdenSinCobro(this.ordenes.renglonDeCobro(o, { tipo: 'entrega' }), cobro);
            return x.success ? { ...x, message: 'Entrega registrada' } : x;
        });
        if (r?.success) await this._ofrecerComprobante(o.folio);
    }

    /** Lo llama app.js cuando se cobra un ticket con una orden */
    async trasCobrar(venta) {
        if (!venta.orden) return;
        if (venta.orden.tipo === 'entrega') await this._ofrecerComprobante(venta.orden.folio);
        else this.ui.exito(`Anticipo anotado en la orden ${venta.orden.folio}`);
    }

    async _ofrecerComprobante(folio) {
        const r = await this.ui.dialogo({
            tipo: 'exito', titulo: `Orden ${folio} cerrada`, mensaje: 'La entrega quedó registrada. ¿Le das su comprobante al cliente?',
            botones: [{ id: 'no', texto: 'Ahora no', variante: 'secondary' }, { id: 'si', texto: '🖨️ Imprimir comprobante', variante: 'primary', predeterminado: true }]
        });
        if (r?.id !== 'si') return;
        try { this.imprimir(await this.ordenes.cargarOrden(folio), 'servicio'); }
        catch (error) { this.ui.error(this.ordenes.errorDeLectura(error, 'No se pudo abrir la orden.')); }
    }

    imprimir(o, tipo) {
        if (tipo === 'recepcion') { imprimirHoja(htmlRecepcion(o, this.taller), `Orden ${o.folio}`); return; }
        imprimirHoja(htmlServicio(o, this.taller), `Comprobante ${o.folio}`);
        this.app.auditoriaManager.registrar('ORDEN_COMPROBANTE', { folio: o.folio });
    }

    _abrirWhatsApp(o, texto) {
        window.open(enlaceWhatsApp(o.cliente?.telefono, texto), '_blank', 'noopener');
    }

    // ═════════════════════════════════════════════════════════════
    // SIN CONEXIÓN
    // ═════════════════════════════════════════════════════════════

    async avisarOrdenRechazada(pendiente) {
        const r = await this.ui.dialogo({
            tipo: 'advertencia', titulo: `La orden ${pendiente.folio} no se guardó`,
            mensaje: `Se registró sin conexión y el servidor no la aceptó: ${pendiente.datos.cliente?.nombre || ''}, ${nombreDispositivo(pendiente.datos.dispositivo)}. Sus datos siguen en este equipo. Las fotos hay que tomarlas otra vez.`,
            botones: [{ id: 'luego', texto: 'Más tarde', variante: 'secondary' }, { id: 'si', texto: 'Registrarla de nuevo', variante: 'primary', predeterminado: true }]
        });
        if (r?.id !== 'si') return;
        const nueva = await this.ordenes.reintentarRechazada(pendiente.folio);
        if (nueva.success) this.ui.exito(`Quedó registrada con el folio ${nueva.folio}. Avísale al cliente si ya tenía el anterior.`, { duracion: 12000 });
        else this.ui.error(nueva.message);
    }

    avisarCambioRechazado(folio) {
        this.ui.error(`Un cambio que hiciste sin conexión en la orden ${folio} no se aceptó. Ábrela y revisa cómo quedó.`, { titulo: 'Cambio no guardado', persistente: true });
    }

    /** Órdenes rechazadas que quedaron de una sesión anterior */
    avisarPendientes() {
        const [ultima] = this.ordenes.ordenesRechazadas().slice(-1);
        if (ultima) this.avisarOrdenRechazada(ultima);
    }
}
