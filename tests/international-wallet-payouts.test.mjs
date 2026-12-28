import test from "node:test";
import assert from "node:assert/strict";

import {
  createSupabaseDouble,
  loadBankValidation,
  loadPayoutEligibility,
  loadProfileCompletionServer,
} from "./helpers/app-modules.mjs";

// ---------- validación bancaria ----------

test("cuenta chilena: validación existente se mantiene", async () => {
  const bank = await loadBankValidation();
  const ok = bank.validateBankData({
    bank_name: "bancoestado", account_type: "cuenta rut", account_number: "00123456",
    transfer_email: "", transfer_phone: "+56912345678",
  });
  assert.equal(ok.valid, true, JSON.stringify(ok.errors));
  assert.equal(ok.normalized.bank_name, "BancoEstado");
  assert.equal(ok.normalized.account_number, "00123456");

  const badBank = bank.validateBankData({ bank_name: "Banco Nación", account_type: "Cuenta Vista", account_number: "1234" });
  assert.ok(badBank.errors.bank_name, "nacional sigue limitada a bancos chilenos");
});

test("cuenta internacional con identificador alfanumérico y ceros iniciales", async () => {
  const bank = await loadBankValidation();
  const res = bank.validateInternationalBankData({
    bank_country: "ar", bank_name: "Banco Sintético", account_type: "Caja de ahorro",
    account_number: "0007-ab12 3456", swift_bic: "nacnarba", currency: "usd",
    bank_local_code: "0110599520000001234567", transfer_phone: "+54 9 11 1234 5678",
  });
  assert.equal(res.valid, true, JSON.stringify(res.errors));
  assert.equal(res.normalized.account_number, "0007AB123456");
  assert.equal(typeof res.normalized.account_number, "string");
  assert.equal(res.normalized.bank_country, "AR");
  assert.equal(res.normalized.swift_bic, "NACNARBA");
  assert.equal(res.normalized.currency, "USD");
});

test("cuenta internacional rechaza datos obligatorios incompletos", async () => {
  const bank = await loadBankValidation();
  const res = bank.validateInternationalBankData({ bank_country: "", bank_name: "", account_type: "", account_number: "" });
  assert.equal(res.valid, false);
  for (const k of ["bank_country", "bank_name", "account_type", "account_number"]) assert.ok(res.errors[k], k);
});

test("SWIFT obligatorio fuera de Chile; IBAN valida dígito de control", async () => {
  const bank = await loadBankValidation();
  const base = { bank_country: "ES", bank_name: "Banco X", account_type: "Corriente", account_number: "ES9121000418450200051332" };
  assert.ok(bank.validateInternationalBankData(base).errors.swift_bic);
  // IBAN de ejemplo público de la norma (no es una cuenta real).
  assert.equal(bank.isValidIban("ES91 2100 0418 4502 0005 1332"), true);
  assert.equal(bank.isValidIban("ES91 2100 0418 4502 0005 1333"), false);
  const badIban = bank.validateInternationalBankData({ ...base, swift_bic: "CAIXESBB", iban: "ES0000000000000000000000" });
  assert.ok(badIban.errors.iban);
  const chileAccount = bank.validateInternationalBankData({ ...base, bank_country: "CL", account_number: "123456" });
  assert.equal(chileAccount.errors.swift_bic, undefined, "cuenta en Chile no exige SWIFT");
});

test("cuenta internacional rechaza marcado y caracteres de control", async () => {
  const bank = await loadBankValidation();
  const res = bank.validateInternationalBankData({
    bank_country: "US", bank_name: "<script>", account_type: "Checking", account_number: "123456789", swift_bic: "BOFAUS3N",
  });
  assert.ok(res.errors.bank_name);
});

// ---------- elegibilidad de venta / liquidación ----------

test("vendedor chileno puede vender como hoy (sin exigir Wallet)", async () => {
  const { eligibility } = await loadPayoutEligibility();
  const r = eligibility.getSellerSaleEligibility({ profile: { rut: "1-9" }, payoutAccount: null });
  assert.equal(r.allowed, true);
});

test("vendedor con pasaporte: requiere cuenta internacional aprobada", async () => {
  const { eligibility } = await loadPayoutEligibility();
  const profile = { document_type: "passport", passport_number: "AA1234567", document_issuing_country: "AR" };
  assert.equal(eligibility.getSellerSaleEligibility({ profile, payoutAccount: null }).code, "PAYOUT_ACCOUNT_REQUIRED");
  assert.equal(
    eligibility.getSellerSaleEligibility({ profile, payoutAccount: { account_scope: "international", payout_review_status: "pending_review" } }).code,
    "PAYOUT_REVIEW_PENDING"
  );
  assert.equal(
    eligibility.getSellerSaleEligibility({ profile, payoutAccount: { account_scope: "international", payout_review_status: "rejected" } }).code,
    "PAYOUT_REVIEW_REJECTED"
  );
  assert.equal(
    eligibility.getSellerSaleEligibility({ profile, payoutAccount: { account_scope: "international", payout_review_status: "approved" } }).allowed,
    true
  );
});

