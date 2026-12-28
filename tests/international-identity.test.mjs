import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { loadModule } from "./helpers/module-loader.mjs";
import { loadIdentity, loadValidations, loadProfileCompletion } from "./helpers/app-modules.mjs";

// Datos sintéticos (no corresponden a documentos reales).
async function syntheticRut(body) {
  const rutUtils = await loadModule(path.join(process.cwd(), "lib/rutUtils.js"));
  return `${body}-${rutUtils.computeDv(body)}`;
}

function wrongDv(rut) {
  const [body, dv] = rut.split("-");
  return `${body}-${dv === "1" ? "2" : "1"}`;
}

const STRONG_PASSWORD = "Qz7!pLm#2vRx";

function baseForm(overrides = {}) {
  return {
    fullName: "Persona Sintética",
    email: "sintetico@example.com",
    password: STRONG_PASSWORD,
    confirmPassword: STRONG_PASSWORD,
    acceptedTerms: true,
    ...overrides,
  };
}

// ---------- identity ----------

test("lista de países ISO alfa-2, ordenada alfabéticamente y con Chile", async () => {
  const identity = await loadIdentity();
  const options = identity.getCountryOptions("es");
  assert.ok(options.length > 200);
  assert.ok(options.some((c) => c.code === "CL"));
  for (const c of options) assert.match(c.code, /^[A-Z]{2}$/);
  const names = options.map((c) => c.name);
  const sorted = [...names].sort((a, b) => a.localeCompare(b, "es"));
  assert.deepEqual(names, sorted);
  assert.equal(identity.isValidCountryCode("ar"), true);
  assert.equal(identity.isValidCountryCode("XX"), false);
});

test("Chile usa RUT y otras nacionalidades usan pasaporte", async () => {
  const identity = await loadIdentity();
  assert.equal(identity.documentTypeForNationality("CL"), "rut");
  assert.equal(identity.documentTypeForNationality("AR"), "passport");
  assert.equal(identity.documentTypeForNationality("us"), "passport");
});

test("pasaporte: normaliza y acepta formatos alfanuméricos razonables", async () => {
  const identity = await loadIdentity();
  assert.equal(identity.normalizePassport(" ab 123-456 "), "AB123456");
  for (const ok of ["AB1234567", "123456789", "C01X00T47", "X1234", "ZZ00000000000000000Z"]) {
    assert.equal(identity.isValidPassportFormat(ok), true, ok);
  }
  for (const bad of ["", "AB12", "ABCDEFGH", "000000000", "AB_123456", "A".repeat(19) + "1" + "B"]) {
    assert.equal(identity.isValidPassportFormat(bad), false, bad);
  }
  assert.equal(identity.validatePassport("").valid, false);
});

test("teléfono internacional E.164 válido e inválido", async () => {
  const identity = await loadIdentity();
  assert.equal(identity.normalizePhoneInternational("+54 9 11 1234-5678"), "+5491112345678");
  assert.equal(identity.normalizePhoneInternational("0044 20 7946 0958"), "+442079460958");
  assert.equal(identity.normalizePhoneInternational("+1 (415) 555-0100"), "+14155550100");
  assert.equal(identity.normalizePhoneInternational("+56 9 1234 5678"), "+56912345678");
  for (const bad of ["", "912345678", "+0123456789", "+12345", "+1234567890123456", "+54 abc"]) {
    assert.equal(identity.isValidPhoneInternational(bad), false, bad);
  }
});

test("perfiles antiguos sin document_type siguen en flujo RUT", async () => {
  const identity = await loadIdentity();
  assert.equal(identity.getProfileDocumentType({ rut: "1-9" }), "rut");
  assert.equal(identity.getProfileDocumentType({}), "rut");
  assert.equal(identity.getProfileDocumentType({ passport_number: "AB12345" }), "passport");
  assert.equal(identity.getProfileDocumentType({ document_type: "passport" }), "passport");
  assert.equal(identity.maskIdentifier("AB1234567"), "******567");
});

// ---------- registro ----------

test("registro chileno con RUT válido", async () => {
  const { validations } = await loadValidations();
  const rut = await syntheticRut("17684316");
  const result = validations.validateRegisterForm(baseForm({ nationality: "CL", rut, phone: "+56 9 1234 5678" }));
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  const normalized = validations.normalizeFormData({ fullName: "X", nationality: "CL", rut, email: "A@B.CL", phone: "912345678" });
  assert.equal(normalized.documentType, "rut");
  assert.equal(normalized.rut, rut);
  assert.equal(normalized.passportNumber, "");
  assert.equal(normalized.phone, "+56912345678");
});

