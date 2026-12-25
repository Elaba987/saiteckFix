# SaiTeck Fix V a.1.0: documento de entrega

Base: SaiTeck POS V 1.7 (commit 582ce8a). El repositorio y la producción de SaiTeck POS no se modificaron.

## 1. Clasificación de lo que ya existía

| Reutilizable (igual que en SaiTeck POS) | Adaptable (se extendió) | Nueva |
|---|---|---|
| Inicio de sesión, sesión y cuentas | Productos: categoría, marca, modelos compatibles, código interno, ubicación y proveedor | Recepción de equipos |
| Perfiles, NIP, roles y protección de rutas | Clientes: además del fiado, ficha con equipos e historial | Órdenes con folio y 13 estados |
| Caja, cortes, gastos y retiros | Ventas: cobran anticipos y entregas de órdenes | Diagnóstico y cotización con autorización |
| Fiado y abonos | Dashboard: tarjeta "Equipos en el taller" | Refacciones ligadas a la orden |
| Proveedores, pedidos y reposición | Reportes: utilidad por reparación | Fotos privadas del equipo |
| Auditoría, modo oscuro y temas | Permisos: 8 nuevos para el taller | Comprobantes y pruebas finales |
| Sincronización incremental y trabajo sin conexión | Configuración: 3 secciones nuevas | Garantías y su seguimiento |
| Panel SaiTeck, planes y licencias | Reglas de Firestore | Mensajes preparados de WhatsApp |

Se retiró: Mercado Pago (terminales, conexión de cuenta y webhooks) y la página
pública de ventas. El cobro con tarjeta o transferencia se registra a mano.

## 2. Funcionalidades

- **Recepción**: cliente, equipo, serie o IMEI, accesorios, daños, problema, fecha estimada, técnico y hasta 6 fotos. Solo cliente, marca y problema son necesarios.
- **Orden**: 13 estados, filtros por estado, técnico y fecha, búsqueda por folio, cliente, teléfono o equipo, historial que no se puede borrar.
- **Diagnóstico y cotización**: mano de obra, refacciones, descuento y tiempo. No se puede trabajar sin autorización, salvo en los servicios que el taller exceptúe. Una cotización adicional exige nueva respuesta.
- **Refacciones**: se descuentan al usarlas y vuelven al inventario si se quitan. Avisa si no hay existencias.
- **Costos y utilidad** por orden y por periodo, visibles solo con permiso.
- **Entrega**: pruebas finales, anticipo, saldo, comprobante imprimible y garantía.
- **Garantías**: vigentes, próximas a vencer, vencidas y atendidas. El regreso abre una orden ligada, sin cobro si procede.
- **WhatsApp**: abre la conversación con el texto listo. La persona decide si lo envía.
- **Clientes**: contacto, equipos, reparaciones, garantías, saldo e historial.
- **Todo lo de SaiTeck POS**: ventas, caja, inventario, proveedores, pedidos, reportes, usuarios, auditoría y configuración.

## 3. Componentes

**Nuevos** (`public/js/modules/`): `ordenes`, `ordenesUI`, `estadosOrden`, `garantias`, `garantiasUI`, `clientesTallerUI`, `taller`, `tallerUI`, `rentabilidad`, `comprobantes`, `mensajes`, `fotos`, `privacidad`; además `js/config-proyecto.js` y la carpeta `demo/`.

**Extendidos**: `app`, `ui`, `ventas`, `clientes`, `productos`, `cajaUI`, `dashboard`, `reportes`, `usuarios`, `planes`, `auditoria`, `adminPanel`, `limites`, `errores`, `tema` (solo la paleta).

**Retirados**: `mercadopago`, `mpConexion`, `terminales`.

Las pantallas nuevas usan las mismas clases de tarjetas, tablas, botones, pestañas y ventanas. `glass.css` solo recibió clases para la orden y el estilo de áreas de texto y campos dentro de las ventanas nuevas.

## 4. Arquitectura

Se conserva: JavaScript sin compilación, Firebase Auth, Firestore con caché local, Cloud Functions y PWA. Cambios:

- Los datos del proyecto están en un solo archivo, `config-proyecto.js`. En `localhost` siempre se usan emuladores, así que probar nunca toca una base real.
- Cada cambio de una orden es una transacción que guarda a la vez la orden, su historial, la auditoría y el inventario.
- Los cobros de órdenes pasan por Realizar Venta. Por eso caja, cortes y reportes cuadran sin lógica duplicada.
- Las fotos son documentos privados de Firestore, reducidas en el equipo a 1000 px. No usan otro servicio ni tienen dirección pública.
- Ninguna API, pasarela ni servicio externo nuevo.

## 5. Base de datos

