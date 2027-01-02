# Spec: Chat de comunidad por evento ("Entribe Rooms")

Estado: **alcance cerrado, listo para pasar a Codex**. Este documento es el alcance a ejecutar por otro agente (Codex). No se ha escrito código de la feature; solo se investigó el repo para que el diseño calce con lo que ya existe.

## 0. Cómo leer este documento

- **Confirmado** = verificado en código/schema de este repo hoy.
- **Asunción** = decisión de diseño razonable, pero sin verificar contra producción. Codex debe confirmarla antes de implementar (`docs/db/schema.json` puede estar desactualizado respecto a producción — ver `ENGINEERING_CONSTITUTION.md` §4).
- **Fuera de alcance v1** = explícitamente no se construye en la primera entrega.

## 1. Problema, usuario, flujo actual

- **Problema:** compradores y vendedores de un mismo evento no tienen forma de coordinar nada entre sí (compartir auto, hacer fila juntos, club de fans) ni de preguntarse cosas sobre el evento. Hoy solo existe chat 1:1 comprador↔vendedor atado a una orden (`order_messages`, confirmado) y soporte 1:1 con Entribe (`support_messages`, confirmado). No hay ningún canal muchos-a-muchos.
- **Usuario:** **cualquier persona con cuenta Entribe que va al evento**, haya comprado o no su entrada en la plataforma — decisión explícita del producto (no restringir a compradores/vendedores Entribe, porque la mayoría de los asistentes a un show no pasó por acá). Sí se distingue con una badge a quien transó en Entribe, para dar señal de confianza, pero esa badge no es un requisito de entrada.
- **Por qué no basta mejorar algo existente:** `order_messages` está modelado 1 orden ↔ 2 personas (buyer_id/seller_id implícitos vía la orden); no soporta grupos ni terceros. `support_messages` es 1:1 con un admin. Ninguno de los dos sirve para "mucha gente del mismo show hablando entre sí, haya comprado acá o no".
- **Métrica de éxito (v1):** % de eventos con ≥1 mensaje en su chat en los 7 días previos al show; mensajes reportados / mensajes totales (para medir carga de moderación); % de usuarios del chat que no tenían ninguna orden/ticket en Entribe (mide cuánta gente nueva atrae el feature vs. cuánta es autocanibalización de usuarios existentes).
- **Riesgo de abuso:** al abrir el chat a cualquier cuenta Entribe (no solo a quien compró/vendió en la plataforma), el riesgo sube respecto a un chat gated: contenido sexual, reventa/tráfico de entradas paralelo al marketplace (competencia directa con el negocio de Entribe, y aquí más probable porque entra gente sin ticket Entribe buscando comprar/vender fuera del sistema), acoso, estafas de carpool ("te cobro y no aparezco"), cuentas creadas solo para spamear un evento puntual, suplantación de vendedores verificados. Como se renuncia a la verificación de compra como filtro de entrada, los controles compensatorios (moderación, reporte, rate limit, bloqueo de cuenta) dejan de ser "nice to have" y pasan a ser el único freno real — ver punto 2 y 5.
- **Complejidad incorporada:** tablas nuevas, políticas RLS nuevas, superficie de moderación nueva, canal realtime nuevo. Es la pieza más grande que se ha agregado fuera de pagos/tickets. Por eso el alcance v1 es deliberadamente angosto.

## 2. Alcance v1 (lo único que Codex construye ahora)

1. **Un chat grupal por evento**, no por usuario, no por ciudad, no genérico. Ruta: `/events/[id]` (pestaña o sección nueva "Comunidad"), reutilizando el layout de `app/events/[id]/EventDetailClient.jsx` (confirmado: ya es client component con tabs/estado para entradas/cambios).
2. **Acceso: cualquier usuario con cuenta Entribe puede entrar; solo se exige login, no compra.**
   - Entra cualquier usuario autenticado (`auth.uid()` no nulo) que no esté bloqueado (`profiles.is_blocked = false`, confirmado que la columna existe).
   - Visitante **anónimo, sin cuenta** → **no entra, ni a leer ni a escribir.** Decisión cerrada de producto: la cuenta (gratis, sin compra) es la llave mínima de entrada, justamente para que haya trazabilidad/accountability de cada mensaje y se pueda banear a quien abuse — sin eso, cualquiera entra, escribe lo que quiera y desaparece sin rastro, que es exactamente el escenario de comunidad tóxica que se quiere evitar. Ve un estado tipo "Crea tu cuenta gratis en Entribe para ver y unirte a la comunidad de este evento" con CTA a login/registro.
   - **Badge de confianza, no de acceso:** si el usuario tiene una orden pagada para ese `event_id` (`orders.buyer_id = auth.uid() AND orders.status = 'paid'` — **confirmado** vía `grep` de uso real en `app/api/payments/banchile/confirm/route.js:45`, `app/api/orders/[orderId]/pdf/route.js:263`, `app/api/orders/[orderId]/renominated/route.js:145,263` y `app/api/orders/[orderId]/renominated/signed-url/route.js:87,157`; no es `'completed'` como se asumió en una versión anterior de este documento) o un ticket publicado (`tickets.seller_id = auth.uid()` para ese `event_id`), su mensaje muestra una badge "Comprador verificado" / "Vendedor verificado". Es solo visual; no condiciona el insert.
   - Este cambio de diseño (v1 original gateaba por compra; se abrió a pedido explícito del producto) mueve todo el peso anti-abuso a moderación + rate limit + reporte (punto 5) — no hay "colchón" de que el usuario ya pasó por un checkout.