test("registro chileno rechaza RUT inválido y teléfono extranjero", async () => {
  const { validations } = await loadValidations();
  const rut = await syntheticRut("17684316");
  const invalidRut = validations.validateRegisterForm(baseForm({ nationality: "CL", rut: wrongDv(rut), phone: "+56912345678" }));
  assert.ok(invalidRut.errors.rut);
  const foreignPhone = validations.validateRegisterForm(baseForm({ nationality: "CL", rut, phone: "+5491112345678" }));
  assert.ok(foreignPhone.errors.phone);
});

test("registro extranjero con pasaporte válido no exige RUT", async () => {
  const { validations } = await loadValidations();
  const result = validations.validateRegisterForm(
    baseForm({ nationality: "AR", rut: "", passportNumber: "aa 123 456 7", phone: "+54 9 11 1234 5678" })
  );
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.errors.rut, undefined);

  const normalized = validations.normalizeFormData({
    fullName: "X", nationality: "ar", rut: "11.111.111-1", passportNumber: "aa 123 456 7",
    email: "x@y.com", phone: "+54 9 11 1234 5678",
  });
  assert.equal(normalized.nationality, "AR");
  assert.equal(normalized.documentType, "passport");
  assert.equal(normalized.passportNumber, "AA1234567");
  assert.equal(normalized.documentIssuingCountry, "AR");
  assert.equal(normalized.rut, "", "no se guarda RUT ficticio");
  assert.equal(normalized.phone, "+5491112345678");
});

test("registro extranjero rechaza pasaporte vacío y teléfono sin código de país", async () => {
  const { validations } = await loadValidations();
  const result = validations.validateRegisterForm(baseForm({ nationality: "PE", passportNumber: "", phone: "987654321" }));
  assert.ok(result.errors.passportNumber);
  assert.ok(result.errors.phone);
});

test("registro rechaza nacionalidad inexistente", async () => {
  const { validations } = await loadValidations();
  const result = validations.validateRegisterForm(baseForm({ nationality: "XX", passportNumber: "AB12345", phone: "+5491112345678" }));
  assert.ok(result.errors.nationality);
});

// ---------- completitud de perfil ----------

test("perfil internacional completo sin RUT; incompleto sin pasaporte", async () => {
  const { profileCompletion: pc } = await loadProfileCompletion();
  const intl = {
    id: "u1", full_name: "X", phone: "+5491112345678", rut: null,
    nationality: "AR", document_type: "passport", passport_number: "AA1234567", document_issuing_country: "AR",
  };
  assert.deepEqual(pc.getMissingRequiredProfileFields(intl), []);
  assert.equal(pc.getProfileCompletionState(intl), "profile_complete");
  assert.equal(pc.getProfileCompletionState({ ...intl, verified_at: "2026-01-01" }), "profile_verified");

  const noPassport = { ...intl, passport_number: null };
  assert.deepEqual(pc.getMissingRequiredProfileFields(noPassport), ["passport_number"]);
  const noCountry = { ...intl, document_issuing_country: null };
  assert.deepEqual(pc.getMissingRequiredProfileFields(noCountry), ["passport_number"]);
});

test("perfil antiguo con RUT sigue completo; sin RUT sigue incompleto", async () => {
  const { profileCompletion: pc } = await loadProfileCompletion();
  const legacy = { id: "u2", full_name: "X", rut: "17684316-0", phone: "+56912345678" };
  assert.equal(pc.isProfileReadyForSensitiveActions(legacy), true);
  assert.deepEqual(pc.getMissingRequiredProfileFields({ ...legacy, rut: "" }), ["rut"]);
});

test("validación de completitud: flujo previo sin nacionalidad y flujo pasaporte", async () => {
  const { profileCompletion: pc } = await loadProfileCompletion();
  const rut = await syntheticRut("20345678");
  const legacy = pc.validateProfileCompletionData({ full_name: "X", rut, phone: "912345678" });
  assert.equal(legacy.valid, true, JSON.stringify(legacy.errors));
  assert.equal(legacy.normalized.document_type, "rut");
  assert.equal(legacy.normalized.nationality, null);

  const intl = pc.validateProfileCompletionData({
    full_name: "X", nationality: "BR", passport_number: "fz 123456", phone: "+55 11 91234 5678",
  });
  assert.equal(intl.valid, true, JSON.stringify(intl.errors));
  assert.equal(intl.normalized.passport_number, "FZ123456");
  assert.equal(intl.normalized.document_issuing_country, "BR");
  assert.equal(intl.normalized.rut, "");

  const badIntl = pc.validateProfileCompletionData({ full_name: "X", nationality: "BR", passport_number: "", phone: "11 9123" });
  assert.ok(badIntl.errors.passport_number);
  assert.ok(badIntl.errors.phone);
});
