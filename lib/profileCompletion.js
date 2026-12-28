import {
  CHILE_COUNTRY_CODE,
  DOCUMENT_TYPES,
  documentTypeForNationality,
  getProfileDocumentType,
  isValidCountryCode,
  isValidPhoneInternational,
  normalizeCountryCode,
  normalizePhoneInternational,
  validatePassport,
} from "@/lib/identity";
import {
  isSuspiciousRut,
  isValidPhoneCL,
  isValidRut,
  normalizePhoneCL,
  normalizeRut,
} from "@/lib/validations";

export const PROFILE_COMPLETION_COPY = {
  title: "Para continuar de forma segura",
  message:
    "Para comprar, vender y participar de forma segura en TixSwap, necesitamos validar algunos datos de tu cuenta.",
  helper: "Esto nos ayuda a proteger a compradores y vendedores.",
  cta: "Completar datos",
};

export const REQUIRED_PROFILE_FIELDS = [
  { key: "full_name", label: "Nombre completo" },
  { key: "rut", label: "RUT" },
  { key: "passport_number", label: "Número de pasaporte" },
  { key: "phone", label: "Teléfono" },
];

function hasText(value) {
  return Boolean(String(value ?? "").trim());
}

export function getMissingRequiredProfileFields(profile) {
  const missing = [];

  if (!hasText(profile?.full_name)) missing.push("full_name");
  if (getProfileDocumentType(profile) === DOCUMENT_TYPES.PASSPORT) {
    // Perfil internacional: pasaporte + país emisor, sin exigir RUT.
    if (!hasText(profile?.passport_number) || !hasText(profile?.document_issuing_country)) {
      missing.push("passport_number");
    }
  } else if (!hasText(profile?.rut)) {
    missing.push("rut");
  }
  if (!hasText(profile?.phone)) missing.push("phone");

  return missing;
}

export function isProfileReadyForSensitiveActions(profile) {
  return getMissingRequiredProfileFields(profile).length === 0;
}

export function getProfileCompletionState(profile) {
  if (!profile?.id) return "auth_user_created";
  if (!isProfileReadyForSensitiveActions(profile)) return "profile_incomplete";
  if (profile?.verified_at) return "profile_verified";
  return "profile_complete";
}

/**
 * Sin nacionalidad declarada se mantiene el flujo previo (RUT + celular chileno).
 */
export function normalizeProfileCompletionData(input = {}) {
  const nationality = normalizeCountryCode(input.nationality || "");
  const documentType = nationality
    ? documentTypeForNationality(nationality)
    : DOCUMENT_TYPES.RUT;
  const isPassport = documentType === DOCUMENT_TYPES.PASSPORT;

  return {
    full_name: String(input.full_name || input.fullName || "").trim(),
    nationality: nationality || null,
    document_type: documentType,
    rut: isPassport ? "" : normalizeRut(input.rut || ""),
    passport_number: isPassport
      ? validatePassport(input.passport_number || input.passportNumber || "").normalized
      : "",
    document_issuing_country: isPassport ? nationality : null,
    phone: isPassport
      ? normalizePhoneInternational(input.phone || "")
      : normalizePhoneCL(input.phone || ""),
  };
}

export function validateProfileCompletionData(input = {}) {
  const normalized = normalizeProfileCompletionData(input);
  const isPassport = normalized.document_type === DOCUMENT_TYPES.PASSPORT;
  const errors = {};

  if (!normalized.full_name) {
    errors.full_name = "Debes ingresar tu nombre completo.";
  }

  if (normalized.nationality && !isValidCountryCode(normalized.nationality)) {
    errors.nationality = "Selecciona una nacionalidad válida.";
  }

  if (isPassport) {
    const passport = validatePassport(normalized.passport_number);
    if (!passport.valid) errors.passport_number = passport.error;
  } else if (!normalized.rut) {
    errors.rut = "Debes ingresar tu RUT.";
  } else if (!isValidRut(normalized.rut)) {
    errors.rut = "RUT inválido. Revisa el formato y dígito verificador.";
  } else if (isSuspiciousRut(normalized.rut)) {
    errors.rut = "Ese RUT no pasó la validación de seguridad.";
  }

  if (!normalized.phone) {
    errors.phone = isPassport
      ? "Teléfono inválido. Incluye el código de país: +54 9 11 1234 5678."
      : "Debes ingresar tu teléfono.";
  } else if (isPassport && !isValidPhoneInternational(normalized.phone)) {
    errors.phone = "Teléfono inválido. Incluye el código de país: +54 9 11 1234 5678.";
  } else if (!isPassport && !isValidPhoneCL(normalized.phone)) {
    errors.phone = "Teléfono inválido. Usa un celular chileno: +56 9XXXXXXXX.";
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized,
  };
}

export { CHILE_COUNTRY_CODE };
