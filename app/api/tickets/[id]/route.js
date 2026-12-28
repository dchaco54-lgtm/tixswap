import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { cookies } from "next/headers";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { supabaseServiceOptional } from "@/lib/supabaseServiceOptional";
import { isAdminUser } from "@/lib/support/auth";
import { checkSellerCanSell } from "@/lib/payouts/sellerPayoutGateServer";

async function resolveTicketActor(request) {
  const supabaseAuth = createClient(cookies());
  const service = supabaseServiceOptional();
  const authHeader = request.headers.get("authorization") || "";
  let user = null;
  let db = supabaseAuth;
  let isAdmin = false;

  if (authHeader.startsWith("Bearer ") && service) {
    const token = authHeader.slice(7).trim();
    if (token) {
      const { data: authData, error: authErr } = await service.auth.getUser(token);
      if (!authErr && authData?.user) {
        user = authData.user;
        db = service;
        const adminCheck = await isAdminUser(service, user);
        isAdmin = Boolean(adminCheck?.ok);
      }
    }
  }

  if (!user) {
    const {
      data: { user: cookieUser },
      error: cookieErr,
    } = await supabaseAuth.auth.getUser();

    if (cookieErr || !cookieUser) {
      return {
        error: NextResponse.json({ error: "No autenticado" }, { status: 401 }),
      };
    }

    user = cookieUser;
  }

  return { user, db, isAdmin };
}

// PATCH: actualizar status/price/seat/etc (solo si seller_id = user.id)
export async function PATCH(req, { params }) {
  const auth = await resolveTicketActor(req);
  if (auth.error) return auth.error;

  const { user, db, isAdmin } = auth;

  const ticketId = params?.id;
  if (!ticketId) {
    return NextResponse.json({ error: "Falta id" }, { status: 400 });
  }

  const body = await req.json();
  // Solo permitir update de ciertos campos
  const allowed = {};
  if (body.status) allowed.status = body.status;
  if (body.price) allowed.price = body.price;
  if (body.section_label) allowed.section_label = body.section_label;
  if (body.row_label) allowed.row_label = body.row_label;
  if (body.seat_label) allowed.seat_label = body.seat_label;

  // Verificar que el ticket es del usuario
  const { data: ticket, error: ticketError } = await db
    .from("tickets")
    .select("id, seller_id, status")
    .eq("id", ticketId)
    .single();
  if (ticketError || !ticket) {
    return NextResponse.json({ error: "Ticket no encontrado" }, { status: 404 });
  }
  if (!isAdmin && ticket.seller_id !== user.id) {
    return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  }
  // No permitir editar si está vendido, locked o processing
  if (["sold", "locked", "processing"].includes(ticket.status)) {
    return NextResponse.json({ error: "No se puede editar este ticket en su estado actual." }, { status: 400 });
  }

  // Reactivar exige que el vendedor pueda ser liquidado (cuentas internacionales).
  const nextStatus = String(allowed.status || "").toLowerCase();
  if (
    !isAdmin &&
    (nextStatus === "active" || nextStatus === "available") &&
    nextStatus !== String(ticket.status || "").toLowerCase()
  ) {
    const saleEligibility = await checkSellerCanSell(supabaseAdmin(), user.id);
    if (!saleEligibility.allowed) {
      return NextResponse.json(
        { error: saleEligibility.message, code: saleEligibility.code },
        { status: 403 }
      );
    }
  }

  const { error: updateError } = await db
    .from("tickets")
    .update(allowed)
    .eq("id", ticketId);
  if (updateError) {
    return NextResponse.json({ error: updateError.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}

// DELETE: eliminar ticket (solo seller_id=user.id y solo en estados permitidos)
export async function DELETE(req, { params }) {
  const auth = await resolveTicketActor(req);
  if (auth.error) return auth.error;

  const { user, db, isAdmin } = auth;

  const ticketId = params?.id;
  if (!ticketId) {
    return NextResponse.json({ error: "Falta id" }, { status: 400 });
  }

  // Verificar que el ticket es del usuario
  const { data: ticket, error: ticketError } = await db
    .from("tickets")
    .select("id, seller_id, status")
    .eq("id", ticketId)
    .single();
  if (ticketError || !ticket) {
    return NextResponse.json({ error: "Ticket no encontrado" }, { status: 404 });
  }
  if (!isAdmin && ticket.seller_id !== user.id) {
    return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  }
  // No permitir eliminar si está vendido, locked o processing
  if (["sold", "locked", "processing"].includes(ticket.status)) {
    return NextResponse.json({ error: "No se puede eliminar este ticket en su estado actual." }, { status: 400 });
  }

  const admin = supabaseAdmin();

  // La base productiva mantiene también ticket_uploads.ticket_id -> tickets.id.
  // Desvinculamos el upload con service role para conservar el PDF y permitir el borrado.
  const { error: detachError } = await admin
    .from("ticket_uploads")
    .update({ ticket_id: null })
    .eq("ticket_id", ticketId);
  if (detachError) {
    console.error("[ticket DELETE] Upload detach error:", detachError);
    return NextResponse.json({ error: "Error al eliminar publicación" }, { status: 500 });
  }

  let deleteQuery = admin.from("tickets").delete().eq("id", ticketId);
  if (!isAdmin) deleteQuery = deleteQuery.eq("seller_id", user.id);

  const { error: deleteError } = await deleteQuery;
  if (deleteError) {
    return NextResponse.json({ error: deleteError.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}

export const dynamic = "force-dynamic";

export async function GET(_req, { params }) {
  try {
    const ticketId = params?.id;
    if (!ticketId) {
      return NextResponse.json({ error: "Falta id" }, { status: 400 });
    }

    const admin = supabaseAdmin();

    const { data: ticket, error } = await admin
      .from("tickets")
      .select("id, event_id, price, status, seller_id, created_at, events:events(*)")
      .eq("id", ticketId)
      .single();

    if (error || !ticket) {
      return NextResponse.json(
        { error: error?.message || "Ticket no encontrado" },
        { status: 404 }
      );
    }

    return NextResponse.json({ ticket }, { status: 200 });
  } catch (e) {
    return NextResponse.json(
      { error: "Error interno", details: String(e) },
      { status: 500 }
    );
  }
}
