"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import {
  getCountryName,
  getCountryOptions,
  isPassportProfile,
  maskIdentifier,
} from "@/lib/identity";

const EMPTY_INTL_FORM = {
  bank_country: "",
  bank_name: "",
  account_type: "",
  account_number: "",
  swift_bic: "",
  iban: "",
  currency: "",
  bank_local_code: "",
  transfer_email: "",
  transfer_phone: "",
};

const REVIEW_LABELS = {
  approved: { text: "Aprobada", className: "bg-emerald-50 text-emerald-700 border-emerald-100" },
  pending_review: { text: "En revisión", className: "bg-amber-50 text-amber-700 border-amber-100" },
  rejected: { text: "Rechazada", className: "bg-rose-50 text-rose-700 border-rose-100" },
};

function intlFormFrom(row) {
  if (!row) return { ...EMPTY_INTL_FORM };
  return Object.fromEntries(
    Object.keys(EMPTY_INTL_FORM).map((key) => [key, row[key] || ""])
  );
}

const ACCOUNT_TYPES = [
  "Cuenta Corriente",
  "Cuenta Vista",
  "Cuenta RUT",
  "Cuenta Digital",
];

function normalizeAccountTypeValue(value) {
  const raw = String(value || "").trim();
  if (!raw) return ACCOUNT_TYPES[0];

  const key = raw.toLowerCase().replace(/\s+/g, " ");
  if (key === "cuenta corriente") return "Cuenta Corriente";
  if (key === "cuenta vista") return "Cuenta Vista";
  if (key === "cuentarut" || key === "cuenta rut") return "Cuenta RUT";
  if (key === "cuenta digital (mach/tenpo/otro)" || key === "cuenta digital") return "Cuenta Digital";

  return ACCOUNT_TYPES.includes(raw) ? raw : ACCOUNT_TYPES[0];
}

function maskAccount(n) {
  const s = String(n || "").trim();
  if (s.length <= 4) return s;
  return `${"*".repeat(Math.max(0, s.length - 4))}${s.slice(-4)}`;
}

