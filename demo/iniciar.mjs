// iniciar.mjs - Abre SaiTeck Fix en esta computadora con una base de prueba.
//
//   npm start            abre la app en http://localhost:5000
//   npm start -- --cero  borra la base de prueba y vuelve a crear los datos de ejemplo
//
// Usa los emuladores de Firebase (inicio de sesión y base de datos) y ejecuta aquí
// mismo las funciones de functions/. No se conecta a ningún proyecto real.

import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = path.join(RAIZ, 'demo', 'base');
const PROYECTO = 'demo-saiteckfix';
const REGION = 'us-central1';
const PUERTOS = { app: 5000, funciones: 5001, datos: 8080, sesion: 9099 };

const salir = mensaje => { console.error(`\n${mensaje}\n`); process.exit(1); };
const ocupado = puerto => new Promise(resolver => {
    const s = net.connect({ port: puerto, host: '127.0.0.1' });
    s.once('connect', () => { s.destroy(); resolver(true); });
    s.once('error', () => resolver(false));
});

if (spawnSync('java', ['-version']).status !== 0) {
    salir('Falta Java, que necesita el emulador de Firestore. Instala Java 21 (https://adoptium.net) y vuelve a intentarlo.');
}
if (!fs.existsSync(path.join(RAIZ, 'node_modules')) || !fs.existsSync(path.join(RAIZ, 'functions', 'node_modules'))) {
    salir('Primero instala las dependencias con: npm install');
}
for (const [uso, puerto] of Object.entries(PUERTOS)) {
    if (await ocupado(puerto)) salir(`El puerto ${puerto} (${uso}) está ocupado. Cierra el programa que lo usa y vuelve a intentarlo.`);
}
if (process.argv.includes('--cero')) fs.rmSync(BASE, { recursive: true, force: true });

console.log('Iniciando la base de prueba…');
const cli = path.join(RAIZ, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js');
const emuladores = spawn(process.execPath, [cli, 'emulators:start', '--only', 'auth,firestore', '--project', PROYECTO,
    ...(fs.existsSync(path.join(BASE, 'firebase-export-metadata.json')) ? ['--import', BASE] : []), '--export-on-exit', BASE],
{ cwd: RAIZ, stdio: ['ignore', 'pipe', 'pipe'] });
let registro = '';
for (const flujo of [emuladores.stdout, emuladores.stderr]) flujo.on('data', d => { registro = (registro + d).slice(-4000); });
emuladores.on('exit', codigo => {
    if (codigo) console.error(registro);
    process.exit(codigo ?? 0);
});
// Al cerrar se espera a que los emuladores guarden la base
for (const señal of ['SIGINT', 'SIGTERM']) process.on(señal, () => { console.log('\nGuardando la base de prueba…'); emuladores.kill('SIGINT'); });

const limite = Date.now() + 120000;
while (!registro.includes('All emulators ready')) {
    if (Date.now() > limite) { console.error(registro); emuladores.kill('SIGINT'); salir('Los emuladores no arrancaron.'); }
    await new Promise(r => setTimeout(r, 300));
}

Object.assign(process.env, {
    GCLOUD_PROJECT: PROYECTO, GOOGLE_CLOUD_PROJECT: PROYECTO, FIREBASE_CONFIG: JSON.stringify({ projectId: PROYECTO }),
    FIRESTORE_EMULATOR_HOST: `127.0.0.1:${PUERTOS.datos}`, FIREBASE_AUTH_EMULATOR_HOST: `127.0.0.1:${PUERTOS.sesion}`
});
const pedir = createRequire(path.join(RAIZ, 'functions', 'index.js'));
const funciones = pedir('./index.js');
const admin = pedir('firebase-admin');
const { sembrar } = await import('./datos-ejemplo.mjs');
if (await sembrar(admin, pedir('./nip.js'))) console.log('Se crearon los datos de ejemplo.');

const { default: express } = await import('express');
const servidorFunciones = express();
servidorFunciones.use(express.json({ limit: '10mb' }));
servidorFunciones.all(`/${PROYECTO}/${REGION}/:nombre`, (req, res) => {
    const funcion = Object.hasOwn(funciones, req.params.nombre) && funciones[req.params.nombre];
    if (!funcion) { res.status(404).json({ error: 'Función desconocida' }); return; }
    funcion(req, res);
});
servidorFunciones.listen(PUERTOS.funciones, '127.0.0.1');

const app = express();
app.use(express.static(path.join(RAIZ, 'public'), { setHeaders: res => res.set('Cache-Control', 'no-cache') }));
app.listen(PUERTOS.app, '127.0.0.1', () => {
    console.log(`
  SaiTeck Fix está listo:  http://localhost:${PUERTOS.app}

  Correo:      taller@demo.mx
  Contraseña:  demo1234
  NIP:         1234 (Rosa, dueña)   2222 (Memo, técnico)

  Para cerrar presiona Ctrl + C. Los datos se guardan para la próxima vez.
`);
});
