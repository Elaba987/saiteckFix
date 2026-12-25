# Auditoría de paridad: SaiTeck POS V 1.7 y SaiTeck Fix V a.1.0

**Cómo se hizo.** Las dos apps se abrieron con la misma cuenta, el mismo navegador y los
mismos datos de prueba. En 7 secciones, la ventana de usuario, el inicio de sesión y el
celular se midieron tipografía, tamaños, bordes, espacios, ancho y colores de los mismos
elementos: 2,414 medidas. 152 difieren en color (la paleta) y 4 en forma, todas explicadas abajo.
En las capturas, SaiTeck POS está a la izquierda y Fix a la derecha.

| Punto | Resultado | Diferencias y motivo |
|---|---|---|
| Sidebar | Igual | 3 opciones nuevas (Reparaciones, Clientes, Garantías), pedidas en la especificación. "Productos" se llama "Inventario" porque también guarda refacciones. Con más opciones, el menú se desplaza en pantallas bajas; ya lo hacía en SaiTeck POS |
| Tarjetas y componentes | Igual | Solo color |
| Dashboard | Igual, extendido | Se agrega "Equipos en el taller" debajo del panel original |
| Formularios | Igual | Productos tiene campos de refacción. Se ocultó "producto a granel", que no aplica a un taller |
| Tablas | Igual | Bajo el nombre del producto se ven categoría, modelo y ubicación |
| Ventanas | Igual | Las nuevas usan la misma ventana y las mismas pestañas |
| Configuración | Igual, extendida | 3 secciones nuevas: Datos del taller, Servicios y garantías, Pruebas. Se retiró Mercado Pago, por la directriz |
| Cuentas | Igual | Ninguna |
| Usuarios y permisos | Igual, extendido | 8 permisos nuevos del taller; se conservan todos los anteriores |
| Autenticación | Igual | Cambian logo y lema. El recuadro con datos de demostración solo aparece en `localhost` |
| Celular | Igual | Ninguna, aparte de las opciones nuevas del menú |
| Consistencia general | Igual | Los colores se cambian con las variables del tema; el modo oscuro y la personalización siguen funcionando |

**Las 4 diferencias de forma**

1. a 3. En Inventario, el primer selector visible es el nuevo filtro de categorías, y el primer
   subtítulo es "Registrar Refacción o Producto", más largo. Cambian el ancho de ambos y la forma de acomodo del selector.
4. En Configuración hay campos de texto que antes no existían (Datos del taller).

**Otros cambios visibles**

- En Realizar Venta, "Cobrar con Tarjeta" (terminal de Mercado Pago) pasó a "Tarjeta o transferencia", que registra el pago a mano.
- No se incluye la página pública de ventas de SaiTeck POS.

## Capturas

### Inicio de sesión

![login](paridad/login.jpg)

### Dashboard

![dashboard](paridad/dashboard.jpg)

### Inventario

![productos](paridad/productos.jpg)

### Ventas

![ventas](paridad/ventas.jpg)

### Proveedores

![proveedores](paridad/proveedores.jpg)

### Reportes

![reportes](paridad/reportes.jpg)

### Administración

![administracion](paridad/administracion.jpg)

### Configuración

![configuracion](paridad/configuracion.jpg)

### Ventana de usuario

![modal](paridad/modal.jpg)

### Celular: dashboard

![movil-dashboard](paridad/movil-dashboard.jpg)

### Celular: ventas

![movil-ventas](paridad/movil-ventas.jpg)

### Celular: menú

![movil-menu](paridad/movil-menu.jpg)