export default function WalletSection({ user: userProp = null }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnUrl = searchParams.get("return");
  const supabaseRef = useRef(null);
  const getSupabase = () => {
    if (!supabaseRef.current) supabaseRef.current = createClient();
    return supabaseRef.current;
  };

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [configured, setConfigured] = useState(false);
  const [editing, setEditing] = useState(false);

  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const [authedUser, setAuthedUser] = useState(userProp);
  const [profile, setProfile] = useState(null);

  const [form, setForm] = useState({
    bank_name: "",
    account_type: ACCOUNT_TYPES[0],
    account_number: "",
    transfer_email: "",
    transfer_phone: "",
  });

  const [savedView, setSavedView] = useState(null);
  const [intlForm, setIntlForm] = useState({ ...EMPTY_INTL_FORM });
  const [fieldErrors, setFieldErrors] = useState({});
  const isInternational = isPassportProfile(profile);
  const countryOptions = useMemo(() => getCountryOptions("es"), []);

  // si el padre pasa user, lo tomamos
  useEffect(() => {
    if (userProp?.id) setAuthedUser(userProp);
  }, [userProp]);

  const holderName = useMemo(() => {
    const fromProfile = String(profile?.full_name || "").trim();
    if (fromProfile) return fromProfile;

    const meta =
      authedUser?.user_metadata?.name ||
      authedUser?.user_metadata?.full_name ||
      authedUser?.user_metadata?.fullName ||
      "";

    return String(meta || "").trim();
  }, [profile?.full_name, authedUser]);

  const holderRut = useMemo(() => {
    const fromProfile = String(profile?.rut || "").trim();
    if (fromProfile) return fromProfile;

    return String(authedUser?.user_metadata?.rut || "").trim();
  }, [profile?.rut, authedUser]);

  const setField = (k) => (e) => {
    setError("");
    setSuccess("");
    setForm((p) => ({ ...p, [k]: e.target.value }));
  };

  const setIntlField = (k) => (e) => {
    setError("");
    setSuccess("");
    setFieldErrors((current) => {
      if (!current[k]) return current;
      const next = { ...current };
      delete next[k];
      return next;
    });
    setIntlForm((p) => ({ ...p, [k]: e.target.value }));
  };

  const loadWallet = async () => {
    setLoading(true);
    setError("");
    setSuccess("");
    const supabase = getSupabase();

    try {
      // 1) user
      let u = authedUser;
      if (!u) {
        const { data } = await supabase.auth.getUser();
        u = data?.user || null;
        setAuthedUser(u);
      }

      if (!u) {
        router.push(`/login?redirectTo=${encodeURIComponent("/dashboard/wallet")}`);
        return;
      }

      // 2) profile (solo lo esencial, para no romperse si tu tabla es “minimal”)
      const { data: pData, error: pErr } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", u.id)
        .maybeSingle();

      if (!pErr) setProfile(pData || null);

      // 3) payout_accounts
      const { data: wData, error: wErr } = await supabase
        .from("payout_accounts")
        .select("*")
        .eq("user_id", u.id)
        .maybeSingle();

      if (wErr) {
        // si hay error, dejamos editable para que el usuario no quede bloqueado
        console.warn("wallet load error:", wErr);
        setConfigured(false);
        setSavedView(null);
        setEditing(true);
        return;
      }

      if (wData) {
        setConfigured(true);
        setSavedView(wData);
        setIntlForm(intlFormFrom(wData));
        setForm({
          bank_name: wData.bank_name || "",
          account_type: normalizeAccountTypeValue(wData.account_type),
          account_number: wData.account_number || "",
          transfer_email: wData.transfer_email || "",
          transfer_phone: wData.transfer_phone || "",
        });
        setEditing(false);
      } else {
        setConfigured(false);
        setSavedView(null);
        setEditing(true);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadWallet();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleEdit = () => {
    setError("");
    setSuccess("");
    setEditing(true);
  };

  const handleCancelEdit = () => {
    setError("");
    setSuccess("");
    setFieldErrors({});
    if (savedView) {
      setIntlForm(intlFormFrom(savedView));
      setForm({
        bank_name: savedView.bank_name || "",
        account_type: normalizeAccountTypeValue(savedView.account_type),
        account_number: savedView.account_number || "",
        transfer_email: savedView.transfer_email || "",
        transfer_phone: savedView.transfer_phone || "",
      });
      setEditing(false);
    }
  };

  const handleSave = async () => {
    setError("");
    setSuccess("");
    const supabase = getSupabase();

    if (!authedUser?.id) {
      setError("Debes iniciar sesión.");
      router.push(`/login?redirectTo=${encodeURIComponent("/dashboard/wallet")}`);
      return;
    }

    if (isInternational) {
      await handleSaveInternational();
      return;
    }

    // Nombre/RUT desde cuenta/perfil (no editable acá por seguridad)
    if (!holderName || !holderRut) {
      setError("No encontré tu Nombre/RUT. Ve a “Mis datos” o solicita cambio por soporte.");
      return;
    }

    if (!form.bank_name.trim() || !form.account_type.trim() || !form.account_number.trim()) {
      setError("Completa Banco, Tipo de cuenta y Número de cuenta.");
      return;
    }

    try {
      setSaving(true);

      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;

      if (!token) {
        setError("Sesión expirada. Vuelve a iniciar sesión.");
        router.push(`/login?redirectTo=${encodeURIComponent("/dashboard/wallet")}`);
        return;
      }

      const res = await fetch("/api/wallet/save", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          bank_name: form.bank_name,
          account_type: form.account_type,
          account_number: form.account_number,
          transfer_email: form.transfer_email,
          transfer_phone: form.transfer_phone,
        }),
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const validationErrors = res.status === 400 && json?.details && typeof json.details === "object"
          ? Object.values(json.details).filter((message) => typeof message === "string")
          : [];
        setError(validationErrors.join(" ") || json?.error || "No se pudo guardar Wallet.");
        return;
      }

      setConfigured(true);
      setSavedView(json?.payout_account || null);
      setEditing(false);
      setSuccess("Wallet guardada ✅ Ya tenemos tus datos para pagarte.");
    } finally {
      setSaving(false);
    }
  };

  async function handleSaveInternational() {
    const supabase = getSupabase();
    setFieldErrors({});

    if (!holderName || !profile?.passport_number) {
      setError("No encontré tu nombre o pasaporte. Completa tus datos en “Mis datos”.");
      return;
    }

    if (
      !intlForm.bank_country ||
      !intlForm.bank_name.trim() ||
      !intlForm.account_type.trim() ||
      !intlForm.account_number.trim()
    ) {
      setError("Completa país, banco, tipo y número de cuenta.");
      return;
    }

    try {
      setSaving(true);

      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;

      if (!token) {
        setError("Sesión expirada. Vuelve a iniciar sesión.");
        router.push(`/login?redirectTo=${encodeURIComponent("/dashboard/wallet")}`);
        return;
      }

      const res = await fetch("/api/wallet/save", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        // Titular y pasaporte NO se envían: el servidor los toma del perfil.
        body: JSON.stringify(intlForm),
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (json?.details && typeof json.details === "object") {
          setFieldErrors(json.details);
        }
        setError(json?.error || "No se pudo guardar Wallet.");
        return;
      }

      const saved = json?.payout_account || null;
      setConfigured(true);
      setSavedView(saved);
      setIntlForm(intlFormFrom(saved));
      setEditing(false);
      setSuccess(
        saved?.payout_review_status === "approved"
          ? "Wallet guardada ✅"
          : "Wallet guardada ✅ Soporte revisará tus datos antes de activar tus ventas."
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="bg-white shadow-sm rounded-2xl p-6 border border-slate-100">
        <h2 className="text-lg font-semibold mb-2">Wallet</h2>
        <p className="text-sm text-slate-500">Cargando…</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Banner retorno */}
      {returnUrl && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4">
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm font-medium text-blue-900">
              Configura tu Wallet para continuar publicando tu ticket.
            </p>
            <button onClick={() => router.push(returnUrl)} className="tix-btn-primary text-sm px-4 py-2">
              Volver a la venta
            </button>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="bg-white shadow-sm rounded-2xl p-6 border border-slate-100">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Wallet</h2>
            <p className="text-sm text-slate-500">
              Configura la cuenta donde TixSwap te deposita tus ventas.
            </p>
          </div>

          {configured && (
            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-100">
              Configurado
            </span>
          )}
        </div>

        {/* Resumen si está configurada */}
        {configured && savedView ? (
          <div className="mt-4 border border-slate-200 rounded-xl p-4">
            <p className="text-sm font-semibold text-slate-800 mb-1">Resumen</p>
            <p className="text-sm text-slate-700">
              <span className="font-semibold">{savedView.bank_name}</span> · {savedView.account_type} ·{" "}
              <span className="font-mono">{maskAccount(savedView.account_number)}</span>
            </p>
            {savedView.account_scope === "international" ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span>País: {getCountryName(savedView.bank_country) || "—"}</span>
                {REVIEW_LABELS[savedView.payout_review_status] ? (
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded-full border font-medium ${
                      REVIEW_LABELS[savedView.payout_review_status].className
                    }`}
                  >
                    {REVIEW_LABELS[savedView.payout_review_status].text}
                  </span>
                ) : null}
              </div>
            ) : null}
            <p className="text-xs text-slate-500 mt-1">
              Última actualización:{" "}
              {savedView.updated_at ? new Date(savedView.updated_at).toLocaleString("es-CL") : "—"}
            </p>
          </div>
        ) : null}

        <div className="mt-4 border border-slate-200 rounded-xl p-4">
          <p className="text-sm font-semibold text-slate-800 mb-1">Pagos (MVP)</p>
          <p className="text-sm text-slate-600">
            TixSwap deposita a vendedores los días{" "}
            <span className="font-semibold">lunes, miércoles y viernes</span>, solo si la compra está aprobada
            o si pasaron <span className="font-semibold">48h después del evento, sin reclamos</span>.
          </p>
          {isInternational ? (
            <p className="text-sm text-slate-600 mt-2">
              Las cuentas internacionales se pagan por transferencia coordinada por soporte. Revisamos tus
              datos antes de activar tus ventas y los montos se calculan en <span className="font-semibold">CLP</span>.
            </p>
          ) : null}
        </div>
      </div>

      {/* Form */}
      <div className="bg-white shadow-sm rounded-2xl p-6 border border-slate-100">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-base font-semibold">Datos para transferencia</h3>
            <p className="text-sm text-slate-500">
              {isInternational
                ? "Cuenta bancaria a tu nombre, en Chile o en el extranjero."
                : "Cuenta corriente/vista/CuentaRUT o cuenta digital (Tenpo/Mach, etc.)."}
            </p>
          </div>

          {configured && !editing && (
            <button
              type="button"
              onClick={handleEdit}
              className="text-sm px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50"
            >
              Editar
            </button>
          )}
        </div>

        {isInternational ? (
          <InternationalWalletFields
            holderName={holderName}
            passportNumber={profile?.passport_number}
            form={intlForm}
            errors={fieldErrors}
            editing={editing}
            onChange={setIntlField}
            countryOptions={countryOptions}
          />
        ) : (
        <>
        {/* Titular (readonly) */}
        <div className="grid gap-4 md:grid-cols-2 mb-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Nombre titular</label>
            <input
              value={holderName || ""}
              readOnly
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-slate-50 text-slate-600"
              placeholder="(se toma desde tu cuenta)"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Por seguridad, esto viene desde tu cuenta (no se edita acá).
            </p>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">RUT titular</label>
            <input
              value={holderRut || ""}
              readOnly
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-slate-50 text-slate-600"
              placeholder="(se toma desde tu cuenta)"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Si está malo, corrígelo en “Mis datos” o solicita cambio por soporte.
            </p>
          </div>
        </div>

        {/* Editables */}
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Banco / institución</label>
            <input
              value={form.bank_name}
              onChange={setField("bank_name")}
              disabled={!editing}
              className={`w-full border rounded-lg px-3 py-2 text-sm ${
                editing ? "border-slate-300 focus:ring-2 focus:ring-blue-500" : "border-slate-200 bg-slate-50 text-slate-600"
              }`}
              placeholder="Banco de Chile / Santander / Tenpo..."
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Tipo de cuenta</label>
            <select
              value={form.account_type}
              onChange={setField("account_type")}
              disabled={!editing}
              className={`w-full border rounded-lg px-3 py-2 text-sm ${
                editing ? "border-slate-300 focus:ring-2 focus:ring-blue-500" : "border-slate-200 bg-slate-50 text-slate-600"
              }`}
            >
              {ACCOUNT_TYPES.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Número de cuenta</label>
            <input
              value={form.account_number}
              onChange={setField("account_number")}
              disabled={!editing}
              inputMode="text"
              className={`w-full border rounded-lg px-3 py-2 text-sm ${
                editing ? "border-slate-300 focus:ring-2 focus:ring-blue-500" : "border-slate-200 bg-slate-50 text-slate-600"
              }`}
              placeholder="Ej: CuentaRUT suele ser RUT sin DV (pero pega lo que uses)."
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Tip: si es CuentaRUT, muchas veces es tu RUT sin DV.
            </p>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Email (opcional)</label>
            <input
              value={form.transfer_email}
              onChange={setField("transfer_email")}
              disabled={!editing}
              className={`w-full border rounded-lg px-3 py-2 text-sm ${
                editing ? "border-slate-300 focus:ring-2 focus:ring-blue-500" : "border-slate-200 bg-slate-50 text-slate-600"
              }`}
              placeholder="correo@ejemplo.cl"
            />
          </div>

          <div className="md:col-span-1">
            <label className="block text-sm font-medium text-slate-700 mb-1">Teléfono (opcional)</label>
            <input
              value={form.transfer_phone}
              onChange={setField("transfer_phone")}
              disabled={!editing}
              className={`w-full border rounded-lg px-3 py-2 text-sm ${
                editing ? "border-slate-300 focus:ring-2 focus:ring-blue-500" : "border-slate-200 bg-slate-50 text-slate-600"
              }`}
              placeholder="+56 9 ..."
            />
          </div>
        </div>

        </>
        )}

        {/* alerts + actions */}
        <div className="mt-5 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex-1">
            {error ? (
              <div className="text-sm text-red-700 bg-red-50 border border-red-100 rounded-lg px-3 py-2">
                {error}
              </div>
            ) : null}
            {success ? (
              <div className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-lg px-3 py-2">
                {success}
              </div>
            ) : null}
          </div>

          {editing ? (
            <div className="flex gap-2 justify-end">
              {configured && (
                <button
                  type="button"
                  onClick={handleCancelEdit}
                  className="text-sm px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50"
                  disabled={saving}
                >
                  Cancelar
                </button>
              )}
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="text-sm px-5 py-2 rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {saving ? "Guardando..." : configured ? "Guardar cambios" : "Guardar Wallet"}
              </button>
            </div>
          ) : (
            <div className="text-xs text-slate-500">
              Wallet configurada. Si necesitas cambiar tus datos bancarios, usa “Editar”.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const intlInputClass = (editing, hasError) =>
  `w-full border rounded-lg px-3 py-2 text-sm ${
    hasError
      ? "border-rose-300 focus:ring-2 focus:ring-rose-400"
      : editing
        ? "border-slate-300 focus:ring-2 focus:ring-blue-500"
        : "border-slate-200 bg-slate-50 text-slate-600"
  }`;

function IntlField({ label, field, form, errors, editing, onChange, placeholder, hint, inputMode = "text" }) {
  return (
    <div>
      <label className="block text-sm font-medium text-slate-700 mb-1">{label}</label>
      <input
        value={form[field]}
        onChange={onChange(field)}
        disabled={!editing}
        inputMode={inputMode}
        autoComplete="off"
        className={intlInputClass(editing, Boolean(errors[field]))}
        placeholder={placeholder}
      />
      {errors[field] ? (
        <p className="text-[11px] text-rose-600 mt-1">{errors[field]}</p>
      ) : hint ? (
        <p className="text-[11px] text-slate-500 mt-1">{hint}</p>
      ) : null}
    </div>
  );
}

function InternationalWalletFields({
  holderName,
  passportNumber,
  form,
  errors,
  editing,
  onChange,
  countryOptions,
}) {
  const common = { form, errors, editing, onChange };
  return (
    <>
      {/* Titular (readonly, desde el perfil) */}
      <div className="grid gap-4 md:grid-cols-3 mb-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Nombre titular</label>
          <input
            value={holderName || ""}
            readOnly
            className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-slate-50 text-slate-600"
            placeholder="(se toma desde tu cuenta)"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Documento titular</label>
          <input
            value="Pasaporte"
            readOnly
            className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-slate-50 text-slate-600"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Número de pasaporte</label>
          <input
            value={maskIdentifier(passportNumber)}
            readOnly
            className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-slate-50 text-slate-600"
          />
        </div>
        <p className="text-[11px] text-slate-500 md:col-span-3 -mt-2">
          Por seguridad, el titular viene desde tu cuenta. Para cambiarlo, solicita el cambio a soporte.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">País de la cuenta bancaria</label>
          <select
            value={form.bank_country}
            onChange={onChange("bank_country")}
            disabled={!editing}
            className={intlInputClass(editing, Boolean(errors.bank_country))}
          >
            <option value="">Selecciona un país</option>
            {countryOptions.map((country) => (
              <option key={country.code} value={country.code}>
                {country.name}
              </option>
            ))}
          </select>
          {errors.bank_country ? (
            <p className="text-[11px] text-rose-600 mt-1">{errors.bank_country}</p>
          ) : null}
        </div>

        <IntlField label="Nombre del banco" field="bank_name" placeholder="Ej: Banco Nación" {...common} />
        <IntlField label="Tipo de cuenta" field="account_type" placeholder="Ej: Caja de ahorro" {...common} />
        <IntlField
          label="Número de cuenta"
          field="account_number"
          placeholder="Tal como aparece en tu banco"
          hint="Se guarda como texto: conservamos ceros iniciales y letras."
          {...common}
        />
        <IntlField
          label="Código SWIFT/BIC"
          field="swift_bic"
          placeholder="Ej: NACNARBA"
          hint="Obligatorio si la cuenta está fuera de Chile."
          {...common}
        />
        <IntlField label="IBAN (si tu país lo usa)" field="iban" placeholder="Ej: ES91 2100 0418 4502 0005 1332" {...common} />
        <IntlField
          label="Moneda de recepción (opcional)"
          field="currency"
          placeholder="Ej: USD, EUR, ARS"
          hint="Las ventas se calculan en CLP."
          {...common}
        />
        <IntlField
          label="Código bancario local (opcional)"
          field="bank_local_code"
          placeholder="Ej: CBU, CLABE, routing number"
          {...common}
        />
        <IntlField label="Email (opcional)" field="transfer_email" placeholder="correo@ejemplo.com" {...common} />
        <IntlField
          label="Teléfono (opcional)"
          field="transfer_phone"
          placeholder="+54 9 11 1234 5678"
          inputMode="tel"
          {...common}
        />
      </div>

      <p className="text-[11px] text-slate-500 mt-3">
        Nunca te pediremos contraseñas, PIN ni claves de tu banco.
      </p>
    </>
  );
}
