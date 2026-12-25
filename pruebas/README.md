# Pruebas de integración de SaiTeck Fix

Prueban `firestore.rules` y los módulos reales del navegador (`public/js/modules`)
contra el **emulador de Firestore**, sin tocar la base de producción.

| Archivo | Qué prueba |
| --- | --- |
| `reglas.test.mjs` | Aislamiento entre cuentas, historial de solo agregar, permisos por NIP (claims), cortes de caja, contadores, devoluciones, ventas con importes negativos y clientes |
| `modulos.test.mjs` | Venta, reintento sin duplicar, existencias, devoluciones, corte de caja, fiado y abonos, códigos internos, venta sin conexión rechazada (A-02), productos a granel antiguos (A-09) |
| `taller.test.mjs` | Flujo del taller: recepción, cotización, autorización, refacciones, cobro, entrega, garantía, permisos, sin conexión, dos equipos a la vez, privacidad y reglas |
| `v15.test.mjs` | Correcciones de la V 1.5: hallazgos B-01 a B-06 y A-11 a A-15, límites de captura, granel agrupado y clave repetida |
| `panel.test.mjs` | Panel SaiTeck (V 1.7): clientes, pagos, plan, claves de licencia, solicitudes de la página de ventas y reglas de esas colecciones |
| `sincronizacion.test.mjs` | Sincronización incremental (costos): primera lectura completa, después caché + solo cambios, escrituras locales al instante, borrados de otro dispositivo por su marca en `eliminados`, reglas de las marcas y vuelta a lectura completa si el caché perdió datos |
| `entorno.mjs` | Prepara Node para cargar los módulos del navegador y los conecta al emulador |

## Cómo correrlas

Requisitos: Node 22 y Java 21. Desde la carpeta principal, con `npm start` cerrado:

```bash
npm install
npm test                 # levanta el emulador, corre todo y lo apaga
npm run test:functions   # pruebas de las Cloud Functions
```
