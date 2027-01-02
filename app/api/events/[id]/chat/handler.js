import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const tags = new Set(["general", "fila", "carpool", "carrete", "fanclub"]);
const reply = (value, status = 200) =>
  NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
const fail = (error, status = 400) => reply({ error }, status);

export async function chat(req, { params }, action) {
  const eid = params.id;
  const authorization = req.headers.get("authorization") || "";
  if (!/^Bearer \S+$/.test(authorization)) {
    return action === "room" ? reply({ room: null, canJoin: false, reason: "Inicia sesión", badge: null }) : fail("Inicia sesión", 401);
  }
  if (!uuid.test(eid)) return fail("Evento inválido");
  try {
    // Keep the caller's JWT for every query so RLS also covers REST and Realtime.
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user } } = await db.auth.getUser(authorization.slice(7));
    if (!user) return fail("Inicia sesión", 401);
    const body = req.method === "GET" ? {} : await req.json().catch(() => null);
    if (!body) return fail("Solicitud inválida");
    let result;
    if (action === "room" || action === "lock") {
      if (action === "lock" && typeof body.locked !== "boolean") return fail("Estado inválido");
      result = await db.rpc("chat_room", { eid, locked: action === "lock" ? body.locked : null });
    } else if (action === "feed") {
      const query = new URL(req.url).searchParams;
      const topic = query.get("tag") || null;
      const after_id = query.get("cursor") || null;
      if ((topic && !tags.has(topic)) || (after_id && !uuid.test(after_id))) return fail("Filtro inválido");
      result = await db.rpc("chat_feed", { eid, topic, after_id });
    } else if (action === "send") {
      const tag = body.tag ?? "general";
      if (!tags.has(tag) || typeof body.body !== "string" || !body.body.trim() || body.body.length > 600)
        return fail("Revisa el tema y escribe entre 1 y 600 caracteres.");
      const room = await db.from("event_chat_rooms").select("id").eq("event_id", eid).maybeSingle();
      if (!room.data) return fail("Comunidad no disponible", 403);
      result = await db.from("event_chat_messages").insert({ room_id: room.data.id, sender_id: user.id, body: body.body, tag });
    } else {
      if (!uuid.test(params.messageId) || typeof body.reason !== "string" || !body.reason.trim() || body.reason.length > 400)
        return fail("Indica el motivo en hasta 400 caracteres.");
      const message = await db.from("event_chat_messages").select("id,event_chat_rooms!inner(event_id)")
        .eq("event_chat_rooms.event_id", eid).eq("id", params.messageId).maybeSingle();
      if (!message.data) return fail("Mensaje no disponible", 404);
      result = await db.from("event_chat_reports").insert({ message_id: params.messageId, reported_by: user.id, reason: body.reason.trim() });
    }
    const { error, data } = result;
    if (!error) return reply(data ?? { ok: true }, data == null ? 201 : 200);
    if (error.message === "CHAT_RATE") return fail("Espera 3 segundos entre mensajes.", 429);
    if (error.message === "CHAT_FILTER") return fail("Evita contenido sexual, compraventa, enlaces y datos de contacto.");
    if (error.message === "CHAT_CURSOR" || error.message === "CHAT_LENGTH") return fail("Revisa los datos enviados.");
    if (error.code === "42501") return fail("Comunidad no disponible", 403);
    if (error.code === "23505") return fail("Ya reportaste este mensaje.", 409);
    return fail("No se pudo completar la operación.", 500);
  } catch {
    return fail("No se pudo conectar con la comunidad.", 503);
  }
}
