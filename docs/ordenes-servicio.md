# Tablero de órdenes y agente de servicio

El listado conserva sus rutas y datos. La interfaz agrega un selector Lista / Tablero,
filtros compartidos y un tablero móvil por estatus. El agente de servicio confirma
el avance del mecánico. Las fotos de recepción, proceso y salida son opcionales.

## Preparación

Desde `seep-api`, ejecutar con la misma configuración de conexión que la API:

```powershell
node scripts/migrate-service-orders.js --check
node scripts/migrate-service-orders.js --apply
```

La migración agrega `orden_estatus_historial`, `orden_foto`, `orden_comentario`,
`inv_producto.notas` y un rol de servicio por sucursal. Respeta los IDs reservados
1–9 y conserva las cuentas, asignaciones existentes,
órdenes ni importes. Es repetible. Ejecutarla antes de iniciar la versión nueva de
la API. El administrador global asigna el rol desde Usuarios; no se asigna a nadie
automáticamente. El rol de servicio es exclusivo y exige una sola sucursal.

La descripción `Operación y fotografías de órdenes (agente de servicio).` identifica
este tipo de rol: no editar esa descripción desde herramientas externas. El nombre
visible puede ajustarse sin afectar el alcance. Los administradores de sucursal
conservan sus permisos anteriores; la asignación del nuevo rol corresponde al global.

## Permisos y comportamiento

- Agente: recepción, datos operativos, asignaciones mediante la orden, cambios de
  estatus, fotos e historial de su sucursal. Puede consultar clientes y vehículos
  compartidos y registrar nuevos desde la recepción.
- No recibe importes, facturación ni porcentajes de comisión en las respuestas.
  No accede a inventario, reportes, dashboard, usuarios ni elimina registros.
- Administrador: conserva sus capacidades y puede filtrar por sucursal.
- Secuencia visual: Agendado, Recibido, En proceso, Terminado, Entregado, Sin venta,
  Garantia. Los IDs se obtienen del catálogo. No se imponen nuevas reglas de negocio
  para Garantia/Sin venta ni se crean órdenes de garantía automáticamente.
- Cambiar estatus desde el tablero/detalle compara el estatus esperado bajo bloqueo
  de la fila. Si otra persona lo cambió devuelve HTTP 409; el cliente recarga la orden.
  El formulario también envía el estatus que leyó. No es un bloqueo completo de
  edición de todos los campos ni detecta un ciclo A→B→A.
- Los cambios de estatus posteriores a la instalación quedan registrados con autor
  y fecha, también cuando se realizan desde el formulario existente.

## Fotografías

`ORDER_PHOTO_DIR` define la carpeta persistente. Su valor por defecto es
`uploads/orders`. Los respaldos incluyen las fotos de órdenes en `uploads/orders`
dentro del archivo de copia, junto con la base de datos.
Al restaurar, coloca esos archivos en la ruta configurada por `ORDER_PHOTO_DIR`.
La API comprueba la sesión y el acceso a la orden al servir una imagen. Mantén
la carpeta fuera del directorio público.

La interfaz prepara imágenes JPEG de hasta 1800 píxeles en el lado mayor. El servidor
acepta JPEG, PNG y WebP de hasta 8 MB con validación de firma y tipo. Cada carga tiene
un UUID que permite reintentar sin duplicar la foto. Las observaciones admiten 300
caracteres. HEIC requiere convertir a formato compatible. La cámara necesita HTTPS
o localhost para las funciones del navegador utilizadas.

La carga pendiente se conserva solo mientras la vista está abierta; se muestra aviso
y reintento ante fallos. No hay modo offline persistente, PWA ni notificaciones push.
Eliminar una orden elimina sus metadatos de fotos mediante la relación de base de
datos; la depuración física de archivos huérfanos debe incluirse en la política de
retención y respaldos del servidor, nunca reutilizar la limpieza de inventario para
estas fotos.

## Verificación

```powershell
npm test
$env:SEEP_MYSQL_TESTS = '1'
node --test test/mysql-service-orders.test.js
```

La integración crea una base temporal `seep_test_service_*` con estructuras y datos
ficticios y la elimina al finalizar; no modifica registros de negocio. Verifica
aislamiento por sucursal, ausencia de importes, prohibición de eliminación,
material suelto, carreras de estatus y cargas idempotentes.

Desde `seep-app`:

```powershell
npm run build
node scripts/service-orders-ui.cjs
```

La prueba de navegador usa respuestas simuladas, cubre escritorio y móvil y guarda
capturas en la carpeta temporal del sistema `seep-service-preview`.

## Piloto presencial en una sucursal

Registrar la sucursal, el teléfono y navegador utilizados, la persona que recibe
y el administrador que coteja el resultado. Usar folios de prueba en el entorno
piloto. El agente opera el teléfono y el administrador consulta la lista.

| Caso | Acción del agente | Comprobación del administrador |
|---|---|---|
| Vehículo con cita | Localizar la placa en Agendado y pasar a Recibido. | El folio original pasa a Recibido y aparece una sola vez. |
| Llegada sin cita | Pulsar Recibir, elegir cliente y vehículo y guardar. | El nuevo folio tiene la sucursal, la placa y el servicio correctos. |
| Material suelto | Recibir una pieza y guardar sin vehículo ni fotos. | El folio identifica la pieza y permite continuar el trabajo. |
| Fin de reparación y entrega | Pasar a Terminado al confirmar con el mecánico. Pasar a Entregado al devolver la unidad. | Solo abiertas conserva Terminado y oculta Entregado. El historial identifica al agente. |
| Cámara y conectividad | Tomar una foto de prueba con la cámara física. Interrumpir una carga y reintentar con la orden abierta. | La evidencia abre desde el folio correcto y aparece una sola vez. |

Anotar por caso el folio, el resultado observado y cualquier paso donde el agente
necesitó ayuda. El responsable de la sucursal registra la aceptación después de
cotejar el tablero y la lista. Una asignación de sucursal incorrecta, una foto
asociada a otro folio o una entrega registrada antes de la devolución requiere
corrección y repetición del caso antes de ampliar el piloto.
