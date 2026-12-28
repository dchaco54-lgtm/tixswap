import { NextResponse } from "next/server";
import { getUserFromBearer, isAdminUser } from "@/lib/support/auth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { logAuditEvent, AUDIT_EVENTS } from "@/lib/security/audit";
import { PAYOUT_REVIEW_STATUSES } from "@/lib/payouts/sellerPayoutEligibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVIEW_STATUSES = new Set(Object.values(PAYOUT_REVIEW_STATUSES));

async function requireAdmin(request) {
  const admin = supabaseAdmin();
  const { user, error } = await getUserFromBearer(request, admin);
  if (error || !user) {
    return { error: NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 }) };
  }

  const adminCheck = await isAdminUser(admin, user);
  if (!adminCheck.ok) {
    return { error: NextResponse.json({ error: "FORBIDDEN" }, { status: 403 }) };
  }

  return { admin, user };
}

/**
 * GET /api/admin/payout-accounts?user_id=<uuid>
 * Datos bancarios completos: solo personal autorizado, para operar la liquidación.
 */
export async function GET(request) {
  try {
    const auth = await requireAdmin(request);
    if (auth.error) return auth.error;

    const userId = new URL(request.url).searchParams.get("user_id") || "";
    if (!UUID_RE.test(userId)) {
      return NextResponse.json({ error: "user_id inválido" }, { status: 400 });
    }

    const { data, error } = await auth.admin
      .from("payout_accounts")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle();

    if (error && error.code !== "PGRST116") {
      console.error("[admin/payout-accounts][GET]", error.code);
      return NextResponse.json({ error: "No se pudo cargar la cuenta." }, { status: 500 });
    }

    return NextResponse.json({ payout_account: data || null });
  } catch (err) {
    console.error("[admin/payout-accounts][GET]", err?.message || err);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}

/**
 * POST /api/admin/payout-accounts
 * Body: { user_id, payout_review_status: approved | pending_review | rejected }
 * Aprobar = soporte confirmó que puede liquidar manualmente a esta cuenta.
 * Rechazar pausa las publicaciones activas del vendedor (no podrían liquidarse).
 */
export async function POST(request) {
  try {
    const auth = await requireAdmin(request);
    if (auth.error) return auth.error;

    const body = await request.json().catch(() => ({}));
    const userId = String(body?.user_id || "");
    const status = String(body?.payout_review_status || "").toLowerCase();

    if (!UUID_RE.test(userId) || !REVIEW_STATUSES.has(status)) {
      return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
    }

    const { data: account, error: accErr } = await auth.admin
      .from("payout_accounts")
      .select("user_id, account_scope, payout_review_status")
      .eq("user_id", userId)
      .maybeSingle();

    if (accErr && accErr.code !== "PGRST116") {
      console.error("[admin/payout-accounts][POST] load", accErr.code);
      return NextResponse.json({ error: "No se pudo cargar la cuenta." }, { status: 500 });
    }

    if (!account) {
      return NextResponse.json({ error: "El usuario no tiene cuenta configurada." }, { status: 404 });
    }

    const { data: updated, error: upErr } = await auth.admin
      .from("payout_accounts")
      .update({
        payout_review_status: status,
        reviewed_at: new Date().toISOString(),
        reviewed_by: auth.user.id,
      })
      .eq("user_id", userId)
      .select("*")
      .single();

    if (upErr) {
      console.error("[admin/payout-accounts][POST] update", upErr.code);
      return NextResponse.json({ error: "No se pudo actualizar la revisión." }, { status: 500 });
    }

    let pausedTickets = 0;
    if (status !== PAYOUT_REVIEW_STATUSES.APPROVED && account.account_scope === "international") {
      const { data: paused, error: pauseErr } = await auth.admin
        .from("tickets")
        .update({ status: "paused" })
        .eq("seller_id", userId)
        .in("status", ["active", "available"])
        .select("id");

      if (pauseErr) {
        console.error("[admin/payout-accounts][POST] pause", pauseErr.code);
      } else {
        pausedTickets = (paused || []).length;
      }
    }

    await logAuditEvent({
      eventType: AUDIT_EVENTS.ADMIN_PAYOUT_REVIEW,
      userId: auth.user.id,
      metadata: {
        seller_id: userId,
        from: account.payout_review_status || null,
        to: status,
        paused_tickets: pausedTickets,
      },
    });

    return NextResponse.json({ ok: true, payout_account: updated, paused_tickets: pausedTickets });
  } catch (err) {
    console.error("[admin/payout-accounts][POST]", err?.message || err);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
