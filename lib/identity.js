// lib/identity.js
// Identidad de usuarios nacionales e internacionales (sin dependencias).
// - Nacionalidad: ISO 3166-1 alfa-2.
// - Chile => RUT. Otra nacionalidad => pasaporte.
// Validar formato NO equivale a verificar identidad.

export const CHILE_COUNTRY_CODE = "CL";

export const DOCUMENT_TYPES = Object.freeze({
  RUT: "rut",
  PASSPORT: "passport",
});

// ISO 3166-1 alfa-2 (excluye territorios sin población permanente: AQ, BV, HM, UM).
export const COUNTRY_CODES = Object.freeze([
  "AD", "AE", "AF", "AG", "AI", "AL", "AM", "AO", "AR", "AS", "AT", "AU", "AW", "AX", "AZ",
  "BA", "BB", "BD", "BE", "BF", "BG", "BH", "BI", "BJ", "BL", "BM", "BN", "BO", "BQ", "BR",
  "BS", "BT", "BW", "BY", "BZ", "CA", "CC", "CD", "CF", "CG", "CH", "CI", "CK", "CL", "CM",
  "CN", "CO", "CR", "CU", "CV", "CW", "CX", "CY", "CZ", "DE", "DJ", "DK", "DM", "DO", "DZ",
  "EC", "EE", "EG", "EH", "ER", "ES", "ET", "FI", "FJ", "FK", "FM", "FO", "FR", "GA", "GB",
  "GD", "GE", "GF", "GG", "GH", "GI", "GL", "GM", "GN", "GP", "GQ", "GR", "GS", "GT", "GU",
  "GW", "GY", "HK", "HN", "HR", "HT", "HU", "ID", "IE", "IL", "IM", "IN", "IO", "IQ", "IR",
  "IS", "IT", "JE", "JM", "JO", "JP", "KE", "KG", "KH", "KI", "KM", "KN", "KP", "KR", "KW",
  "KY", "KZ", "LA", "LB", "LC", "LI", "LK", "LR", "LS", "LT", "LU", "LV", "LY", "MA", "MC",
  "MD", "ME", "MF", "MG", "MH", "MK", "ML", "MM", "MN", "MO", "MP", "MQ", "MR", "MS", "MT",
  "MU", "MV", "MW", "MX", "MY", "MZ", "NA", "NC", "NE", "NF", "NG", "NI", "NL", "NO", "NP",
  "NR", "NU", "NZ", "OM", "PA", "PE", "PF", "PG", "PH", "PK", "PL", "PM", "PN", "PR", "PS",
  "PT", "PW", "PY", "QA", "RE", "RO", "RS", "RU", "RW", "SA", "SB", "SC", "SD", "SE", "SG",
  "SH", "SI", "SJ", "SK", "SL", "SM", "SN", "SO", "SR", "SS", "ST", "SV", "SX", "SY", "SZ",
  "TC", "TD", "TF", "TG", "TH", "TJ", "TK", "TL", "TM", "TN", "TO", "TR", "TT", "TV", "TW",
  "TZ", "UA", "UG", "US", "UY", "UZ", "VA", "VC", "VE", "VG", "VI", "VN", "VU", "WF", "WS",
  "YE", "YT", "ZA", "ZM", "ZW",
]);

const COUNTRY_CODE_SET = new Set(COUNTRY_CODES);

export function normalizeCountryCode(input = "") {
  return String(input || "").trim().toUpperCase();
}

export function isValidCountryCode(input = "") {
  return COUNTRY_CODE_SET.has(normalizeCountryCode(input));
}

export function getCountryName(code = "", locale = "es") {
  const normalized = normalizeCountryCode(code);
  if (!normalized) return "";
  try {
    const names = new Intl.DisplayNames([locale], { type: "region" });
    return names.of(normalized) || normalized;
  } catch {
    return normalized;
  }
}

/** Opciones para selector de país, ordenadas alfabéticamente por nombre. */
export function getCountryOptions(locale = "es") {
  return COUNTRY_CODES.map((code) => ({ code, name: getCountryName(code, locale) })).sort(
    (a, b) => a.name.localeCompare(b.name, locale)
  );
}

