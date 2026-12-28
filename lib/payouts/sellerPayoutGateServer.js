// lib/payouts/sellerPayoutGateServer.js
// Server-only: evalúa si un vendedor puede tener entradas activas a la venta.
import { isPassportProfile } from "@/lib/identity";
import { getSellerSaleEligibility } from "@/lib/payouts/sellerPayoutEligibility";

/**
 * @param {object} admin  cliente Supabase con service role
 * @param {string} userId vendedor autenticado
 * @param {object|null} profile perfil ya cargado (opcional)
 */
export async function checkSellerCanSell(admin, userId, profile = null) {
  let sellerProfile = profile;

  if (!sellerProfile) {
    const { data, error } = await admin
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .maybeSingle();
    if (error) throw error;
    sellerProfile = data || null;
  }

  const { data: payoutAccount, error: accountErr } = await admin
    .from("payout_accounts")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();

  if (accountErr && accountErr.code !== "PGRST116") {
    // Vendedores nacionales mantienen el comportamiento previo (Wallet no exigida aquí).
    if (!isPassportProfile(sellerProfile)) {
      return { allowed: true, code: null, message: null };
    }
    throw accountErr;
  }

  return getSellerSaleEligibility({ profile: sellerProfile, payoutAccount: payoutAccount || null });
}