test("cuentas internacionales quedan fuera del lote nacional; antiguas siguen dentro", async () => {
  const { eligibility } = await loadPayoutEligibility();
  const orders = [
    { id: "o1", seller_id: "cl", amount_clp: 1000 },
    { id: "o2", seller_id: "intl", amount_clp: 2000 },
    { id: "o3", seller_id: "legacy", amount_clp: 3000 },
    { id: "o4", seller_id: "passport-no-account", amount_clp: 4000 },
  ];
  const accounts = new Map([
    ["cl", { user_id: "cl", account_scope: "domestic" }],
    ["intl", { user_id: "intl", account_scope: "international", payout_review_status: "approved" }],
    ["legacy", { user_id: "legacy", holder_rut: "1-9" }], // fila previa a la migración
  ]);
  const profiles = new Map([["passport-no-account", { document_type: "passport", passport_number: "X12345" }]]);
  const { domestic, excluded } = eligibility.partitionOrdersForDomesticBatch(orders, accounts, profiles);
  assert.deepEqual(domestic.map((o) => o.id), ["o1", "o3"]);
  assert.deepEqual(excluded.map((o) => o.id), ["o2", "o4"]);
});

// ---------- seed de perfil: metadata no es fuente de autoridad ----------

function profileStore(initial = null) {
  const state = { row: initial, inserted: null, patches: [] };
  const admin = createSupabaseDouble((op) => {
    if (op.table !== "profiles") return { data: null, error: null };
    if (op.action === "select") return { data: state.row, error: null };
    if (op.action === "insert") {
      state.inserted = op.payload;
      state.row = { ...op.payload };
      return { data: state.row, error: null };
    }
    if (op.action === "update") {
      state.patches.push(op.payload);
      state.row = { ...state.row, ...op.payload };
      return { data: state.row, error: null };
    }
    return { data: null, error: null };
  });
  return { admin, state };
}

test("user_metadata no puede otorgar rol admin ni tier", async () => {
  const { server } = await loadProfileCompletionServer();
  const { admin, state } = profileStore(null);
  await server.syncProfileFromAuthUser(admin, {
    id: "u-meta",
    email: "x@example.com",
    user_metadata: { full_name: "X", role: "admin", user_type: "admin", seller_tier: "elite" },
    app_metadata: {},
  });
  assert.equal(state.inserted.user_type, "standard");
  assert.equal(state.inserted.role, "standard");
  assert.equal(state.inserted.seller_tier, "basic");
});

test("seed internacional desde el registro crea perfil con pasaporte y sin RUT", async () => {
  const { server } = await loadProfileCompletionServer();
  const { admin, state } = profileStore(null);
  await server.syncProfileFromAuthUser(admin, {
    id: "u-intl",
    email: "intl@example.com",
    user_metadata: {
      full_name: "Intl", nationality: "AR", document_type: "passport",
      passport_number: "aa1234567", document_issuing_country: "AR", phone: "+54 9 11 1234 5678",
    },
  });
  assert.equal(state.inserted.document_type, "passport");
  assert.equal(state.inserted.passport_number, "AA1234567");
  assert.equal(state.inserted.document_issuing_country, "AR");
  assert.equal(state.inserted.rut, null);
  assert.equal(state.inserted.phone, "+5491112345678");
  assert.equal(state.inserted.onboarding_completed, true);
});

test("perfil existente no toma documento desde user_metadata modificado", async () => {
  const { server } = await loadProfileCompletionServer();
  const { admin, state } = profileStore({ id: "u-old", email: "o@example.com", full_name: "Old", rut: null, phone: null, user_type: "standard", role: "standard", seller_tier: "basic", status: "online", seller_tier_locked: false, email_confirmed: true });
  await server.syncProfileFromAuthUser(admin, {
    id: "u-old",
    email: "o@example.com",
    email_confirmed_at: "2026-01-01",
    user_metadata: { rut: "17684316-0", passport_number: "ZZ99999", document_type: "passport", nationality: "AR", role: "admin" },
  });
  const patched = Object.assign({}, ...state.patches);
  assert.equal(patched.rut, undefined);
  assert.equal(patched.passport_number, undefined);
  assert.equal(patched.role, undefined);
  assert.equal(state.row.rut, null);
});
