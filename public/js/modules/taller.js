// taller.js - Ajustes del taller: datos del negocio, servicios, pruebas y garantías.
//
// Viven en un solo documento, users/{uid}/configuracion/taller, que solo cambia
// un administrador con su NIP vigente (firestore.rules). Mientras no exista, la
// app trabaja con los valores de abajo: el taller puede empezar sin configurar nada.

import { StorageManager } from './storage.js';
import { LIMITES } from './limites.js';
import { errorNegocio, leerNumero, redondearMoneda, resultadoError, perfilActual } from './util.js';

const DOCUMENTO = 'taller';
/** Garantía con la que nace un servicio nuevo; cada servicio se puede cambiar */
export const DIAS_GARANTIA = 90;
const MAXIMO_SERVICIOS = 80;
const MAXIMO_PRUEBAS = 20;

const CONDICIONES = 'Cubre la refacción instalada y la mano de obra. No cubre golpes, humedad ni equipos abiertos por terceros.';
const servicio = (id, nombre, garantiaDias = DIAS_GARANTIA) =>
    ({ id, nombre, precio: 0, costo: 0, garantiaDias, condiciones: CONDICIONES, sinAutorizacion: false });

export const TALLER_INICIAL = Object.freeze({
    negocio: { nombre: '', telefono: '', direccion: '', horario: '' },
    servicios: [
        servicio('pantalla', 'Cambio de pantalla'),
        servicio('bateria', 'Cambio de batería'),
        servicio('carga', 'Reparación de centro de carga'),
        servicio('camara', 'Cambio de cámara'),
        servicio('bocina', 'Bocina o micrófono'),
        servicio('software', 'Software y configuración', 30),
        servicio('limpieza', 'Limpieza y mantenimiento', 30),
        servicio('otro', 'Otra reparación')
    ],
    pruebas: ['Pantalla', 'Táctil', 'Cámaras', 'Bocinas', 'Micrófono', 'Carga', 'Botones', 'Conectividad'],
    diasAvisoGarantia: 15,
    notaRecepcion: 'Al dejar tu equipo aceptas su revisión. No nos entregues contraseñas: si hace falta, tú lo desbloqueas.'
});

const limpiar = (texto, maximo) => String(texto ?? '').trim().replace(/[ \t]+/g, ' ').slice(0, maximo);

export class TallerManager {
    constructor() {
        this.datos = structuredClone(TALLER_INICIAL);
        this._detener = null;
        this._auditoria = null;
    }

    setAuditoriaManager(mgr) { this._auditoria = mgr; }

    iniciarEscucha(callback) {
        this._detener = StorageManager.escucharDocumento('configuracion', DOCUMENTO, (doc) => {
            this.datos = { ...structuredClone(TALLER_INICIAL), ...(doc || {}) };
            callback?.();
        });
    }

    detenerEscucha() {
        this._detener?.();
        this._detener = null;
        this.datos = structuredClone(TALLER_INICIAL);
    }

    get negocio()   { return this.datos.negocio || {}; }
    get servicios() { return this.datos.servicios || []; }
    get pruebas()   { return this.datos.pruebas || []; }
    get diasAvisoGarantia() { return Number(this.datos.diasAvisoGarantia) || TALLER_INICIAL.diasAvisoGarantia; }
    obtenerServicio(id) { return this.servicios.find(s => s.id === id) || null; }
    /** ¿El taller permite empezar este servicio sin esperar la autorización? */
    exigeAutorizacion(servicioId) { return this.obtenerServicio(servicioId)?.sinAutorizacion !== true; }

    /** Guarda una parte de los ajustes. Requiere administrador con NIP vigente y conexión. */
    async _guardar(cambios, detalle) {
        if (!StorageManager.hayRed()) throw errorNegocio('Para cambiar los ajustes del taller necesitas conexión a internet');
        const auth = await window.appInstance?.usuariosManager?.asegurarAdministrador?.('cambiar los ajustes del taller');
        if (auth && !auth.ok) throw errorNegocio(auth.message);
        const lote = StorageManager.lote();
        const servicios = cambios.servicios || this.servicios;
        lote.set(StorageManager.getDocRef('configuracion', DOCUMENTO), {
            ...cambios,
            servicios,
            // Lista aparte: firestore.rules la consulta para permitir la excepción
            sinAutorizacion: servicios.filter(s => s.sinAutorizacion).map(s => s.id),
            updatedAt: StorageManager.marcaServidor()
        }, { merge: true });
        this._auditoria?.registrarEn(lote, 'CONFIG_TALLER', detalle, perfilActual());
        await lote.commit();
        this.datos = { ...this.datos, ...cambios };
        return { success: true, message: 'Ajustes guardados' };
    }

