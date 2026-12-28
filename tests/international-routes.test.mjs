import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { loadModule } from "./helpers/module-loader.mjs";
import {
  createSupabaseDouble,
  filterValue,
  loadBankValidation,
  loadPayoutEligibility,
  loadProfileCompletionServer,
  nextServerStub,
} from "./helpers/app-modules.mjs";

const abs = (p) => path.join(process.cwd(), p);
const jsonRequest = (body, headers = {}) => ({
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => body,
  url: "https://example.test/api",
});

// ============ /api/profile/complete ============

async function loadProfileCompleteRoute({ user, handler }) {
  const deps = await loadProfileCompletionServer();
  const admin = createSupabaseDouble(handler);
  const route = await loadModule(abs("app/api/profile/complete/route.js"), {
    stubs: {
      "next/server": nextServerStub(),
      "next/headers": { cookies: () => ({}) },
      "@supabase/auth-helpers-nextjs": {
        createRouteHandlerClient: () => createSupabaseDouble(() => ({ data: null, error: null }), { user }),
      },
      "@/lib/supabaseAdmin": { supabaseAdmin: () => admin },
      "@/lib/profileCompletion": deps.profileCompletion,
      "@/lib/profileCompletionServer": deps.server,
      "@/lib/identity": deps.identity,
      "@/lib/validations": deps.validations,
    },
  });
  return { route, admin };
}

const USER = { id: "11111111-1111-4111-8111-111111111111", email: "u@example.com", email_confirmed_at: "2026-01-01", user_metadata: {} };

function profilesHandler({ existing, duplicateFor = null, updateError = null, missingColumnsOnce = false }) {
  let failed = false;
  const state = { updates: [] };
  const handler = (op) => {
    if (op.table !== "profiles") return { data: null, error: null };
    if (op.action === "select") {
      if (filterValue(op, "id") === USER.id) return { data: existing, error: null };
      // consulta de duplicados
      const passport = filterValue(op, "passport_number");
      const country = filterValue(op, "document_issuing_country");
      const rut = filterValue(op, "rut");
      if (duplicateFor && duplicateFor({ passport, country, rut })) return { data: { id: "other" }, error: null };
      return { data: null, error: null };
    }
    if (op.action === "update") {
      state.updates.push(op.payload);
      if (missingColumnsOnce && !failed && "document_type" in op.payload) {
        failed = true;
        return { data: null, error: { code: "PGRST204", message: "column not found" } };
      }
      if (updateError) return { data: null, error: updateError };
      return { data: { ...existing, ...op.payload }, error: null };
    }
    return { data: null, error: null };
  };
  return { handler, state };
}

// onboarding_* definidos para que syncProfileFromAuthUser no emita parches previos.
const BASE_EXISTING = { id: USER.id, email: USER.email, full_name: null, rut: null, phone: null, user_type: "standard", role: "standard", seller_tier: "basic", status: "online", seller_tier_locked: false, email_confirmed: true, onboarding_completed: false, onboarding_done: false };

async function syntheticRut(body) {
  const rutUtils = await loadModule(abs("lib/rutUtils.js"));
  return `${body}-${rutUtils.computeDv(body)}`;
}

