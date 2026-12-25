// fotos.js - Fotos del equipo: se reducen en el dispositivo antes de guardarlas.
//
// Cada foto es un documento privado de la cuenta (users/{uid}/fotosOrden), no un
// archivo con dirección pública: solo se abre con la sesión del taller. Al
// volver a dibujarla se pierden los datos de ubicación que traen las cámaras.

import { errorNegocio } from './util.js';

const LADO_MAXIMO = 1000;
/** firestore.rules acepta hasta 300,000 caracteres */
const PESO_MAXIMO = 280000;

async function abrir(archivo) {
    try {
        return await createImageBitmap(archivo, { imageOrientation: 'from-image' });
    } catch (_) {
        throw errorNegocio(`No se pudo abrir "${archivo.name || 'la foto'}". Usa una foto JPG o PNG.`);
    }
}

/** @returns {Promise<string>} la foto como data:image/jpeg */
export async function prepararFoto(archivo) {
    if (!archivo?.type?.startsWith('image/')) throw errorNegocio('Elige un archivo de imagen');
    const imagen = await abrir(archivo);
    try {
        let lado = LADO_MAXIMO, calidad = 0.75;
        for (let intento = 0; intento < 6; intento++) {
            const escala = Math.min(1, lado / Math.max(imagen.width, imagen.height));
            const lienzo = document.createElement('canvas');
            lienzo.width  = Math.max(1, Math.round(imagen.width * escala));
            lienzo.height = Math.max(1, Math.round(imagen.height * escala));
            lienzo.getContext('2d').drawImage(imagen, 0, 0, lienzo.width, lienzo.height);
            const datos = lienzo.toDataURL('image/jpeg', calidad);
            if (datos.length <= PESO_MAXIMO) return datos;
            lado *= 0.8;
            calidad = Math.max(0.5, calidad - 0.07);
        }
        throw errorNegocio('La foto es demasiado pesada. Toma otra con menos resolución.');
    } finally {
        imagen.close?.();
    }
}

/** Solo se dibujan imágenes creadas por la app */
export const esFotoValida = datos => /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(datos || '');