    async guardarNegocio({ nombre, telefono, direccion, horario, notaRecepcion }) {
        try {
            return await this._guardar({
                negocio: {
                    nombre: limpiar(nombre, 60), telefono: limpiar(telefono, LIMITES.telefono),
                    direccion: limpiar(direccion, 160), horario: limpiar(horario, 100)
                },
                notaRecepcion: limpiar(notaRecepcion, 500)
            }, { seccion: 'Datos del taller', nombre: limpiar(nombre, 60) });
        } catch (error) { return resultadoError(error, 'No se pudieron guardar los datos del taller', 'TAL-001'); }
    }

    _validarServicio(s) {
        const nombre = limpiar(s.nombre, 60);
        if (!nombre) throw errorNegocio('Escribe el nombre del servicio');
        const precio = leerNumero(s.precio === '' ? 0 : s.precio), costo = leerNumero(s.costo === '' ? 0 : s.costo);
        const garantiaDias = leerNumero(s.garantiaDias === '' ? 0 : s.garantiaDias);
        if (!(precio >= 0 && precio <= LIMITES.precio)) throw errorNegocio('El precio de la mano de obra no es válido');
        if (!(costo >= 0 && costo <= LIMITES.precio)) throw errorNegocio('El costo de la mano de obra no es válido');
        if (!(Number.isInteger(garantiaDias) && garantiaDias >= 0 && garantiaDias <= 1095)) {
            throw errorNegocio('La garantía debe ser de 0 a 1095 días');
        }
        return {
            id: s.id || `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
            nombre, precio: redondearMoneda(precio), costo: redondearMoneda(costo), garantiaDias,
            condiciones: limpiar(s.condiciones, 400), sinAutorizacion: s.sinAutorizacion === true
        };
    }

    async guardarServicio(datos) {
        try {
            const nuevo = this._validarServicio(datos);
            const existe = this.servicios.some(s => s.id === nuevo.id);
            if (this.servicios.some(s => s.id !== nuevo.id && s.nombre.toLowerCase() === nuevo.nombre.toLowerCase())) {
                throw errorNegocio(`Ya existe un servicio llamado "${nuevo.nombre}"`);
            }
            if (!existe && this.servicios.length >= MAXIMO_SERVICIOS) throw errorNegocio(`Puedes tener hasta ${MAXIMO_SERVICIOS} servicios`);
            const servicios = existe ? this.servicios.map(s => (s.id === nuevo.id ? nuevo : s)) : [...this.servicios, nuevo];
            return await this._guardar({ servicios }, {
                seccion: 'Servicios', servicio: nuevo.nombre, precio: `$${nuevo.precio.toFixed(2)}`,
                garantia: `${nuevo.garantiaDias} días`, sinAutorizacion: nuevo.sinAutorizacion ? 'Sí' : 'No'
            });
        } catch (error) { return resultadoError(error, 'No se pudo guardar el servicio', 'TAL-002'); }
    }

    async eliminarServicio(id) {
        try {
            const s = this.obtenerServicio(id);
            if (!s) throw errorNegocio('El servicio ya no existe');
            if (this.servicios.length === 1) throw errorNegocio('Deja al menos un servicio en la lista');
            return await this._guardar({ servicios: this.servicios.filter(x => x.id !== id) }, { seccion: 'Servicios', eliminado: s.nombre });
        } catch (error) { return resultadoError(error, 'No se pudo eliminar el servicio', 'TAL-002'); }
    }

    async guardarPruebasYGarantia({ pruebas, diasAvisoGarantia }) {
        try {
            const lista = [...new Set(String(pruebas || '').split('\n').map(p => limpiar(p, 40)).filter(Boolean))];
            if (lista.length > MAXIMO_PRUEBAS) throw errorNegocio(`Puedes tener hasta ${MAXIMO_PRUEBAS} pruebas`);
            const dias = leerNumero(diasAvisoGarantia);
            if (!(Number.isInteger(dias) && dias >= 1 && dias <= 90)) throw errorNegocio('El aviso de garantía debe ser de 1 a 90 días');
            return await this._guardar({ pruebas: lista, diasAvisoGarantia: dias },
                { seccion: 'Pruebas finales y garantías', pruebas: lista.join(', '), aviso: `${dias} días` });
        } catch (error) { return resultadoError(error, 'No se pudieron guardar los ajustes', 'TAL-003'); }
    }
}
