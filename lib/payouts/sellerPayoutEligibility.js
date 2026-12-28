// lib/payouts/sellerPayoutEligibility.js
// Reglas para que un vendedor pueda tener entradas a la venta según cómo se le liquida.
//
// Hoy la liquidación es una transferencia manual nacional (lotes de /api/payouts/run).
// No existe un mecanismo automático de transferencia internacional, por eso:
// - Vendedores con pasaporte: solo publican si soporte aprobó su cuenta internacional
//   (payout_review_status = 'approved'), confirmando que puede liquidarse manualmente.
// - Cuentas internacionales nunca entran a lotes nacionales.

import { isPassportProfile } from "@/lib/identity";

export const PAYOUT_REVIEW_STATUSES = Object.freeze({
  APPROVED: "approved",
  PENDING: "pending_review",
  REJECTED: "rejected",
});

export const ACCOUNT_SCOPES = Object.freeze({
  DOMESTIC: "domestic",
  INTERNATIONAL: "international",
});

export function isInternationalPayoutAccount(account) {
  return String(account?.account_scope || "").toLowerCase() === ACCOUNT_SCOPES.INTERNATIONAL;
}

function reviewStatusOf(account) {
  return String(account?.payout_review_status || PAYOUT_REVIEW_STATUSES.APPROVED).toLowerCase();
}

/**
 * @returns {{ allowed: boolean, code: string|null, message: string|null }}
 */
export function getSellerSaleEligibility({ profile, payoutAccount } = {}) {
  const needsInternationalSettlement =
    isPassportProfile(profile) || isInternationalPayoutAccount(payoutAccount);

  if (!needsInternationalSettlement) {
    return { allowed: true, code: null, message: null };
  }

  if (!payoutAccount || !isInternationalPayoutAccount(payoutAccount)) {
    return {
      allowed: false,
      code: "PAYOUT_ACCOUNT_REQUIRED",
      message:
        "Para vender con una cuenta internacional, primero configura tus datos bancarios en Wallet. Soporte los revisará antes de activar tus publicaciones.",
    };
  }

  const status = reviewStatusOf(payoutAccount);

  if (status === PAYOUT_REVIEW_STATUSES.APPROVED) {
    return { allowed: true, code: null, message: null };
  }

  if (status === PAYOUT_REVIEW_STATUSES.REJECTED) {
    return {
      allowed: false,
      code: "PAYOUT_REVIEW_REJECTED",
      message:
        "No pudimos habilitar el pago a tu cuenta bancaria internacional. Revisa tus datos en Wallet o contacta a soporte.",
    };
  }

  return {
    allowed: false,
    code: "PAYOUT_REVIEW_PENDING",
    message:
      "Tus datos bancarios internacionales están en revisión. Podrás publicar cuando soporte confirme que podemos pagarte tus ventas.",
  };
}

/**
 * Separa órdenes listas para pago: las de vendedores con cuenta internacional
 * (o perfil con pasaporte) NO entran al lote nacional y quedan sin payout_batch_id.
 *
 * @param {Array<{id, seller_id, amount_clp}>} orders
 * @param {Map<string, object>} accountsBySeller
 * @param {Map<string, object>} profilesBySeller
 */
export function partitionOrdersForDomesticBatch(orders = [], accountsBySeller = new Map(), profilesBySeller = new Map()) {
  const domestic = [];
  const excluded = [];

  for (const order of orders) {
    const account = accountsBySeller.get(order.seller_id) || null;
    const profile = profilesBySeller.get(order.seller_id) || null;

    if (isInternationalPayoutAccount(account) || isPassportProfile(profile)) {
      excluded.push(order);
    } else {
      domestic.push(order);
    }
  }

  return { domestic, excluded };
}
