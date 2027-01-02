import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helpers/module-loader.mjs";

const id = "11111111-1111-4111-8111-111111111111";
const context = { params: { id, messageId: id } };

async function setup(result = {}) {
  let inserted;
  const query = {
    select() { return this; },
    eq() { return this; },
    maybeSingle: async () => ({ data: { id } }),
    insert: async row => { inserted = row; return result; },
  };
  const db = {
    auth: { getUser: async token => ({ data: { user: token === "valid" ? { id } : null } }) },
    from: () => query,
    rpc: async (_, args) => ({ data: args, ...result }),
  };
  const { chat } = await loadModule("app/api/events/[id]/chat/handler.js", { stubs: {
    "next/server": { NextResponse: Response },
    "@supabase/supabase-js": { createClient: () => db },
  } });
  return {
    inserted: () => inserted,
    run: (action, body, token = "valid", search = "") => chat(new Request("https://example.org/" + search, {
      headers: token ? { authorization: "Bearer " + token } : {},
      method: body ? "POST" : "GET", body: JSON.stringify(body),
    }), context, action),
  };
}

test("Comunidad exige sesión incluso para leer mensajes", async () => {
  const { run } = await setup();
  assert.equal((await (await run("room", undefined, "")).json()).canJoin, false);
  for (const action of ["feed", "send", "report", "lock"]) {
    for (const token of ["", "expired"]) assert.equal((await run(action, {}, token)).status, 401);
  }
});

test("El servidor toma el autor de la sesión y valida tema, motivo y cursor", async () => {
  const { run, inserted } = await setup();
  assert.equal((await run("send", { body: "hola", tag: "otros" })).status, 400);
  assert.equal((await run("report", { reason: " " })).status, 400);
  assert.equal((await run("feed", undefined, "valid", "?cursor=no")).status, 400);
  assert.equal((await run("send", { body: "hola", sender_id: "fake" })).status, 201);
  assert.equal(inserted().sender_id, id);
  assert.equal(inserted().tag, "general");
  assert.equal((await run("report", { reason: "spam", reported_by: "fake" })).status, 201);
  assert.equal(inserted().reported_by, id);
});

test("Errores de moderación y RLS tienen respuesta HTTP específica", async () => {
  for (const [message, code, expected] of [
    ["CHAT_RATE", "", 429], ["CHAT_FILTER", "", 400], ["", "42501", 403], ["", "23505", 409],
  ]) {
    const { run } = await setup({ error: { message, code } });
    assert.equal((await run("send", { body: "hola" })).status, expected);
  }
});