3. **Ventana de vida del chat**, no permanente desde el día 1:
   - Se habilita automáticamente **7 días antes** de `events.starts_at` (confirmado: columna existe).
   - Se cierra a **lectura only** 24h después de `events.starts_at` (se mantiene visible para disputas/soporte, pero no se puede escribir más).
   - Este comportamiento se calcula en el backend (no confiar en el cliente — regla de la constitución §5), comparando `now()` contra `starts_at` con el mismo problema de timezone ya resuelto en el resto del sitio (`timeZone: "America/Santiago"` al mostrar; la comparación de ventana se hace en UTC en el servidor, sin tocar el fix de timezone existente).
4. **Subgrupos v1 = tags, no salas separadas.** Cada mensaje puede llevar un tag opcional de una lista cerrada: `fila`, `carpool`, `carrete`, `fanclub`, `general`. El front filtra por tag dentro del mismo room. **No se crean salas cerradas con admin propio en v1** — eso es v2 (abajo).
5. **Moderación reforzada, no opcional — es el único freno anti-abuso ahora que no hay gate de compra:**
   - Filtro de palabras/patrones bloqueantes server-side antes del insert (temas sexuales explícitos + patrones de reventa tipo "vendo a $", "WhatsApp +56", URLs externas) — bloquea el mensaje con un error claro, no lo publica y reintenta.
   - Botón "Reportar" en cada mensaje → inserta en tabla de reportes (ver modelo de datos) y notifica a soporte vía el mismo flujo que ya usa `support_tickets`/`app/admin/soporte/page.jsx` (confirmado existente) — no se construye una bandeja de moderación nueva desde cero, se reutiliza la de soporte.
   - Rate limit server-side simple (p. ej. 1 mensaje cada 3 segundos por usuario) para frenar spam/flood.
   - **Cuenta nueva con fricción adicional:** si `profiles.created_at` es menor a **24h** (umbral decidido: suficiente para frenar cuentas creadas minutos antes para spamear un evento puntual, sin bloquear a un fan legítimo que recién se registró; se revisa con datos reales de abuso una vez en producción, no antes), el mensaje queda `is_flagged = true` para revisión prioritaria en vez de bloquearse.
   - Admin puede banear a nivel de cuenta (`profiles.is_blocked = true`, ya existente) o bloquear un room puntual (`event_chat_rooms.is_locked = true`) ante abuso concentrado en un evento.
6. **Notificación del sonido tipo MSN**: al recibir mensaje nuevo mientras el chat está abierto en pantalla, reproducir un sonido corto (no autoplay si la pestaña no tiene foco/interacción previa, por políticas de autoplay del navegador). Se integra con el sistema de notificaciones in-app existente (`/api/notifications`, confirmado) para cuando el usuario no tiene el chat abierto — no se inventa un segundo sistema de notificaciones.

## 3. Fuera de alcance v1 (explícito, para que Codex no lo agregue por iniciativa propia)

- Salas cerradas con 1 admin elegido por el usuario, límite de 10 personas, fan clubs "a solicitud". Es v2: requiere modelo de membership con roles, invitaciones, aprobación — significativamente más superficie de abuso (admin de sala podría cobrar por "entrar", vender cupos, etc.) y debe diseñarse con su propio spec una vez v1 esté validado con uso real.
- Chat genérico "latin chat" no atado a un evento. No se construye: aumenta moderación sin ligarlo a compradores verificados de algo concreto.
- Mensajería con imágenes/adjuntos en el chat grupal (si se permite, es vector de contenido sexual/spam visual; `order_messages` sí soporta adjuntos 1:1 porque ahí hay trazabilidad de una orden — en un chat muchos-a-muchos el riesgo es mayor). v1 es solo texto.
- Presencia ("quién está en línea ahora") y "escribiendo..." en vivo. Cosmético, no resuelve el problema central, se puede agregar después sin rediseño.