/** Chile usa RUT; cualquier otra nacionalidad usa pasaporte. */
export function documentTypeForNationality(nationality = "") {
  return normalizeCountryCode(nationality) === CHILE_COUNTRY_CODE
    ? DOCUMENT_TYPES.RUT
    : DOCUMENT_TYPES.PASSPORT;
}

// ============================================
// PASAPORTE
// ============================================

export const PASSPORT_MIN_LEN = 5;
export const PASSPORT_MAX_LEN = 20;

/** "ab 123-456" => "AB123456". Solo conserva A-Z y 0-9. */
export function normalizePassport(input = "") {
  return String(input || "")
    .toUpperCase()
    .replace(/[\s.\-/]/g, "");
}

/**
 * Formato razonable, sin imponer un patrón de país:
 * 5–20 caracteres alfanuméricos, con al menos un dígito
 * y sin un único carácter repetido.
 */
export function isValidPassportFormat(input = "") {
  const value = normalizePassport(input);
  if (value.length < PASSPORT_MIN_LEN || value.length > PASSPORT_MAX_LEN) return false;
  if (!/^[A-Z0-9]+$/.test(value)) return false;
  if (!/\d/.test(value)) return false;
  if (/^(.)\1+$/.test(value)) return false;
  return true;
}

export function validatePassport(input = "") {
  const normalized = normalizePassport(input);
  if (!normalized) {
    return { valid: false, normalized, error: "Debes ingresar tu número de pasaporte." };
  }
  if (!isValidPassportFormat(normalized)) {
    return {
      valid: false,
      normalized,
      error: `Pasaporte inválido. Usa solo letras y números (${PASSPORT_MIN_LEN} a ${PASSPORT_MAX_LEN} caracteres).`,
    };
  }
  return { valid: true, normalized, error: null };
}

// ============================================
// TELÉFONO INTERNACIONAL (E.164)
// ============================================

/**
 * Normaliza a E.164: "+<código país><número>", 8 a 15 dígitos.
 * Acepta "+44 20 7946 0958", "0044 20 7946 0958", "+1 (415) 555-0100".
 * Exige código de país explícito (+ o 00).
 */
export function normalizePhoneInternational(input = "") {
  let clean = String(input || "").trim().replace(/[\s().\-]/g, "");
  if (!clean) return "";

  if (clean.startsWith("00")) clean = `+${clean.slice(2)}`;
  if (!clean.startsWith("+")) return "";

  const digits = clean.slice(1);
  if (!/^[1-9]\d{7,14}$/.test(digits)) return "";

  return `+${digits}`;
}

export function isValidPhoneInternational(input = "") {
  return Boolean(normalizePhoneInternational(input));
}

// ============================================
// PERFIL
// ============================================

function hasText(value) {
  return Boolean(String(value ?? "").trim());
}

/**
 * Tipo de documento efectivo del perfil.
 * Perfiles antiguos (sin document_type) siguen en el flujo RUT.
 */
export function getProfileDocumentType(profile) {
  const declared = String(profile?.document_type || "").trim().toLowerCase();
  if (declared === DOCUMENT_TYPES.PASSPORT) return DOCUMENT_TYPES.PASSPORT;
  if (declared === DOCUMENT_TYPES.RUT) return DOCUMENT_TYPES.RUT;
  if (!hasText(profile?.rut) && hasText(profile?.passport_number)) return DOCUMENT_TYPES.PASSPORT;
  return DOCUMENT_TYPES.RUT;
}

export function isPassportProfile(profile) {
  return getProfileDocumentType(profile) === DOCUMENT_TYPES.PASSPORT;
}

/** true si el perfil ya tiene un documento registrado (RUT o pasaporte). */
export function profileHasDocument(profile) {
  return hasText(profile?.rut) || hasText(profile?.passport_number);
}

/** Enmascara un identificador dejando visibles los últimos 3 caracteres. */
export function maskIdentifier(value = "", visible = 3) {
  const s = String(value || "").trim();
  if (!s) return "";
  if (s.length <= visible) return "*".repeat(s.length);
  return `${"*".repeat(s.length - visible)}${s.slice(-visible)}`;
}
