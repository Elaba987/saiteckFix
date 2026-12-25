// privacidad.js - Evita guardar contraseñas, NIP o patrones de los clientes.
//
// SaiTeck Fix nunca pide ni guarda la clave de desbloqueo del equipo ni las
// contraseñas de las cuentas del cliente. Estas frases se escriben por costumbre
// en «Observaciones», así que se rechazan antes de guardar. «Pin de carga» o
// «patrón de fallas» sí se permiten: hablan de la reparación.

import { errorNegocio, sinAcentos } from './util.js';

// La palabra clave seguida de algo que parece el dato («contraseña: gato12», «pin 1234»)
const CON_DATO = [
    /\b(contrasena|password|passwd|clave|codigo) (de |del |para )?(desbloqueo|pantalla|icloud|apple( id)?|google|gmail|correo|facebook|whatsapp|equipo|celular|telefono)\b/,
    /\b(contrasena|contra|password|passwd|pass|pwd)\b\s*(es|:|=|-)\s*\S+/,
    /\bcontrasena\s+\S*\d\S*/,
    /\b(pin|nip|clave|codigo)\b\s*(es|:|=|-|de desbloqueo)?\s*\d{4,8}\b/,
    /\bpatron\b\s*(es|:|=|-|de desbloqueo)?\s*(\d[\s,-]*){4,9}\b/,
    /\bpatron\b\s*(en forma de|con forma de|en|es|:)\s*("|')?([a-z]\b|ele|zeta|ene|ese)/,
    /\bpatron de desbloqueo\b/,
    /\b(desbloque\w*|se abre) con\b\s*\S*\d{4}/
];

export function pareceCredencial(texto) {
    const limpio = sinAcentos(texto);
    return limpio !== '' && CON_DATO.some(patron => patron.test(limpio));
}

/** Lanza un error de negocio si algún texto parece traer una clave personal */
export function exigirSinCredenciales(...textos) {
    if (textos.flat().some(pareceCredencial)) {
        throw errorNegocio('No guardes contraseñas, NIP ni patrones del cliente. Pídele que desbloquee el equipo cuando haga falta probarlo.');
    }
}