## 4. Modelo de datos propuesto (nuevas tablas)

Todas bajo `public`, siguiendo la convención de nombres ya usada (snake_case, `id uuid default gen_random_uuid()`, `created_at timestamptz default now()` — patrón confirmado en `order_messages`/`support_messages`).

```sql
-- Un room por evento. 1:1 con events, pero tabla separada (no columna en events)
-- para no tocar el contrato de `events` que ya consumen checkout/admin/etc.
create table event_chat_rooms (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade unique,
  opens_at timestamptz not null,   -- calculado = events.starts_at - 7 days, guardado para no recalcular en cada query
  closes_at timestamptz not null,  -- calculado = events.starts_at + 24 hours
  is_locked boolean not null default false, -- kill switch manual para admin (abuso grave en un evento puntual)
  created_at timestamptz not null default now()
);

create table event_chat_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references event_chat_rooms(id) on delete cascade,
  sender_id uuid not null references profiles(id),
  body text not null,
  tag text not null default 'general' check (tag in ('general','fila','carpool','carrete','fanclub')),
  is_flagged boolean not null default false, -- true si el filtro server-side lo marcó (no bloqueado, solo sospechoso)
  created_at timestamptz not null default now()
);

create table event_chat_reports (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references event_chat_messages(id) on delete cascade,
  reported_by uuid not null references profiles(id),
  reason text not null,
  support_ticket_id uuid references support_tickets(id), -- link al ticket de soporte creado automáticamente
  created_at timestamptz not null default now()
);
```

**Asunción a confirmar por Codex antes de migrar:** que `events.id`, `profiles.id` y `support_tickets.id` son `uuid` (confirmado para `events.id` y `profiles.id` vía `docs/db/schema.json`; `support_tickets.id` no se verificó su tipo exacto en este pase — revisar antes de escribir la FK).

No se modifica ninguna columna de `events`, `orders`, `tickets`, `profiles` — cumple la regla de "no romper contratos existentes".

## 5. Contratos de API propuestos

Mismo patrón que el resto del repo: route handlers bajo `app/api/`, auth por Bearer token de Supabase (patrón confirmado en `app/api/tickets/publish/route.js` y otros).

- `GET /api/events/[id]/chat` → `{ room: {...} | null, canJoin: boolean, reason?: string, badge?: 'buyer'|'seller'|null }`. `canJoin=false` con `reason` explicando por qué (sin cuenta, cuenta bloqueada, evento muy lejano, chat cerrado) — el front nunca decide esto solo. `badge` se calcula server-side (orden pagada o ticket publicado para ese `event_id`) y es solo informativo.
- `GET /api/events/[id]/chat/messages?tag=&cursor=` → **requiere sesión** (Bearer token válido); sin sesión, 401, no un listado vacío ni parcial. Paginado, igual que cualquier listado existente.
- `POST /api/events/[id]/chat/messages` body `{ body, tag }` → valida que el usuario esté autenticado y no bloqueado (server-side, nunca confiar en el cliente — constitución §5; ya no valida compra/publicación, ver punto 2), valida ventana de tiempo, corre el filtro de contenido, inserta, dispara notificación a otros miembros activos del room.
- `POST /api/events/[id]/chat/messages/[messageId]/report` body `{ reason }` → inserta en `event_chat_reports`, crea `support_tickets` (reusa `lib/profileActions.js` si ahí está `createProfileChangeTicket` o el helper equivalente — **confirmar el helper exacto de creación de support tickets antes de reusarlo**, no inventar firma).

**Realtime:** usar Supabase Realtime (Postgres changes) sobre `event_chat_messages`, ya que la base ya es Supabase y evita meter una dependencia nueva (socket.io, Pusher, etc.) — cumple el principio de performance/dependencias de la constitución §9 ("evaluar si la plataforma ya resuelve el problema"). **Asunción:** Realtime está habilitado en el proyecto Supabase actual; Codex debe confirmarlo en el dashboard antes de diseñar el front sobre esa base.

## 6. RLS (obligatorio, no opcional)

