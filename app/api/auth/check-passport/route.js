import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { rateLimitByRequest } from "@/lib/security/rateLimit";
import {
  isValidCountryCode,
  isValidPassportFormat,
  normalizeCountryCode,
  normalizePassport,
} from "@/lib/identity";

// Pre-chequeo amigable de duplicados. La garantía real es el índice único
// (document_issuing_country, passport_number) aplicado por handle_new_user().
export async function POST(request) {
  try {
    const rate = rateLimitByRequest(request, {
      bucket: "auth-check-passport",
      limit: 20,
      windowMs: 5 * 60 * 1000,
    });

    if (!rate.ok) {
      return NextResponse.json(
        { error: "Demasiadas solicitudes. Intenta nuevamente en unos minutos." },
        { status: 429 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const passportNumber = normalizePassport(body?.passport_number || "");
    const issuingCountry = normalizeCountryCode(body?.issuing_country || "");

    if (!isValidPassportFormat(passportNumber) || !isValidCountryCode(issuingCountry)) {
      return NextResponse.json({ error: "Pasaporte o país emisor inválido" }, { status: 400 });
    }

    const supabase = supabaseAdmin();
    const { data, error } = await supabase
      .from("profiles")
      .select("id")
      .eq("passport_number", passportNumber)
      .eq("document_issuing_country", issuingCountry)
      .limit(1)
      .maybeSingle();

    if (error && error.code !== "PGRST116") {
      throw error;
    }

    return NextResponse.json({ exists: Boolean(data?.id) });
  } catch (err) {
    console.error("[auth/check-passport]", err?.code || err?.message || err);
    return NextResponse.json({ error: "Error validando pasaporte" }, { status: 500 });
  }
}
