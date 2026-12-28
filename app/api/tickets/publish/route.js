export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { calculateSellerFee, calculateSellerPayout } from '@/lib/fees';
import { detectTicketColumns } from '@/lib/db/ticketSchema';
import { sendEmail } from '@/lib/email/resend';
import { templateTicketPublished, templateEventNewTicketAlert } from '@/lib/email/templates';
import { createNotification } from '@/lib/notifications';
import {
  finalizeTicketUpload,
  getExistingTicketUploadColumns,
  getTicketUploadOwnerId,
} from '@/lib/ticketUploads';
import {
  buildProfileIncompleteResponse,
  syncProfileFromAuthUser,
} from '@/lib/profileCompletionServer';
import { isProfileReadyForSensitiveActions } from '@/lib/profileCompletion';
import { checkSellerCanSell } from '@/lib/payouts/sellerPayoutGateServer';

async function loadSubscriberContacts(admin, subscriberIds) {
  if (!subscriberIds.length) return new Map();

  const { data: profiles, error: profErr } = await admin
    .from('profiles')
    .select('id,full_name,email')
    .in('id', subscriberIds);

  if (profErr) {
    console.warn('[Publish] Error cargando perfiles suscriptores:', profErr);
  }

  const byId = new Map((profiles || []).map((profile) => [profile.id, profile]));
  const missingEmailIds = subscriberIds.filter((userId) => !byId.get(userId)?.email);

  await Promise.all(
    missingEmailIds.map(async (userId) => {
      try {
        const { data, error } = await admin.auth.admin.getUserById(userId);
        if (error || !data?.user) {
          if (error) {
            console.warn('[Publish] Error cargando auth user del suscriptor:', {
              userId,
              message: error.message,
            });
          }
          return;
        }

        const authUser = data.user;
        const current = byId.get(userId) || { id: userId, full_name: null, email: null };
        const nextEmail = current.email || authUser.email || null;
        const nextFullName =
          current.full_name ||
          authUser.user_metadata?.full_name ||
          authUser.user_metadata?.name ||
          null;

        byId.set(userId, {
          id: userId,
          full_name: nextFullName,
          email: nextEmail,
        });

        if (!current.email && nextEmail) {
          await admin
            .from('profiles')
            .update({ email: nextEmail })
            .eq('id', userId);
        }
      } catch (err) {
        console.warn('[Publish] Error resolviendo email del suscriptor:', {
          userId,
          err,
        });
      }
    })
  );

  return byId;
}

function logSkippedEmail(context, meta, mailRes) {
  if (!mailRes?.skipped) return;
  console.warn(`${context} skipped:`, {
    ...meta,
    reason: mailRes.reason || 'unknown',
  });
}

