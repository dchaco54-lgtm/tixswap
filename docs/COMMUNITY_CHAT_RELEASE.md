# Entribe Rooms v1

## Instalación

1. En un proyecto de prueba con las tablas de la aplicación, confirmar que existe la publicación supabase_realtime. Ejecutar una sola vez `supabase/migrations/20270102_event_chat.sql` en una transacción. Crea tres tablas de comunidad y una tabla privada de actividad. El trigger de eventos sincroniza cambios de fecha y conserva el bloqueo manual.
2. Verificar que la publicación incluye event_chat_messages y que los clientes con el rol authenticated reciben cambios de su sala. La aplicación usa las variables públicas de Supabase existentes.
3. Compilar con `npm run build` y publicar la aplicación después de la migración. Repetir las comprobaciones en producción con cuentas de prueba. No hay cambios de configuración de pagos.
4. Para revertir, restaurar primero la versión anterior de la aplicación. Si se necesita deshabilitar también el acceso directo, ejecutar en una transacción con el propietario de la migración el siguiente bloque. Conserva mensajes, reportes y tickets. Para reactivar, restaurar los permisos y la publicación definidos en la migración.

```sql
begin;
revoke all on public.event_chat_rooms, public.event_chat_messages, public.event_chat_reports from authenticated;
revoke insert(room_id,sender_id,body,tag) on public.event_chat_messages from authenticated;
revoke insert(message_id,reported_by,reason) on public.event_chat_reports from authenticated;
revoke execute on function public.chat_room(uuid,boolean), public.chat_feed(uuid,text,uuid),
 public.chat_admin(), public.chat_access(uuid,boolean) from authenticated;
alter publication supabase_realtime drop table public.event_chat_messages;
commit;
```

## Criterios operativos

- El período de escritura empieza 168 horas antes y termina 24 horas después del inicio. Se usa la hora de la base. Un evento en borrador queda fuera. Solo administración puede leer una sala pausada.
- La insignia de compra pagada tiene prioridad sobre venta activa. Las cuentas con menos de 24 horas se marcan para revisión en el hilo del administrador. El bloqueo de usuario se gestiona en /admin/users.
- El historial de actividad almacena la última consulta de cada cuenta por sala. La campana avisa a quienes leyeron en las últimas 24 horas y no consultaron en los últimos 45 segundos. Hay una consulta de respaldo cada 20 segundos en pestañas visibles. Puede perderse el aviso si se sale justo antes de un mensaje. La actividad no se purga automáticamente.
- La interfaz muestra alias abreviados. Los miembros tienen acceso al UUID de autor y a la marca de revisión mediante la tabla y Realtime. El chat es de texto y los filtros de patrones requieren seguimiento de falsos positivos y evasiones.

## Verificación

- Ejecutar `node --experimental-vm-modules --test tests/*.test.mjs`. Para las pruebas SQL usar exclusivamente una base PostgreSQL vacía y desechable desde la raíz con `psql -v ON_ERROR_STOP=1 -d rooms_pruebas -f tests/event-chat.sql`. Crea roles y tablas simuladas.
- En /events/[id]#comunidad verificar dos sesiones independientes, una sin compra. Validar mensaje en vivo, sonido tras interacción, filtros y lectura de historial. Confirmar 401 al consultar mensajes sin sesión, 403 al escribir fuera de ventana y 429 al repetir antes de tres segundos.
- Reportar un mensaje y comprobar el texto en /admin/soporte. Pausar y reabrir con PATCH en /api/events/[id]/chat usando el botón de administración. Comprobar que el bloqueo individual impide leer y escribir.
- Cerrar la comunidad por más de 45 segundos, enviar desde otra cuenta y comprobar que la campana lleva al evento correcto. Revisar los registros de errores de Supabase y del servidor antes de ampliar el uso.
