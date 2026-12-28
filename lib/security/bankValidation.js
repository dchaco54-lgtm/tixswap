// Bancos habilitados para transferencias en Chile (listado regulatorio SBIF/CMF)
export const VALID_BANKS = new Set([
  'Banco de Chile',
  'BancoEstado',
  'Santander Chile',
  'Scotiabank Chile',
  'BICE',
  'Itaú Chile',
  'Banco Falabella',
  'Banco Security',
  'Banco Ripley',
  'Banco Consorcio',
  'Coopeuch',
  'Prepago Los Héroes',
  'Tenpo',
  'Mercado Pago',
  'Global66',
  'Bci',
  'HSBC Chile',
  'Deutsche Bank Chile',
  'Banco BTG Pactual Chile',
  'Banco Internacional',
  'Banco Paris',
  'Banco Crédit Agricole',
]);

export const VALID_ACCOUNT_TYPES = new Set([
  'Cuenta Corriente',
  'Cuenta Vista',
  'Cuenta RUT',
  'Cuenta Digital',
  'Cuenta de Ahorro',
  'Cuenta Bancaria para Estudiante',
  'Chequera Electrónica',
]);

// account_number: solo dígitos, 4-20 caracteres
const ACCOUNT_NUMBER_RE = /^\d{4,20}$/;

function normalizeKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function findCanonicalValue(validSet, value) {
  const key = normalizeKey(value);
  if (!key) return "";

  for (const item of validSet) {
    if (normalizeKey(item) === key) return item;
  }

  return "";
}

function normalizeBankName(value) {
  const aliases = { "santander": "Santander Chile", "banco santander": "Santander Chile" };
  return findCanonicalValue(VALID_BANKS, value) || aliases[normalizeKey(value)] || String(value || "").trim();
}

function normalizeAccountType(value) {
  const raw = String(value || "").trim();
  const canonical = findCanonicalValue(VALID_ACCOUNT_TYPES, raw);
  if (canonical) return canonical;

  const aliasMap = new Map([
    ["cuentarut", "Cuenta RUT"],
    ["cuenta rut", "Cuenta RUT"],
    ["cuenta corriente", "Cuenta Corriente"],
    ["cuenta vista", "Cuenta Vista"],
    ["cuenta digital (mach/tenpo/otro)", "Cuenta Digital"],
    ["cuenta digital", "Cuenta Digital"],
  ]);

  return aliasMap.get(normalizeKey(raw)) || raw;
}

export function validateBankData({ bank_name, account_type, account_number, transfer_email, transfer_phone }) {
  const normalized = {
    bank_name: normalizeBankName(bank_name),
    account_type: normalizeAccountType(account_type),
    account_number: String(account_number || "").replace(/\s+/g, "").trim(),
    transfer_email: String(transfer_email || "").trim().toLowerCase() || null,
    transfer_phone: String(transfer_phone || "").replace(/\s+/g, "").trim() || null,
  };
  const errors = {};

  if (!normalized.bank_name || !VALID_BANKS.has(normalized.bank_name)) {
    errors.bank_name = 'Banco no reconocido. Revisa el nombre e inténtalo nuevamente.';
  }

  if (!normalized.account_type || !VALID_ACCOUNT_TYPES.has(normalized.account_type)) {
    errors.account_type = 'Tipo de cuenta no válido.';
  }

  if (!normalized.account_number || !ACCOUNT_NUMBER_RE.test(normalized.account_number)) {
    errors.account_number = 'Número de cuenta inválido. Debe contener entre 4 y 20 dígitos.';
  }

  if (normalized.transfer_email) {
    const emailRe = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z0-9]{2,}$/i;
    if (!emailRe.test(normalized.transfer_email)) {
      errors.transfer_email = 'Email de transferencia inválido.';
    }
  }

  if (normalized.transfer_phone) {
    const phoneRe = /^\+?56?9\d{8}$/;
    if (!phoneRe.test(normalized.transfer_phone)) {
      errors.transfer_phone = 'Teléfono de transferencia inválido. Ej: +56912345678';
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized,
  };
}

// ============================================
// CUENTAS INTERNACIONALES (titular con pasaporte)
// ============================================
// Texto libre para banco/tipo/número: no se limita a instituciones chilenas.
// Nunca se piden contraseñas, PIN ni credenciales bancarias.

