# SaiTeck Fix

Punto de venta y órdenes de servicio para talleres de reparación de celulares.
Nace del código de SaiTeck POS (V 1.7), pero es una app independiente: tiene su
propio proyecto de Firebase, su propia base de datos y su propia configuración.

- [docs/ENTREGA.md](docs/ENTREGA.md): qué incluye, arquitectura, base de datos, pruebas y limitaciones.
- [docs/PARIDAD.md](docs/PARIDAD.md): comparación con SaiTeck POS, con capturas.
- [DICCIONARIO-ERRORES.md](DICCIONARIO-ERRORES.md): códigos de error para soporte.

## 1. Probarla en tu computadora

Necesitas:

- **Node.js 22** o más nuevo: https://nodejs.org
- **Java 21**: https://adoptium.net (lo usa la base de datos de prueba)
- Internet la primera vez, para descargar las dependencias y el emulador (unos cientos de MB).

En una terminal, dentro de esta carpeta:

```bash
npm install
npm start
```

Abre **http://localhost:5000** y entra con:

| Dato | Valor |
|---|---|
| Correo | `taller@demo.mx` |
| Contraseña | `demo1234` |
| NIP de Rosa (dueña) | `1234` |
| NIP de Memo (técnico) | `2222` |

Todo es ficticio y se queda en tu computadora: no hace falta cuenta de Firebase
y no se conecta a ningún proyecto real. Para cerrar presiona Ctrl + C; los datos
se conservan. Para empezar de cero: `npm start -- --cero`.

### Recorrido sugerido (5 minutos)

1. **Reparaciones → Recibir equipo.** Escribe cliente, marca y problema. Sale el folio.
2. Abre la orden y sigue el botón azul: diagnóstico, cotización y respuesta del cliente.
3. En la pestaña **Reparación** agrega la refacción; se descuenta del inventario.
4. En **Entrega** registra las pruebas y cobra. El cobro pasa por Realizar Venta.
5. Revisa **Garantías** y, en **Reportes**, el tipo de datos "Reparaciones".

## 2. Publicarla con tu propio Firebase

SaiTeck Fix necesita **su propio proyecto de Firebase**. No uses el de SaiTeck POS ni el de
otra app de la familia: las reglas y funciones de una reemplazarían a las de la otra.

Necesitas Node.js 22 o más nuevo y una cuenta de Google. Desde esta carpeta, en PowerShell:

```powershell
npm.cmd run configurar
```

(En Mac o Linux: `npm run configurar`). El asistente instala lo que falte, inicia tu sesión,
crea el proyecto, llena `public/js/config-proyecto.js` y `.firebaserc`, crea la base de datos,
publica reglas, funciones y página, y al final comprueba cada parte. Pregunta antes de crear
el proyecto y se niega a usar uno que ya sea de SaiTeck POS o de otra app de la familia.

Hay cosas que se hacen en la página de Firebase. El asistente abre el enlace, espera y comprueba:

1. **Plan Blaze** (pago por uso). Lo exigen las Cloud Functions; pon una alerta de presupuesto.
2. **Acceso con correo y contraseña**: encender un interruptor.
3. **Tu cuenta de administración** (opcional), para usar el Panel SaiTeck.

Si se interrumpe o algo falla, ejecuta el mismo comando: sigue desde donde se quedó y no
duplica ni borra nada. No usa gcloud. Con una cuenta de Google de empresa u organización,
puede hacer falta dar un permiso a mano; si pasa, el asistente dice cuál y dónde.

| Para | Comando |
| --- | --- |
| Revisar cómo está todo, sin cambiar nada | `npm.cmd run configurar -- --revisar` |
| Publicar cambios después | `npm.cmd run deploy` |

### Dar de alta un taller

1. En Authentication → Agregar usuario, crea su correo y contraseña. (Si llenaste
   `SAITECK_ADMIN_UIDS`, también se hace desde el Panel SaiTeck dentro de la app.)
2. Al entrar por primera vez se crea el Administrador Principal y se muestra su
   NIP **una sola vez**. Anótalo.
3. En Configuración → Datos del taller escribe nombre, teléfono, dirección y horario.
   Lo demás ya trae valores para empezar.

Una cuenta nueva tiene el plan Básico, que incluye reparaciones, clientes,
garantías, inventario, ventas y caja. Para el plan Pro cambia el plan en el Panel
SaiTeck, o pon `accesoTotal: true` en el documento `users/{uid}` de Firestore.

## 3. Pruebas

```bash
npm test                  # reglas y módulos con el emulador de Firestore (85)
npm run test:functions    # Cloud Functions (20)
```

Cierra `npm start` antes de correr `npm test`: usan el mismo puerto.

## 4. Problemas comunes

| Mensaje | Qué hacer |
|---|---|
| "Falta Java" | Instala Java 21 y abre una terminal nueva. |
| "El puerto … está ocupado" | Cierra otra copia de la app. En Mac, el puerto 5000 lo usa AirPlay: desactiva "Receptor AirPlay". |
| "Falta configurar el proyecto de Firebase" | Falta el paso 2 de la sección anterior. |

## Estructura

```
public/       la app (HTML, CSS y JavaScript, sin compilación)
functions/    Cloud Functions: NIP, licencias y paquetes de productos
firestore.rules, firestore.indexes.json, firebase.json   base de datos y hosting
demo/         arranque local y datos de ejemplo
pruebas/      pruebas automáticas
docs/         documentación de entrega y paridad
```