- `event_chat_rooms`: select **solo con `auth.uid()` no nulo** (no público/anónimo — decisión cerrada de producto, ver punto 2); además `is_locked = false` para que aparezca como unible (un room bloqueado puede seguir siendo legible por admin vía service role, no por usuarios).
- `event_chat_messages`: select también requiere `auth.uid()` no nulo (mismo motivo: nada de lectura anónima). Insert solo si el `sender_id = auth.uid()` Y el usuario existe en `profiles` con `is_blocked = false` Y `now() between room.opens_at and room.closes_at` Y `room.is_locked = false`. **No se exige** orden pagada ni ticket publicado para insertar (cambio de diseño, ver punto 2) — esa verificación se hace solo para calcular la badge visual, nunca como condición de acceso.
- `event_chat_reports`: insert solo por el propio usuario autenticado (`reported_by = auth.uid()`); select solo admin (`profiles.app_role = 'admin'`, confirmado que esta columna existe y se usa en `support_messages`/`support_tickets`).

Esto sigue la regla de la constitución §4: "un cliente con service role omite RLS: toda operación debe autorizarse explícitamente antes de ejecutarse" — las API routes pueden usar `service_role` para leer/escribir, pero deben replicar estas mismas validaciones en código, no asumir que la RLS sola basta si el route usa `supabaseAdmin` (confirmado que `lib/supabaseAdmin.js` expone un cliente service-role).

## 7. UI / touchpoints

- Nueva sección en `app/events/[id]/EventDetailClient.jsx` (o componente hijo nuevo, ej. `app/events/[id]/EventChatRoom.jsx`, para no inflar un archivo que ya es grande).
- Ítem nuevo de notificación consumido por `components/NotificationBell.jsx` (confirmado que ya pega a `/api/notifications`) — no se crea un segundo bell.
- Empty states siguiendo el mismo tono/estructura que ya existe para "Aún no hay entradas publicadas para este evento."

## 8. Zonas que este feature **no toca**

- `app/api/payments/**`, Webpay, Banco de Chile — cero relación, pero el gating de acceso *lee* `orders.status`; es lectura, no escritura, así que no aplica la restricción de "no tocar sin orden explícita", pero Codex no debe escribir en `orders` bajo ningún motivo como parte de este feature.
- No se usa `tickets.ticket_upload_id` ni el flujo de nominación.

## 9. Checklist de validación esperado en la entrega de Codex

1. Migración SQL revisable y reproducible (constitución §4), no asumir que ya existe en producción.
2. `npm run build` limpio (cero ESLint/TS).
3. RLS probada con al menos: usuario autenticado sin compra ni ticket en ese evento (debe poder insertar igual), comprador del evento (debe poder + badge correcta), vendedor del evento (debe poder + badge correcta), usuario bloqueado (`is_blocked = true`, debe fallar insert), usuario anónimo sin sesión (debe fallar insert), mensaje fuera de la ventana de tiempo (debe fallar), room `is_locked` (debe fallar para todos menos lectura).
4. Filtro de contenido probado con casos positivos y negativos de cada categoría (sexual, reventa, spam).
5. Reporte de mensaje crea `support_ticket` visible en `/admin/soporte`.
6. Reporte final con el formato exigido por `ENGINEERING_CONSTITUTION.md` §14: archivos modificados, qué cambió y por qué, diff, tests corridos, resultado de build, riesgos restantes, pasos manuales, migraciones, checklist UI/endpoints/producción.

## 10. Decisiones cerradas (antes "preguntas abiertas")

Todas resueltas para poder entregar el spec a Codex sin bloqueo. Criterio usado en las tres últimas: mínima complejidad y reutilizar lo que ya existe, igual que el resto de este documento — si el uso real en producción pide más, se ajusta en v1.1/v2, no se sobre-diseña ahora.

- **Acceso sin cuenta:** resuelto — no se entra, ni a leer ni a escribir. Ver punto 2 y §6 (RLS).
- **Valor de "orden pagada":** resuelto y **confirmado** en código — `orders.status = 'paid'`. Ver el punto 2 actualizado arriba.
- **Umbral de fricción para cuenta nueva:** resuelto en **24h**. Ver punto 5.
- **Ventana 7 días antes / 24h después, ¿fija o configurable por evento?** Resuelto: **fija y hardcodeada en v1**, igual para todos los eventos. No se agrega un campo configurable tipo `renomination_cutoff_hours` — ese patrón existe para renominación porque ahí sí hay variación real de negocio por evento; acá no hay evidencia de que haga falta todavía. Si un evento puntual necesita otra ventana, se resuelve v1.1 con el kill switch (`is_locked`) o ajustando el row manualmente en Supabase, no construyendo UI de configuración por adelantado.
- **¿Quién modera?** Resuelto: **el equipo de soporte actual**, reusando `/admin/soporte` tal como ya especifica el punto 5 y el checklist (§9.5) — no se crea un rol de moderador dedicado en v1. Si el volumen de reportes (métrica del punto 1) muestra que no da abasto, se evalúa un rol dedicado en v2 con datos reales, no antes.
