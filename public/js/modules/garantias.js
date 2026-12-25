// garantias.js - Garantías de las reparaciones entregadas.
//
// Una garantía nace al entregar un equipo (ordenes.js) y lleva el mismo folio
// que su orden. Guarda qué se reparó, cuándo vence y sus condiciones. Atenderla
// es recibir el equipo otra vez: se abre una orden de tipo «garantía» ligada a la
// original, y aquí queda anotado cada regreso con su resultado.

import { StorageManager, STORAGE_KEYS } from './storage.js';
import { Reloj } from './reloj.js';
import { sumarDiasISO, sinAcentos } from './util.js';

/** Días que una garantía vencida sigue a la vista; las anteriores se buscan por cliente o por orden */
const DIAS_VENCIDAS = 30;

export const SITUACIONES = Object.freeze({
    vigente:    { nombre: 'Vigente',           tono: 'success' },
    por_vencer: { nombre: 'Próxima a vencer',  tono: 'warning' },
    vencida:    { nombre: 'Vencida',           tono: 'danger' }
});

const dias = (desde, hasta) => Math.round((new Date(`${hasta}T12:00:00`) - new Date(`${desde}T12:00:00`)) / 86400000);

export class GarantiasManager {
    constructor() {
        this.garantias = [];
        this._detener = null;
        this._taller = null;
    }

    setTallerManager(mgr) { this._taller = mgr; }

    iniciarEscucha(callback) {
        const escucha = StorageManager.escuchar(STORAGE_KEYS.GARANTIAS, (lista) => {
            this.garantias = lista;
            callback?.();
        }, {
            donde: [['vence', '>=', sumarDiasISO(Reloj.dia(), -DIAS_VENCIDAS)]],
            orden: ['vence', 'asc'], incremental: 'garantias:recientes'
        });
        this._detener = escucha.detener;
        return escucha.primera;
    }

    detenerEscucha() {
        this._detener?.();
        this._detener = null;
        this.garantias = [];
    }

    obtenerPorId(id) { return this.garantias.find(g => g.id === id) || null; }

    /** Días que le quedan; negativo si ya venció */
    diasRestantes(g) { return dias(Reloj.dia(), g.vence); }

    /** 'vigente' | 'por_vencer' | 'vencida' */
    situacion(g) {
        const restan = this.diasRestantes(g);
        if (restan < 0) return 'vencida';
        return restan <= (this._taller?.diasAvisoGarantia ?? 15) ? 'por_vencer' : 'vigente';
    }

    /** Veces que el cliente regresó con esta garantía */
    atenciones(g) {
        return Object.entries(g.atenciones || {}).map(([folio, a]) => ({ folio, ...a }))
            .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
    }

    /** Orden de garantía aún abierta para esta garantía, o null */
    atencionAbierta(g) { return this.atenciones(g).find(a => !a.cerrada) || null; }

    vigentesDe(clienteId) {
        return this.garantias.filter(g => g.clienteId === clienteId && this.situacion(g) !== 'vencida');
    }

    /** @param {{texto?: string, situacion?: 'vigente'|'por_vencer'|'vencida'|'atendida'|''}} f */
    filtrar({ texto = '', situacion = '' } = {}, lista = this.garantias) {
        const palabras = sinAcentos(texto).split(/\s+/).filter(Boolean);
        return lista.filter(g => {
            if (situacion === 'atendida' ? !this.atenciones(g).length
                // Una garantía próxima a vencer también está vigente
                : situacion === 'vigente' ? this.situacion(g) === 'vencida'
                    : situacion && this.situacion(g) !== situacion) return false;
            if (!palabras.length) return true;
            const d = g.dispositivo || {};
            const contenido = sinAcentos([g.folio, g.cliente?.nombre, g.cliente?.telefono, g.servicio, d.marca, d.modelo, d.serie].join(' '));
            return palabras.every(p => contenido.includes(p));
        });
    }

    contar() {
        const c = { vigente: 0, por_vencer: 0, vencida: 0, atendida: 0 };
        for (const g of this.garantias) {
            const s = this.situacion(g);
            c[s]++;
            if (s === 'por_vencer') c.vigente++;
            if (this.atenciones(g).length) c.atendida++;
        }
        return c;
    }

    /** Todas las de un cliente, también las vencidas hace tiempo */
    async deCliente(clienteId) {
        const lista = await StorageManager.queryWhere(STORAGE_KEYS.GARANTIAS, 'clienteId', clienteId);
        return lista.sort((a, b) => String(b.vence).localeCompare(String(a.vence)));
    }

    /** La garantía de una orden, aunque haya vencido hace tiempo */
    async cargar(id) {
        const local = this.obtenerPorId(id);
        if (local) return local;
        const snap = await StorageManager.getDocRef(STORAGE_KEYS.GARANTIAS, id).get();
        return snap.exists ? { ...snap.data(), id: snap.id } : null;
    }
}