const COUNTRY_RE = /^[A-Z]{2}$/;
const INTL_ACCOUNT_NUMBER_RE = /^[A-Z0-9]{4,34}$/;
const SWIFT_BIC_RE = /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;
const IBAN_RE = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const LOCAL_CODE_RE = /^[A-Z0-9]{2,34}$/;
const INTL_PHONE_RE = /^\+[1-9]\d{7,14}$/;
const EMAIL_RE = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z0-9]{2,}$/i;
// Sin caracteres de control ni marcado.
const SAFE_TEXT_RE = /^[^\u0000-\u001f\u007f<>]+$/;

function cleanText(value, max = 100) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Identificadores: mayúsculas, sin espacios/guiones/puntos. Conserva ceros iniciales. */
function cleanIdentifier(value) {
  return String(value || "").toUpperCase().replace(/[\s.\-/]/g, "");
}

/** Dígito de control IBAN (ISO 13616, mod 97). */
export function isValidIban(value) {
  const iban = cleanIdentifier(value);
  if (!IBAN_RE.test(iban)) return false;

  const rearranged = `${iban.slice(4)}${iban.slice(0, 4)}`;
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch >= "A" && ch <= "Z" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of code) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder === 1;
}

/**
 * @param {object} input bank_country, bank_name, account_type, account_number,
 *   swift_bic, iban, currency, bank_local_code, transfer_email, transfer_phone
 * SWIFT/BIC es obligatorio cuando la cuenta está fuera de Chile (transferencia internacional).
 */
export function validateInternationalBankData(input = {}) {
  const normalized = {
    bank_country: String(input.bank_country || "").trim().toUpperCase(),
    bank_name: cleanText(input.bank_name, 100),
    account_type: cleanText(input.account_type, 60),
    account_number: cleanIdentifier(input.account_number),
    swift_bic: cleanIdentifier(input.swift_bic) || null,
    iban: cleanIdentifier(input.iban) || null,
    currency: String(input.currency || "").trim().toUpperCase() || null,
    bank_local_code: cleanIdentifier(input.bank_local_code) || null,
    transfer_email: String(input.transfer_email || "").trim().toLowerCase() || null,
    transfer_phone: String(input.transfer_phone || "").replace(/[\s().-]/g, "").trim() || null,
  };
  const errors = {};

  if (!COUNTRY_RE.test(normalized.bank_country)) {
    errors.bank_country = "Selecciona el país de la cuenta bancaria.";
  }

  if (normalized.bank_name.length < 2 || !SAFE_TEXT_RE.test(normalized.bank_name)) {
    errors.bank_name = "Ingresa el nombre del banco.";
  }

  if (normalized.account_type.length < 2 || !SAFE_TEXT_RE.test(normalized.account_type)) {
    errors.account_type = "Ingresa el tipo de cuenta.";
  }

  if (!INTL_ACCOUNT_NUMBER_RE.test(normalized.account_number)) {
    errors.account_number = "Número de cuenta inválido. Usa letras y números (4 a 34 caracteres).";
  }

  const isAbroad = normalized.bank_country && normalized.bank_country !== "CL";
  if (normalized.swift_bic) {
    if (!SWIFT_BIC_RE.test(normalized.swift_bic)) {
      errors.swift_bic = "Código SWIFT/BIC inválido (8 u 11 caracteres).";
    }
  } else if (isAbroad) {
    errors.swift_bic = "Ingresa el código SWIFT/BIC de tu banco.";
  }

  if (normalized.iban && !isValidIban(normalized.iban)) {
    errors.iban = "IBAN inválido. Revisa el número.";
  }

  if (normalized.currency && !CURRENCY_RE.test(normalized.currency)) {
    errors.currency = "Moneda inválida. Usa el código de 3 letras (ej: USD, EUR).";
  }

  if (normalized.bank_local_code && !LOCAL_CODE_RE.test(normalized.bank_local_code)) {
    errors.bank_local_code = "Código bancario local inválido.";
  }

  if (normalized.transfer_email && !EMAIL_RE.test(normalized.transfer_email)) {
    errors.transfer_email = "Email de transferencia inválido.";
  }

  if (normalized.transfer_phone && !INTL_PHONE_RE.test(normalized.transfer_phone)) {
    errors.transfer_phone = "Teléfono inválido. Incluye el código de país: +54911...";
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized,
  };
}
