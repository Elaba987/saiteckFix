// config-proyecto.js - Datos de TU proyecto de Firebase.
//
// Es el único archivo que hay que editar para publicar SaiTeck Fix:
//   1. Consola de Firebase → Configuración del proyecto → Tus apps → Web.
//   2. Copia aquí los valores de `firebaseConfig`.
//
// Estos datos no son secretos (todos los navegadores los reciben): la seguridad
// la dan firestore.rules y el NIP. Nunca pongas aquí contraseñas ni llaves de
// cuentas de servicio.
//
// En tu propia computadora (localhost) la app NO usa estos datos: trabaja con
// los emuladores y una base de demostración (ver README.md).

window.CONFIG_PROYECTO = {
  firebase: {
    apiKey: 'AIzaSyBhRU6VLeovnG0UAYXRPzLhBwwGM7ZEu9g',
    authDomain: 'saiteck-fix.firebaseapp.com',
    projectId: 'saiteck-fix',
    storageBucket: 'saiteck-fix.firebasestorage.app',
    messagingSenderId: '945093112892',
    appId: '1:945093112892:web:bab9b62deab91ea8e2bf39'
  },
  // Región donde se publican las Cloud Functions (functions/index.js)
  region: 'us-central1'
};