test("perfil: registra pasaporte internacional sin RUT", async () => {
  const { handler, state } = profilesHandler({ existing: { ...BASE_EXISTING } });
  const { route } = await loadProfileCompleteRoute({ user: USER, handler });
  const res = await route.POST(jsonRequest({ full_name: "Intl", nationality: "AR", passport_number: "aa1234567", phone: "+54 9 11 1234 5678" }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const payload = state.updates.at(-1);
  assert.equal(payload.passport_number, "AA1234567");
  assert.equal(payload.document_issuing_country, "AR");
  assert.equal(payload.document_type, "passport");
  assert.equal("rut" in payload, false);
  assert.equal(res.body.profile_complete, true);
  assert.equal(res.body.profile_state, "profile_complete", "pasaporte no otorga verificado");
});

test("perfil: rechaza pasaporte duplicado del mismo país emisor", async () => {
  const { handler } = profilesHandler({
    existing: { ...BASE_EXISTING },
    duplicateFor: ({ passport, country }) => passport === "AA1234567" && country === "AR",
  });
  const { route } = await loadProfileCompleteRoute({ user: USER, handler });
  const res = await route.POST(jsonRequest({ full_name: "X", nationality: "AR", passport_number: "AA1234567", phone: "+5491112345678" }));
  assert.equal(res.status, 409);
  assert.equal(res.body.error, "PASSPORT_ALREADY_REGISTERED");
});

test("perfil: mismo número de pasaporte de otro país emisor es válido", async () => {
  const { handler } = profilesHandler({
    existing: { ...BASE_EXISTING },
    duplicateFor: ({ passport, country }) => passport === "AA1234567" && country === "AR",
  });
  const { route } = await loadProfileCompleteRoute({ user: USER, handler });
  const res = await route.POST(jsonRequest({ full_name: "X", nationality: "UY", passport_number: "AA1234567", phone: "+59899123456" }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
});

test("perfil: carrera simultánea (índice único) responde 409, no 500", async () => {
  const { handler } = profilesHandler({ existing: { ...BASE_EXISTING }, updateError: { code: "23505", message: "duplicate key" } });
  const { route } = await loadProfileCompleteRoute({ user: USER, handler });
  const res = await route.POST(jsonRequest({ full_name: "X", nationality: "AR", passport_number: "AA1234567", phone: "+5491112345678" }));
  assert.equal(res.status, 409);
  assert.equal(res.body.error, "PASSPORT_ALREADY_REGISTERED");
});

test("perfil: RUT duplicado sigue rechazado", async () => {
  const { handler } = profilesHandler({ existing: { ...BASE_EXISTING }, duplicateFor: ({ rut }) => rut === "17684316-0" });
  const { route } = await loadProfileCompleteRoute({ user: USER, handler });
  const res = await route.POST(jsonRequest({ full_name: "X", rut: "17.684.316-0", phone: "912345678" }));
  assert.equal(res.status, 409);
  assert.equal(res.body.error, "RUT_ALREADY_REGISTERED");
});

test("perfil: cuenta con RUT no puede cambiar documento ni pasarse a pasaporte", async () => {
  const existing = { ...BASE_EXISTING, rut: "17684316-0", full_name: "X" };
  const otherRut = await syntheticRut("20345678");
  for (const body of [
    { full_name: "X", rut: otherRut, phone: "912345678" },
    { full_name: "X", nationality: "AR", passport_number: "AA1234567", phone: "+5491112345678" },
  ]) {
    const { handler, state } = profilesHandler({ existing });
    const { route } = await loadProfileCompleteRoute({ user: USER, handler });
    const res = await route.POST(jsonRequest(body));
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.error, "IDENTITY_LOCKED");
    assert.equal(state.updates.length, 0);
  }

  // RUT antiguo guardado con puntos: mismo documento, no se bloquea.
  {
    const { handler } = profilesHandler({ existing: { ...existing, rut: "17.684.316-0" } });
    const { route } = await loadProfileCompleteRoute({ user: USER, handler });
    const res = await route.POST(jsonRequest({ full_name: "X", rut: "17684316-0", phone: "912345678" }));
    assert.equal(res.status, 200, JSON.stringify(res.body));
  }

  // Mismo RUT (completar teléfono) sí se permite.
  const { handler, state } = profilesHandler({ existing });
  const { route } = await loadProfileCompleteRoute({ user: USER, handler });
  const ok = await route.POST(jsonRequest({ full_name: "X", rut: "17.684.316-0", phone: "912345678" }));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(state.updates.length, 1);
});

test("perfil: cuenta con pasaporte no puede cambiar nacionalidad/pasaporte", async () => {
  const existing = { ...BASE_EXISTING, full_name: "X", nationality: "AR", document_type: "passport", passport_number: "AA1234567", document_issuing_country: "AR" };
  const { handler, state } = profilesHandler({ existing });
  const { route } = await loadProfileCompleteRoute({ user: USER, handler });
  const res = await route.POST(jsonRequest({ full_name: "X", nationality: "AR", passport_number: "BB7654321", phone: "+5491112345678" }));
  assert.equal(res.status, 409);
  assert.equal(state.updates.length, 0);
});

test("perfil: flujo RUT funciona aunque la migración no esté aplicada", async () => {
  const { handler, state } = profilesHandler({ existing: { ...BASE_EXISTING }, missingColumnsOnce: true });
  const { route } = await loadProfileCompleteRoute({ user: USER, handler });
  const res = await route.POST(jsonRequest({ full_name: "X", nationality: "CL", rut: "17.684.316-0", phone: "912345678" }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(state.updates.length, 2);
  assert.equal("document_type" in state.updates[1], false);
  assert.equal(state.updates[1].rut, "17684316-0");
});

test("perfil: sin sesión responde 401", async () => {
  const { handler } = profilesHandler({ existing: null });
  const { route } = await loadProfileCompleteRoute({ user: null, handler });
  const res = await route.POST(jsonRequest({ full_name: "X", rut: "17.684.316-0", phone: "912345678" }));
  assert.equal(res.status, 401);
});

// ============ /api/wallet/save ============

async function loadWalletRoute({ user, profile, existingAccount = null }) {
  const { validations, identity } = await loadProfileCompletionServer();
  const bank = await loadBankValidation();
  const { eligibility } = await loadPayoutEligibility();
  const state = { upserts: [], audits: [] };
  const admin = createSupabaseDouble((op) => {
    if (op.table === "profiles") return { data: profile, error: null };
    if (op.table === "payout_accounts" && op.action === "select") return { data: existingAccount, error: null };
    if (op.table === "payout_accounts" && op.action === "upsert") {
      state.upserts.push(op);
      return { data: { ...op.payload }, error: null };
    }
    return { data: null, error: null };
  }, { user });
  const route = await loadModule(abs("app/api/wallet/save/route.js"), {
    stubs: {
      "next/server": nextServerStub(),
      "@supabase/supabase-js": { createClient: () => admin },
      "@/lib/security/bankValidation": bank,
      "@/lib/security/rateLimit": { rateLimitByRequest: () => ({ ok: true }) },
      "@/lib/security/audit": { logAuditEvent: async (e) => state.audits.push(e), AUDIT_EVENTS: { WALLET_SAVED: "WALLET_SAVED" } },
      "@/lib/identity": identity,
      "@/lib/payouts/sellerPayoutEligibility": eligibility,
      "@/lib/validations": validations,
    },
  });
  return { route, state };
}

const INTL_PROFILE = { id: USER.id, full_name: "Titular Intl", nationality: "AR", document_type: "passport", passport_number: "AA1234567", document_issuing_country: "AR" };
const INTL_BODY = { bank_country: "AR", bank_name: "Banco Sintético", account_type: "Caja de ahorro", account_number: "000123ABC", swift_bic: "NACNARBA" };

test("wallet: guarda cuenta internacional en revisión con titular desde el perfil", async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";
  const { route, state } = await loadWalletRoute({ user: USER, profile: INTL_PROFILE });
  const res = await route.POST(jsonRequest(
    { ...INTL_BODY, holder_name: "Otra Persona", holder_document_number: "ZZ0000001", user_id: "22222222-2222-4222-8222-222222222222", payout_review_status: "approved", account_scope: "domestic" },
    { authorization: "Bearer token" }
  ));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const p = state.upserts[0].payload;
  assert.equal(p.user_id, USER.id, "user_id sale del token");
  assert.equal(p.holder_name, "Titular Intl");
  assert.equal(p.holder_document_number, "AA1234567");
  assert.equal(p.holder_rut, null);
  assert.equal(p.account_scope, "international");
  assert.equal(p.payout_review_status, "pending_review");
  assert.equal(p.account_number, "000123ABC", "preserva ceros iniciales");
  assert.equal(state.upserts[0].options.onConflict, "user_id");
});

test("wallet: cuenta aprobada sin cambios conserva aprobación; con cambios vuelve a revisión", async () => {
  const approved = {
    user_id: USER.id, holder_name: "Titular Intl", holder_document_number: "AA1234567", account_scope: "international",
    payout_review_status: "approved", bank_country: "AR", bank_name: "Banco Sintético", account_type: "Caja de ahorro",
    account_number: "000123ABC", swift_bic: "NACNARBA", iban: null, currency: null, bank_local_code: null, created_at: "2026-01-01",
  };
  let { route, state } = await loadWalletRoute({ user: USER, profile: INTL_PROFILE, existingAccount: approved });
  let res = await route.POST(jsonRequest(INTL_BODY, { authorization: "Bearer t" }));
  assert.equal(res.status, 200);
  assert.equal(state.upserts[0].payload.payout_review_status, "approved");

  ({ route, state } = await loadWalletRoute({ user: USER, profile: INTL_PROFILE, existingAccount: approved }));
  res = await route.POST(jsonRequest({ ...INTL_BODY, account_number: "999999999" }, { authorization: "Bearer t" }));
  assert.equal(state.upserts[0].payload.payout_review_status, "pending_review");
});

test("wallet: rechaza cuenta internacional incompleta y sin sesión", async () => {
  let { route, state } = await loadWalletRoute({ user: USER, profile: INTL_PROFILE });
  let res = await route.POST(jsonRequest({ bank_country: "AR" }, { authorization: "Bearer t" }));
  assert.equal(res.status, 400);
  assert.ok(res.body.details.account_number);
  assert.equal(state.upserts.length, 0);

  ({ route, state } = await loadWalletRoute({ user: null, profile: INTL_PROFILE }));
  res = await route.POST(jsonRequest(INTL_BODY, {}));
  assert.equal(res.status, 401);
});

test("wallet: cuenta chilena sigue igual (RUT del titular desde el perfil)", async () => {
  const profile = { id: USER.id, full_name: "Titular CL", rut: "17684316-0" };
  const { route, state } = await loadWalletRoute({ user: { ...USER, user_metadata: { rut: "11111111-1" } }, profile });
  const res = await route.POST(jsonRequest(
    { bank_name: "BancoEstado", account_type: "Cuenta RUT", account_number: "0017684316", holder_rut: "11111111-1" },
    { authorization: "Bearer t" }
  ));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const p = state.upserts[0].payload;
  assert.equal(p.holder_rut, "17684316-0");
  assert.equal(p.account_number, "0017684316");
  assert.equal("account_scope" in p, false, "payload nacional sin columnas nuevas");
});

test("wallet: chileno sin RUT en perfil no usa RUT de metadata", async () => {
  const profile = { id: USER.id, full_name: "Sin RUT", rut: null };
  const { route, state } = await loadWalletRoute({ user: { ...USER, user_metadata: { rut: "17684316-0" } }, profile });
  const res = await route.POST(jsonRequest({ bank_name: "BancoEstado", account_type: "Cuenta RUT", account_number: "12345678" }, { authorization: "Bearer t" }));
  assert.equal(res.status, 400);
  assert.equal(state.upserts.length, 0);
});

// ============ /api/payouts/run ============

test("payouts: cuentas internacionales no entran al lote nacional", async () => {
  const { eligibility } = await loadPayoutEligibility();
  const ADMIN = { id: "admin-1" };
  const state = { batchInsert: null, attachIds: null };
  const ready = [
    { id: "o-cl", seller_id: "s-cl", amount_clp: 10000 },
    { id: "o-intl", seller_id: "s-intl", amount_clp: 20000 },
  ];
  const admin = createSupabaseDouble((op) => {
    if (op.table === "profiles" && filterValue(op, "id") === ADMIN.id) return { data: { user_type: "admin" }, error: null };
    if (op.table === "profiles") return { data: [{ id: "s-intl", document_type: "passport", passport_number: "AA12345" }], error: null };
    if (op.table === "orders" && op.action === "select") {
      return filterValue(op, "status") === "ready_to_payout" ? { data: ready, error: null } : { data: [], error: null };
    }
    if (op.table === "payout_accounts") {
      return { data: [
        { user_id: "s-cl", account_scope: "domestic", holder_rut: "1-9" },
        { user_id: "s-intl", account_scope: "international", payout_review_status: "approved", bank_country: "AR" },
      ], error: null };
    }
    if (op.table === "payout_batches") {
      state.batchInsert = op.payload;
      return { data: { id: "b1", run_at: "now", total_amount_clp: op.payload[0].total_amount_clp }, error: null };
    }
    if (op.table === "orders" && op.action === "update") {
      state.attachIds = filterValue(op, "id", "in");
      return { data: ready.filter((o) => state.attachIds.includes(o.id)), error: null };
    }
    return { data: null, error: null };
  }, { user: ADMIN });

  const route = await loadModule(abs("app/api/payouts/run/route.js"), {
    stubs: {
      "next/server": nextServerStub(),
      "@supabase/supabase-js": { createClient: () => admin },
      "@/lib/payouts/sellerPayoutEligibility": eligibility,
    },
  });
  const res = await route.POST(jsonRequest({}, { authorization: "Bearer t" }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(state.batchInsert[0].total_amount_clp, 10000);
  assert.deepEqual(state.attachIds, ["o-cl"]);
  assert.deepEqual(res.body.transfers.map((t) => t.seller_id), ["s-cl"]);
  assert.equal(res.body.excluded_international[0].seller_id, "s-intl");
  assert.deepEqual(res.body.excluded_international[0].order_ids, ["o-intl"]);
});

// ============ gate de venta en servidor ============

test("publicación: vendedor con pasaporte en revisión es rechazado; aprobado puede vender", async () => {
  const { eligibility, identity } = await loadPayoutEligibility();
  const gate = await loadModule(abs("lib/payouts/sellerPayoutGateServer.js"), {
    stubs: { "@/lib/identity": identity, "@/lib/payouts/sellerPayoutEligibility": eligibility },
  });
  const profile = { id: "s", document_type: "passport", passport_number: "AA12345", document_issuing_country: "AR" };
  const mk = (account) => createSupabaseDouble((op) => (op.table === "payout_accounts" ? { data: account, error: null } : { data: profile, error: null }));

  assert.equal((await gate.checkSellerCanSell(mk(null), "s")).allowed, false);
  assert.equal((await gate.checkSellerCanSell(mk({ account_scope: "international", payout_review_status: "pending_review" }), "s")).code, "PAYOUT_REVIEW_PENDING");
  assert.equal((await gate.checkSellerCanSell(mk({ account_scope: "international", payout_review_status: "approved" }), "s")).allowed, true);
  const clProfile = { id: "c", rut: "17684316-0" };
  const clClient = createSupabaseDouble((op) => (op.table === "payout_accounts" ? { data: null, error: null } : { data: clProfile, error: null }));
  assert.equal((await gate.checkSellerCanSell(clClient, "c")).allowed, true);
});

// ============ rutas legacy y check-passport ============

test("rutas legacy de publicación/registro quedan desactivadas (410)", async () => {
  const supaStub = { createClient: () => { throw new Error("no debe usarse"); } };
  const publish = await loadModule(abs("app/tickets/publish/route.js"), {
    stubs: { "next/server": nextServerStub(), "@supabase/supabase-js": supaStub },
  });
  const res = await publish.POST(jsonRequest({ event_id: "e", price: 1000 }, { authorization: "Bearer t" }));
  assert.equal(res.status, 410);

  const register = await loadModule(abs("app/tickets/register/route.js"), {
    stubs: { "@supabase/supabase-js": supaStub, crypto: { default: {} } },
  });
  assert.equal((await register.POST({})).status, 410);
  assert.equal((await register.GET({ url: "https://x/tickets/register?sha256=abc" })).status, 410);
});

test("check-passport: valida formato y filtra por país emisor", async () => {
  const { identity } = await loadPayoutEligibility();
  const seen = [];
  const admin = createSupabaseDouble((op) => {
    seen.push(op);
    return { data: filterValue(op, "document_issuing_country") === "AR" ? { id: "x" } : null, error: null };
  });
  const route = await loadModule(abs("app/api/auth/check-passport/route.js"), {
    stubs: {
      "next/server": nextServerStub(),
      "@/lib/supabaseAdmin": { supabaseAdmin: () => admin },
      "@/lib/security/rateLimit": { rateLimitByRequest: () => ({ ok: true }) },
      "@/lib/identity": identity,
    },
  });
  assert.equal((await route.POST(jsonRequest({ passport_number: "x", issuing_country: "AR" }))).status, 400);
  const ar = await route.POST(jsonRequest({ passport_number: "aa 1234567", issuing_country: "ar" }));
  assert.equal(ar.body.exists, true);
  assert.equal(filterValue(seen.at(-1), "passport_number"), "AA1234567");
  const uy = await route.POST(jsonRequest({ passport_number: "AA1234567", issuing_country: "UY" }));
  assert.equal(uy.body.exists, false);
});