Todo vive en `users/{uid}/…`, aislado por cuenta.

| Colección | Contenido |
|---|---|
| `ordenes/{folio}` | Copia de cliente y equipo, estado, diagnóstico, cotizaciones, refacciones, pagos, entrega e historial |
| `garantias/{folio}` | Vigencia, condiciones y regresos |
| `dispositivos/{id}` | Equipos de cada cliente |
| `fotosOrden/{id}` | Fotos comprimidas |
| `configuracion/taller` | Datos del negocio, servicios, pruebas y avisos |
| `productos`, `clientes`, `ventas` | Los de SaiTeck POS con campos opcionales nuevos |

**Folio**: es el id del documento, así que no puede repetirse. Con conexión es consecutivo (`F-0001`); sin conexión lleva la serie del equipo (`F-K7F-0001`) y lo conserva.

**Migraciones**: una instalación nueva no necesita ninguna. Los campos agregados a productos y clientes son opcionales: los registros con el formato de SaiTeck POS se siguen leyendo y editando (hay una prueba de ello). No se incluye una herramienta para copiar datos de una cuenta de SaiTeck POS a otra de Fix.

## 6. Configuraciones

| Dónde | Qué |
|---|---|
| `public/js/config-proyecto.js` | Proyecto de Firebase y región |
| `.firebaserc` | Id del proyecto para publicar |
| `functions/.env` | `SAITECK_ADMIN_UIDS`, opcional |
| App → Configuración | Datos del taller, servicios y garantías, pruebas, usuarios, tema, caja y fiado |

El ZIP no incluye credenciales ni datos de ningún proyecto real.

## 7. Seguridad y privacidad

- La app no pide contraseñas, NIP ni patrones del equipo, y rechaza textos que parezcan contenerlos.
- Las reglas de Firestore impiden: ver datos de otra cuenta, trabajar una orden sin autorización, alterar una orden cerrada, borrar historial y cambiar garantías.
- Los cambios importantes quedan en la auditoría con usuario y fecha.

## 8. Pruebas realizadas

| Prueba | Resultado |
|---|---|
| Reglas y módulos con emulador (`npm test`) | 85 de 85 |
| Cloud Functions (`npm run test:functions`) | 20 de 20 |
| Navegador en computadora: flujo completo de recepción a garantía, inventario, reportes, usuarios, administración, comprobantes y modo oscuro | Correcto, sin errores en consola |
| Navegador en tamaño de celular (iPhone 13): secciones, orden y recepción | Correcto, sin desbordes |
| Perfil técnico: menú, costos ocultos, sin cotizar ni cobrar, sección prohibida por dirección directa | Correcto |
| Sin internet: recibir, recargar la app, reconectar y ver la orden en otro equipo | Correcto |
| ZIP extraído en una carpeta vacía, siguiendo el README: instalación, arranque, flujo completo y pruebas | Correcto |
| Cuenta nueva sin datos: NIP inicial, plan Básico y primera orden | Correcto |
| Paridad con SaiTeck POS | Ver `PARIDAD.md` |

Las pruebas usaron emuladores y datos ficticios, en Chromium. **No se probó**: publicada en un proyecto real de Firebase, en teléfonos físicos, en Safari o Firefox, con impresora física, ni la cámara para leer códigos.

## 9. Limitaciones conocidas

1. **Permisos por perfil**: las reglas del servidor aíslan cuentas y protegen el flujo, pero varios permisos (ver costos, cotizar, asignar técnico) se aplican en la app. Alguien con la contraseña de la cuenta y conocimientos técnicos podría saltarlos. La autorización del NIP se comparte entre los equipos de la misma cuenta, igual que en SaiTeck POS.
2. **Garantías**: 90 días es solo el valor inicial (30 en software y limpieza). Confirma días y condiciones con la ley aplicable antes de usarlos con clientes.
3. **Garantías vencidas** hace más de 30 días se consultan en la ficha del cliente, no en la lista.
4. **Reportes de reparaciones** y órdenes cerradas hace más de 60 días necesitan conexión.
5. **WhatsApp** solo abre el enlace; no confirma si el mensaje se envió.
6. **Fotos**: máximo 6 por orden y cuentan para el almacenamiento de Firestore. No se borran solas.
7. **Tarjeta y transferencia** se registran a mano; no hay cobro automático.
8. **Solicitudes** del Panel SaiTeck: la función que las recibe sigue, pero no hay página pública que las envíe.
9. **Aviso de privacidad y términos**: son los heredados de SaiTeck. Deben revisarse para incluir equipos, IMEI y fotos.
10. En `localhost` no se guarda la app para abrir sin internet; ya publicada, sí.

**Errores pendientes conocidos**: ninguno encontrado en las pruebas anteriores.
