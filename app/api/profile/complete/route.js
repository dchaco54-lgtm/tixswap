import { NextResponse } from "next/server";
import { createRouteHandlerClient } from "@supabase/auth-helpers-nextjs";
import { cookies } from "next/headers";

import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { validateProfileCompletionData } from "@/lib/profileCompletion";
import { normalizeRut } from "@/lib/validations";
import {
  DOCUMENT_TYPES,
  getProfileDocumentType,
  profileHasDocument,
} from "@/lib/identity";
import {
  buildProfileGatePayload,
  syncProfileFromAuthUser,
} from "@/lib/profileCompletionServer";

export const dynamic = "force-dynamic";

const IDENTITY_LOCKED_MESSAGE =
  "Tu documento ya está registrado. Para cambiarlo, solicita el cambio a soporte.";

function isUniqueViolation(error) {
  return error?.code === "23505";
}

// Columna inexistente (migración internacional aún no aplicada).
function isMissingColumnError(error) {
  return error?.code === "42703" || error?.code === "PGRST204";
}

function sameValue(a, b) {
  return String(a ?? "").trim().toUpperCase() === String(b ?? "").trim().toUpperCase();
}

/**
 * Nacionalidad y documento de una cuenta existente no se modifican desde aquí:
 * solo se completan si están vacíos. Los cambios van por soporte.
 */
function getIdentityLockError(existing, normalized) {
  if (!existing || !profileHasDocument(existing)) return null;

  const existingType = getProfileDocumentType(existing);
  if (existingType !== normalized.document_type) return IDENTITY_LOCKED_MESSAGE;

  if (existingType === DOCUMENT_TYPES.PASSPORT) {
    if (!sameValue(existing.passport_number, normalized.passport_number)) return IDENTITY_LOCKED_MESSAGE;
    if (
      existing.document_issuing_country &&
      !sameValue(existing.document_issuing_country, normalized.document_issuing_country)
    ) {
      return IDENTITY_LOCKED_MESSAGE;
    }
  } else if (!sameValue(normalizeRut(existing.rut || "") || existing.rut, normalized.rut)) {
    return IDENTITY_LOCKED_MESSAGE;
  }

  if (
    existing.nationality &&
    normalized.nationality &&
    !sameValue(existing.nationality, normalized.nationality)
  ) {
    return IDENTITY_LOCKED_MESSAGE;
  }

  return null;
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const validation = validateProfileCompletionData(body);

    if (!validation.valid) {
      return NextResponse.json(
        {
          error: "VALIDATION_ERROR",
          errors: validation.errors,
        },
        { status: 400 }
      );
    }

    const supabase = createRouteHandlerClient({ cookies });
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const admin = supabaseAdmin();
    const existing = await syncProfileFromAuthUser(admin, user);
    const normalized = validation.normalized;
    const isPassport = normalized.document_type === DOCUMENT_TYPES.PASSPORT;

    const lockError = getIdentityLockError(existing, normalized);
    if (lockError) {
      return NextResponse.json(
        {
          error: "IDENTITY_LOCKED",
          errors: { [isPassport ? "passport_number" : "rut"]: lockError },
        },
        { status: 409 }
      );
    }

    // Duplicados (pre-chequeo amigable; la garantía real es el índice único).
    const duplicateQuery = isPassport
      ? admin
          .from("profiles")
          .select("id")
          .eq("passport_number", normalized.passport_number)
          .eq("document_issuing_country", normalized.document_issuing_country)
      : admin.from("profiles").select("id").eq("rut", normalized.rut);

    const { data: duplicate, error: duplicateError } = await duplicateQuery
      .neq("id", user.id)
      .limit(1)
      .maybeSingle();

    if (duplicateError && duplicateError.code !== "PGRST116") {
      throw duplicateError;
    }

    const duplicateResponse = () =>
      NextResponse.json(
        isPassport
          ? {
              error: "PASSPORT_ALREADY_REGISTERED",
              errors: {
                passport_number: "Ese pasaporte ya está registrado en otra cuenta.",
              },
            }
          : {
              error: "RUT_ALREADY_REGISTERED",
              errors: {
                rut: "Ese RUT ya está registrado en otra cuenta.",
              },
            },
        { status: 409 }
      );

    if (duplicate?.id) {
      return duplicateResponse();
    }

    const now = new Date().toISOString();
    const basePayload = {
      full_name: normalized.full_name,
      phone: normalized.phone,
      email: user.email || null,
      email_confirmed: Boolean(user?.email_confirmed_at || user?.confirmed_at),
      onboarding_completed: true,
      onboarding_done: true,
      onboarding_completed_at: now,
      onboarding_dismissed_at: null,
    };

    const identityPayload = isPassport
      ? {
          nationality: normalized.nationality,
          document_type: DOCUMENT_TYPES.PASSPORT,
          passport_number: normalized.passport_number,
          document_issuing_country: normalized.document_issuing_country,
        }
      : {
          document_type: DOCUMENT_TYPES.RUT,
          ...(normalized.nationality ? { nationality: normalized.nationality } : {}),
        };

    const runUpdate = (payload) =>
      admin
        .from("profiles")
        .update(payload)
        .eq("id", user.id)
        .select("*")
        .single();

    const payload = isPassport
      ? { ...basePayload, ...identityPayload }
      : { ...basePayload, rut: normalized.rut, ...identityPayload };

    let { data: profile, error: updateError } = await runUpdate(payload);

    // Flujo RUT: compatible si la migración internacional aún no existe.
    if (updateError && !isPassport && isMissingColumnError(updateError)) {
      ({ data: profile, error: updateError } = await runUpdate({
        ...basePayload,
        rut: normalized.rut,
      }));
    }

    if (updateError && isUniqueViolation(updateError)) {
      return duplicateResponse();
    }

    if (updateError && isPassport && isMissingColumnError(updateError)) {
      return NextResponse.json(
        { error: "El registro con pasaporte aún no está habilitado. Intenta más tarde." },
        { status: 503 }
      );
    }

    if (updateError) {
      throw updateError;
    }

    return NextResponse.json({
      profile,
      ...buildProfileGatePayload(profile),
    });
  } catch (error) {
    console.error("[Profile Complete][POST]", error);
    return NextResponse.json(
      { error: "No se pudieron guardar los datos." },
      { status: 500 }
    );
  }
}
