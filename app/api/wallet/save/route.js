// app/api/wallet/save/route.js
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { validateBankData, validateInternationalBankData } from "@/lib/security/bankValidation";
import { isPassportProfile } from "@/lib/identity";
import {
  ACCOUNT_SCOPES,
  PAYOUT_REVIEW_STATUSES,
} from "@/lib/payouts/sellerPayoutEligibility";
import { rateLimitByRequest } from "@/lib/security/rateLimit";
import { logAuditEvent, AUDIT_EVENTS } from "@/lib/security/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url) throw new Error("Missing env: NEXT_PUBLIC_SUPABASE_URL");
  if (!serviceKey) throw new Error("Missing env: SUPABASE_SERVICE_ROLE_KEY");
  return createClient(url, serviceKey, { auth: { persistSession: false } });
}

// Campos que, si cambian, exigen nueva revisión de una cuenta internacional.
const INTERNATIONAL_REVIEW_FIELDS = [
  "bank_country",
  "bank_name",
  "account_type",
  "account_number",
  "swift_bic",
  "iban",
  "currency",
  "bank_local_code",
  "holder_name",
  "holder_document_number",
];

function sameText(a, b) {
  return String(a ?? "").trim() === String(b ?? "").trim();
}

async function saveInternationalAccount({ supabase, user, profile, body }) {
  const validation = validateInternationalBankData(body || {});
  if (!validation.valid) {
    return NextResponse.json(
      { error: "Datos bancarios inválidos.", details: validation.errors },
      { status: 400 }
    );
  }

  // Titular y documento SIEMPRE desde el perfil (no desde el body).
  const holder_name = String(profile?.full_name || "").trim();
  const holder_document_number = String(profile?.passport_number || "").trim();

  if (!holder_name || !holder_document_number || !profile?.document_issuing_country) {
    return NextResponse.json(
      {
        error:
          "Tu cuenta no tiene nombre o pasaporte registrado. Completa tus datos en 'Mis datos' antes de configurar Wallet.",
      },
      { status: 400 }
    );
  }

  const { data: existing, error: existingErr } = await supabase
    .from("payout_accounts")
    .select("*")
    .eq("user_id", user.id)
    .maybeSingle();

  if (existingErr && existingErr.code !== "PGRST116") {
    console.error("[wallet/save] load existing", existingErr.code);
    return NextResponse.json({ error: "No se pudo guardar Wallet." }, { status: 500 });
  }

  const data = validation.normalized;
  const now = new Date().toISOString();
  const payload = {
    user_id: user.id,
    holder_name,
    holder_rut: null,
    holder_document_type: "passport",
    holder_document_number,
    bank_country: data.bank_country,
    bank_name: data.bank_name,
    account_type: data.account_type,
    account_number: data.account_number,
    swift_bic: data.swift_bic,
    iban: data.iban,
    currency: data.currency,
    bank_local_code: data.bank_local_code,
    transfer_email: data.transfer_email,
    transfer_phone: data.transfer_phone,
    account_scope: ACCOUNT_SCOPES.INTERNATIONAL,
    created_at: existing?.created_at || now,
    updated_at: now,
  };

  // Una cuenta aprobada solo conserva la aprobación si no cambió nada relevante.
  const unchanged =
    existing &&
    existing.account_scope === ACCOUNT_SCOPES.INTERNATIONAL &&
    INTERNATIONAL_REVIEW_FIELDS.every((field) => sameText(existing[field], payload[field]));

  if (unchanged && existing.payout_review_status === PAYOUT_REVIEW_STATUSES.APPROVED) {
    payload.payout_review_status = PAYOUT_REVIEW_STATUSES.APPROVED;
  } else {
    payload.payout_review_status = PAYOUT_REVIEW_STATUSES.PENDING;
    payload.reviewed_at = null;
    payload.reviewed_by = null;
  }

  const { data: saved, error } = await supabase
    .from("payout_accounts")
    .upsert(payload, { onConflict: "user_id" })
    .select("*")
    .single();

  if (error) {
    console.error("[wallet/save] international upsert", error.code);
    const missingColumns = error.code === "42703" || error.code === "PGRST204";
    return NextResponse.json(
      {
        error: missingColumns
          ? "Las cuentas internacionales aún no están habilitadas. Intenta más tarde."
          : "No se pudo guardar Wallet.",
      },
      { status: missingColumns ? 503 : 500 }
    );
  }

  await logAuditEvent({
    eventType: AUDIT_EVENTS.WALLET_SAVED,
    userId: user.id,
    metadata: {
      account_scope: ACCOUNT_SCOPES.INTERNATIONAL,
      bank_country: data.bank_country,
      payout_review_status: payload.payout_review_status,
    },
  });

  return NextResponse.json({ ok: true, payout_account: saved }, { status: 200 });
}