export async function POST(request) {
  try {
    // Obtener token del header (nunca confiar en userId del body)
    const authHeader = request.headers.get('authorization') || '';
    const token = authHeader.replace('Bearer ', '').trim();

    if (!token) {
      return NextResponse.json({ error: 'No autorizado - falta token' }, { status: 401 });
    }

    const supabase = supabaseAdmin();

    // Verificar que el token es válido y obtener el usuario
    const { data: authUser, error: authErr } = await supabase.auth.getUser(token);
    
    console.log('[Publish] Auth check:', { hasUser: !!authUser?.user, userId: authUser?.user?.id, error: authErr?.message });
    
    if (authErr || !authUser?.user) {
      return NextResponse.json({ error: 'Usuario no válido' }, { status: 401 });
    }

    const user = authUser.user;
    const sellerId = user.id; // ✅ Confiamos en el token, no en el body

    // Ahora leemos el body (sin userId)
    const body = await request.json();
    const { eventId, sector, fila, asiento, price, ticketUploadId } = body || {};

    console.log('[Publish] Payload recibido:', { eventId, price, sector, fila, asiento, sellerId });

    const profile = await syncProfileFromAuthUser(supabase, user);

    if (!isProfileReadyForSensitiveActions(profile)) {
      return NextResponse.json(
        buildProfileIncompleteResponse(profile, 'publish'),
        { status: 403 }
      );
    }

    // Vendedores internacionales: solo si su liquidación fue habilitada por soporte.
    const saleEligibility = await checkSellerCanSell(supabase, sellerId, profile);
    if (!saleEligibility.allowed) {
      return NextResponse.json(
        { error: saleEligibility.message, code: saleEligibility.code },
        { status: 403 }
      );
    }

    const userRole = profile?.user_type || 'standard'; // default: standard

    // Calcular fee del vendedor según su tipo usando los helpers
    const originalPrice = Number(price);
    if (!Number.isFinite(originalPrice) || originalPrice <= 0) {
      return NextResponse.json({ error: 'El precio debe ser mayor a 0' }, { status: 400 });
    }
    const platformFee = calculateSellerFee(originalPrice, userRole);
    const sellerPayout = calculateSellerPayout(originalPrice, userRole);

    console.log('[Publish] Cálculo de fees:', {
      userRole,
      originalPrice,
      platformFee,
      sellerPayout,
      isFreeOrAdmin: userRole === 'free' || userRole === 'admin'
    });

    const columns = await detectTicketColumns(supabase);
    const uploadColumns = await getExistingTicketUploadColumns(supabase, [
      'id',
      'user_id',
      'seller_id',
      'event_id',
      'ticket_id',
      'is_nominated',
      'is_nominada',
      'storage_bucket',
      'storage_path',
      'storage_path_staging',
      'storage_path_final',
      'original_name',
      'filename_original',
      'mime_type',
      'file_size',
      'size_bytes',
      'validation_status',
      'validation_reason',
      'provider',
      'status',
      'sha256',
      'file_hash',
    ]);
    const hasTicketUploadsEventId = uploadColumns.includes('event_id');
    const hasTicketUploadsTicketId = uploadColumns.includes('ticket_id');
    if (!hasTicketUploadsEventId) {
      console.warn('[tickets/publish] ticket_uploads.event_id missing, using legacy-compatible flow');
    }
    if (!hasTicketUploadsTicketId) {
      console.warn('[tickets/publish] ticket_uploads.ticket_id missing, using legacy-compatible flow');
    }
    let upload = null;
    if (ticketUploadId) {
      const { data: uploadRow, error: uploadErr } = await supabase
        .from('ticket_uploads')
        .select(uploadColumns.join(','))
        .eq('id', ticketUploadId)
        .maybeSingle();

      if (uploadErr) {
        return NextResponse.json({ error: uploadErr.message }, { status: 500 });
      }

      const uploadOwnerId = getTicketUploadOwnerId(uploadRow);

      if (!uploadRow || uploadOwnerId !== sellerId) {
        return NextResponse.json({ error: 'ticketUploadId inválido' }, { status: 400 });
      }

      const validStatuses = new Set(['staging', 'uploaded', 'validated', 'approved', 'valid']);
      if (uploadRow.status && !validStatuses.has(uploadRow.status)) {
        return NextResponse.json(
          { error: 'ticketUploadId inválido', details: 'Estado de upload no válido' },
          { status: 400 }
        );
      }
      if (uploadRow.validation_status && !validStatuses.has(uploadRow.validation_status)) {
        return NextResponse.json(
          { error: 'ticketUploadId inválido', details: 'Validación no aprobada' },
          { status: 400 }
        );
      }

      upload = uploadRow;
    }

    const insertPayload = {
      event_id: eventId,
      seller_id: sellerId,
      seller_name: profile?.full_name || user.email || 'Vendedor',
      seller_email: profile?.email || user.email || null,
      price: originalPrice,
      original_price: originalPrice,
      platform_fee: platformFee,
      status: 'active',
      sale_type: 'fixed',

      // ✅ Estas columnas EXISTEN en tu schema -> insert directo (sin columnExists)
      sector: sector || null,
      row_label: fila || null,
      seat_label: asiento || null,
    };

    if (upload) {
      if (columns.has('ticket_upload_id')) insertPayload.ticket_upload_id = ticketUploadId;
      if (columns.has('upload_bucket')) insertPayload.upload_bucket = upload.storage_bucket ?? null;
      if (columns.has('upload_path')) insertPayload.upload_path = upload.storage_path ?? null;

      const nominated = upload.is_nominated ?? upload.is_nominada ?? false;
      if (columns.has('is_nominated')) insertPayload.is_nominated = nominated;
      if (columns.has('is_nominada')) insertPayload.is_nominada = nominated;
    }

    const { data: created, error: insertErr } = await supabase
      .from('tickets')
      .insert(insertPayload)
      .select('*')
      .single();

    if (insertErr) {
      return NextResponse.json({ error: insertErr.message }, { status: 500 });
    }

    let finalizedUpload = null;
    if (upload) {
      const finalizeRes = await finalizeTicketUpload({
        supabase,
        upload,
        ticketId: created.id,
        eventId,
        userId: sellerId,
      });

      if (finalizeRes.updateError) {
        console.error('[Publish] Error finalizando ticket_upload:', finalizeRes.updateError);
      } else {
        finalizedUpload = finalizeRes.updatedUpload || null;
      }

      if (finalizeRes.moveError) {
        console.error('[Publish] Error moviendo PDF a final:', {
          uploadId: upload.id,
          moveError: finalizeRes.moveError,
        });
      }

      const nextUploadPath = finalizeRes.effectivePath || upload.storage_path || null;
      const nextUploadBucket = upload.storage_bucket ?? null;
      const ticketPatch = {};

      if (columns.has('upload_bucket')) ticketPatch.upload_bucket = nextUploadBucket;
      if (columns.has('upload_path')) ticketPatch.upload_path = nextUploadPath;

      if (Object.keys(ticketPatch).length) {
        const { error: patchErr } = await supabase
          .from('tickets')
          .update(ticketPatch)
          .eq('id', created.id);

        if (patchErr) {
          console.error('[Publish] Error sincronizando upload_path del ticket:', patchErr);
        } else {
          created.upload_bucket = nextUploadBucket;
          created.upload_path = nextUploadPath;
        }
      }
    }

    // ✅ Revalidar la página del evento usando On-Demand Revalidation
    try {
      // Revalidate the specific event page
      await fetch(`${process.env.NEXT_PUBLIC_SITE_URL || 'https://tixswap.cl'}/api/revalidate?path=/events/${eventId}&secret=${process.env.REVALIDATE_SECRET || 'dev-secret'}`, {
        method: 'POST'
      });
      console.log('[Publish] Página revalidada:', `/events/${eventId}`);
    } catch (revalErr) {
      console.warn('[Publish] Error revalidando:', revalErr);
      // No bloqueamos si falla
    }

    let eventName = null;
    let eventVenue = null;
    let eventCity = null;

    if (eventId) {
      const { data: eventRow, error: eventErr } = await supabase
        .from('events')
        .select('title,venue,city')
        .eq('id', eventId)
        .maybeSingle();

      if (eventErr) {
        console.warn('[Publish] Error cargando evento:', eventErr);
      }

      eventName = eventRow?.title || null;
      eventVenue = eventRow?.venue || null;
      eventCity = eventRow?.city || null;
    }

    // ✅ Email al vendedor (no bloquea)
    try {
      const sellerEmail = profile?.email || user.email;
      if (sellerEmail) {
        const baseUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'https://tixswap.cl').replace(/\/+$/, '');
        const link = `${baseUrl}/dashboard/publications/${created.id}`;

        const { subject, html } = templateTicketPublished({
          sellerName: profile?.full_name || null,
          ticketId: created.id,
          eventName,
          price: created.price,
          link,
          sector: created.sector || sector || null,
          sectionLabel: created.section_label || null,
          rowLabel: created.row_label || fila || null,
          seatLabel: created.seat_label || asiento || null,
        });

        const mailRes = await sendEmail({ to: sellerEmail, subject, html });
        if (!mailRes.ok && !mailRes.skipped) {
          console.warn('[Publish] Error enviando mail:', mailRes.error);
        }
      }
    } catch (mailErr) {
      console.warn('[Publish] Error enviando mail:', mailErr);
    }

    await createNotification({
      userId: sellerId,
      type: 'system',
      title: 'Publicación creada',
      body: 'Tu entrada quedó publicada.',
      link: `/dashboard/publications/${created.id}`,
      metadata: { ticketId: created.id, eventId },
    });

    // ✅ Alertas a suscriptores del evento (no bloquea)
    try {
      if (eventId) {
        const { data: subs, error: subsErr } = await supabase
          .from('event_alert_subscriptions')
          .select('user_id')
          .eq('event_id', eventId);

        if (subsErr) {
          console.warn('[Publish] Error cargando suscriptores:', subsErr);
        } else {
          const subscriberIds = (subs || [])
            .map((s) => s.user_id)
            .filter(Boolean)
            .filter((uid) => uid !== sellerId);

          if (subscriberIds.length) {
            const byId = await loadSubscriberContacts(supabase, subscriberIds);
            const baseUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'https://tixswap.cl').replace(/\/+$/, '');
            const eventLink = `${baseUrl}/events/${eventId}`;
            const notifBody = eventName
              ? `Se publicó una nueva entrada para ${eventName}.`
              : 'Se publicó una nueva entrada para un evento que sigues.';

            await Promise.all(
              subscriberIds.map(async (userId) => {
                const notificationRes = await createNotification({
                  userId,
                  type: 'event_new_ticket',
                  title: 'Nueva entrada publicada',
                  body: notifBody,
                  link: `/events/${eventId}`,
                  metadata: { eventId, ticketId: created.id },
                });

                let delivered = Boolean(notificationRes?.ok);

                const prof = byId.get(userId);
                const email = prof?.email || null;
                if (!email) {
                  console.warn('[Publish] Suscriptor sin email, se omite alerta mail:', {
                    userId,
                    eventId,
                    ticketId: created.id,
                  });
                } else {
                  const { subject, html } = templateEventNewTicketAlert({
                    recipientName: prof?.full_name || null,
                    eventName,
                    price: created.price,
                    link: eventLink,
                    sector: created.sector || sector || null,
                    sectionLabel: created.section_label || null,
                    rowLabel: created.row_label || fila || null,
                    seatLabel: created.seat_label || asiento || null,
                    venue: eventVenue,
                    city: eventCity,
                  });

                  const mailRes = await sendEmail({ to: email, subject, html });
                  if (mailRes.ok) {
                    delivered = true;
                  } else if (!mailRes.skipped) {
                    console.warn('[Publish] Error enviando alerta mail:', {
                      userId,
                      eventId,
                      ticketId: created.id,
                      error: mailRes.error,
                    });
                  } else {
                    logSkippedEmail('[Publish] Alerta mail', {
                      userId,
                      eventId,
                      ticketId: created.id,
                    }, mailRes);
                  }
                }

                if (delivered) {
                  const { error: updateSubErr } = await supabase
                    .from('event_alert_subscriptions')
                    .update({ last_notified_at: new Date().toISOString() })
                    .eq('event_id', eventId)
                    .eq('user_id', userId);

                  if (updateSubErr) {
                    console.warn('[Publish] Error actualizando last_notified_at:', {
                      userId,
                      eventId,
                      message: updateSubErr.message,
                    });
                  }
                }
              })
            );
          }
        }
      }
    } catch (alertErr) {
      console.warn('[Publish] Error notificando suscriptores:', alertErr);
    }

    return NextResponse.json({ ok: true, ticket: created, ticketUpload: finalizedUpload });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Error inesperado' }, { status: 500 });
  }
}