export async function POST(req) {
  try {
    const supabase = getSupabaseAdmin();

    const authHeader = req.headers.get("authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!token) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

    const { data: uData, error: uErr } = await supabase.auth.getUser(token);
    if (uErr || !uData?.user) {
      return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
    }
    const user = uData.user;

    // Rate limiting: máximo 5 cambios de cuenta bancaria por hora
    const rate = rateLimitByRequest(req, {
      bucket: `wallet-save:${user.id}`,
      limit: 5,
      windowMs: 60 * 60 * 1000,
    });
    if (!rate.ok) {
      return NextResponse.json(
        { error: "Demasiados cambios de cuenta. Intenta en una hora." },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));

    // ✅ Fuente real: profiles. Perfil con pasaporte => cuenta internacional.
    const { data: prof } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .maybeSingle();

    if (isPassportProfile(prof)) {
      return await saveInternationalAccount({ supabase, user, profile: prof, body });
    }

    const bank_name = (body?.bank_name || "").trim();
    const account_type = (body?.account_type || "").trim();
    const account_number = (body?.account_number || "").trim();
    const transfer_email = (body?.transfer_email || "").trim().toLowerCase() || null;
    const transfer_phone = (body?.transfer_phone || "").trim() || null;

    if (!bank_name || !account_type || !account_number) {
      return NextResponse.json(
        { error: "Faltan datos obligatorios (banco, tipo, número de cuenta)." },
        { status: 400 }
      );
    }

    // Validación estricta de datos bancarios
    const bankValidation = validateBankData({ bank_name, account_type, account_number, transfer_email, transfer_phone });
    if (!bankValidation.valid) {
      return NextResponse.json(
        { error: "Datos bancarios inválidos.", details: bankValidation.errors },
        { status: 400 }
      );
    }

    const normalizedBankData = bankValidation.normalized;

    // Flujo nacional: titular SIEMPRE desde profiles. user_metadata es editable
    // por el usuario (auth.updateUser) y no se usa como fuente del titular.
    const holder_name = String(prof?.full_name || "").trim();
    const holder_rut = String(prof?.rut || "").trim();

    if (!holder_name || !holder_rut) {
      return NextResponse.json(
        {
          error:
            "Tu cuenta no tiene Nombre/RUT. Completa tu RUT en 'Mis datos' o solicita cambio por ticket antes de configurar Wallet.",
        },
        { status: 400 }
      );
    }

    const now = new Date().toISOString();

    // ✅ Forzamos timestamps para que el resumen muestre la hora real del último update
    const payload = {
      user_id: user.id,
      holder_name,
      holder_rut,
      bank_name: normalizedBankData.bank_name,
      account_type: normalizedBankData.account_type,
      account_number: normalizedBankData.account_number,
      transfer_email: normalizedBankData.transfer_email,
      transfer_phone: normalizedBankData.transfer_phone,
      created_at: now, // safe: en upsert se ignora si ya existe o si la tabla maneja defaults
      updated_at: now,
    };

    const { data, error } = await supabase
      .from("payout_accounts")
      .upsert(payload, { onConflict: "user_id" })
      .select("*")
      .single();

    if (error) {
      return NextResponse.json({ error: "DB error", details: error.message }, { status: 500 });
    }

    await logAuditEvent({
      eventType: AUDIT_EVENTS.WALLET_SAVED,
      userId: user.id,
      metadata: {
        bank_name: normalizedBankData.bank_name,
        account_type: normalizedBankData.account_type,
      },
    });

    return NextResponse.json({ ok: true, payout_account: data }, { status: 200 });
  } catch (e) {
    return NextResponse.json(
      { error: "Server error", details: e?.message || String(e) },
      { status: 500 }
    );
  }
}
