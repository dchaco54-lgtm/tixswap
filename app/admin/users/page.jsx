// app/admin/users/page.jsx
"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabaseClient";
import { USER_TYPES, normalizeRole, roleLabel } from "@/lib/roles";
import {
  DOCUMENT_TYPES,
  getCountryName,
  getCountryOptions,
  getProfileDocumentType,
  isValidPassportFormat,
  maskIdentifier,
  normalizePassport,
} from "@/lib/identity";

const REVIEW_STATUS_LABELS = {
  approved: "Aprobada",
  pending_review: "En revisión",
  rejected: "Rechazada",
};

const USER_TYPE_OPTIONS = [
  { value: USER_TYPES.FREE, label: roleLabel(USER_TYPES.FREE) },
  { value: USER_TYPES.STANDARD, label: roleLabel(USER_TYPES.STANDARD) },
  { value: USER_TYPES.ADMIN, label: roleLabel(USER_TYPES.ADMIN) },
];

export default function AdminUsersPage() {
  const router = useRouter();

  const [checking, setChecking] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);

  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);

  const [query, setQuery] = useState("");
  const [errorMsg, setErrorMsg] = useState(null);

  // modal edit
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedUser, setSelectedUser] = useState(null);
  const [editForm, setEditForm] = useState({
    full_name: "",
    rut: "",
    nationality: "",
    document_type: "",
    passport_number: "",
    document_issuing_country: "",
    email: "",
    phone: "",
    user_type: USER_TYPES.STANDARD,
    is_blocked: false,
    validado: false,
  });
  const [saving, setSaving] = useState(false);
  const [payoutAccount, setPayoutAccount] = useState(null);
  const [payoutLoading, setPayoutLoading] = useState(false);
  const [payoutMsg, setPayoutMsg] = useState(null);
  const countryOptions = useMemo(() => getCountryOptions("es"), []);

  useEffect(() => {
    const init = async () => {
      setChecking(true);
      setErrorMsg(null);

      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        router.push("/login");
        return;
      }

      // Validar admin por profiles.user_type
      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("user_type")
        .eq("id", user.id)
        .single();

      if (profileError) {
        console.error(profileError);
        setErrorMsg("No pudimos cargar tu perfil.");
        setChecking(false);
        return;
      }

      if (profile?.user_type !== "admin") {
        setErrorMsg("No tienes permisos para ver esta página.");
        setChecking(false);
        return;
      }

      setIsAdmin(true);
      setChecking(false);

      await fetchUsers();
    };

    init();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchUsers = async () => {
    setLoading(true);
    setErrorMsg(null);

    const { data: allUsers, error: usersError } = await supabase
      .from("profiles")
      .select("*")
      .order("email", { ascending: true });

    if (usersError) {
      console.error(usersError);
      setErrorMsg("No pudimos cargar los usuarios.");
      setLoading(false);
      return;
    }

    setUsers(allUsers || []);
    setLoading(false);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return users;

    return users.filter((u) => {
      const email = (u.email || "").toLowerCase();
      const name = (u.full_name || "").toLowerCase();
      const rut = (u.rut || "").toLowerCase();
      const passport = (u.passport_number || "").toLowerCase();
      return email.includes(q) || name.includes(q) || rut.includes(q) || passport.includes(q);
    });
  }, [query, users]);

  const openEditModal = (u) => {
    setSelectedUser(u);
    setEditForm({
      full_name: u.full_name || "",
      rut: u.rut || "",
      nationality: u.nationality || "",
      document_type: getProfileDocumentType(u),
      passport_number: u.passport_number || "",
      document_issuing_country: u.document_issuing_country || "",
      email: u.email || "",
      phone: u.phone || "",
      user_type: normalizeRole(u.user_type || USER_TYPES.STANDARD),
      is_blocked: !!u.is_blocked,
      validado: !!u.validado,
    });
    setIsModalOpen(true);
    loadPayoutAccount(u.id);
  };

  const getAccessToken = async () => {
    const { data } = await supabase.auth.getSession();
    return data?.session?.access_token || null;
  };

  const loadPayoutAccount = async (userId) => {
    setPayoutAccount(null);
    setPayoutMsg(null);
    setPayoutLoading(true);
    try {
      const token = await getAccessToken();
      const res = await fetch(`/api/admin/payout-accounts?user_id=${encodeURIComponent(userId)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPayoutMsg(json?.error || "No se pudo cargar la cuenta bancaria.");
        return;
      }
      setPayoutAccount(json?.payout_account || null);
    } finally {
      setPayoutLoading(false);
    }
  };

  const reviewPayoutAccount = async (status) => {
    if (!selectedUser?.id) return;
    setPayoutMsg(null);
    setPayoutLoading(true);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/admin/payout-accounts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ user_id: selectedUser.id, payout_review_status: status }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPayoutMsg(json?.error || "No se pudo actualizar la revisión.");
        return;
      }
      setPayoutAccount(json?.payout_account || null);
      setPayoutMsg(
        json?.paused_tickets
          ? `Revisión actualizada. ${json.paused_tickets} publicación(es) pausada(s).`
          : "Revisión actualizada."
      );
    } finally {
      setPayoutLoading(false);
    }
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setSelectedUser(null);
    setSaving(false);
    setPayoutAccount(null);
    setPayoutMsg(null);
    setEditForm({
      full_name: "",
      rut: "",
      email: "",
      phone: "",
      user_type: USER_TYPES.STANDARD,
      is_blocked: false,
      validado: false,
    });
  };

  const handleFormChange = (field) => (e) => {
    const value = e.target.type === "checkbox" ? e.target.checked : e.target.value;
    setEditForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleSave = async () => {
    if (!selectedUser?.id) return;

    try {
      setSaving(true);
      setErrorMsg(null);

      const isPassportDoc = editForm.document_type === DOCUMENT_TYPES.PASSPORT;
      const passportNumber = normalizePassport(editForm.passport_number);
      if (isPassportDoc && (!isValidPassportFormat(passportNumber) || !editForm.document_issuing_country)) {
        setErrorMsg("Pasaporte inválido o sin país emisor.");
        return;
      }

      const payload = {
        full_name: String(editForm.full_name || "").trim(),
        // Vacío => NULL (el índice único de RUT no admite varios '').
        rut: isPassportDoc ? null : String(editForm.rut || "").trim() || null,
        email: String(editForm.email || "").trim().toLowerCase(),
        phone: String(editForm.phone || "").trim(),
        user_type: normalizeRole(editForm.user_type || USER_TYPES.STANDARD),
        is_blocked: !!editForm.is_blocked,
        validado: !!editForm.validado,
      };

      // Columnas internacionales solo si existen (migración 20261228 aplicada).
      if (Object.prototype.hasOwnProperty.call(selectedUser, "document_type")) {
        payload.nationality = editForm.nationality || null;
        payload.document_type = editForm.document_type || null;
        payload.passport_number = isPassportDoc ? passportNumber : null;
        payload.document_issuing_country = isPassportDoc ? editForm.document_issuing_country : null;
      }

      const { error } = await supabase
        .from("profiles")
        .update(payload)
        .eq("id", selectedUser.id);

      if (error) {
        console.error(error);
        setErrorMsg(
          error.message || "No se pudo guardar el perfil. Revisa los datos."
        );
        return;
      }

      // reflejar en tabla (sin recargar todo)
      setUsers((prev) =>
        prev.map((u) => (u.id === selectedUser.id ? { ...u, ...payload } : u))
      );

      closeModal();
    } finally {
      setSaving(false);
    }
  };

  if (checking) {
    return (
      <div className="tix-container tix-section">
        <p className="text-slate-600">Cargando…</p>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="tix-container tix-section">
        <h1 className="text-2xl font-bold mb-2">Usuarios</h1>
        <p className="text-slate-600">{errorMsg || "No autorizado."}</p>
      </div>
    );
  }

  return (
    <div className="tix-container tix-section">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Usuarios</h1>
          <p className="text-slate-600 mt-1">
            Administra tipos de usuario, bloquea cuentas y busca usuarios por correo, nombre, RUT o pasaporte.
          </p>

          <div className="mt-3 flex flex-wrap gap-2">
            <button
              onClick={() => router.push("/dashboard")}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
            >
              ← Volver a mi cuenta
            </button>

            <button
              onClick={fetchUsers}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
            >
              Recargar usuarios
            </button>
          </div>
        </div>

        <div className="text-sm text-slate-500 mt-2">
          Total usuarios: <b>{users.length}</b>
        </div>
      </div>

      <div className="mt-6">
        {errorMsg ? (
          <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {errorMsg}
          </div>
        ) : null}

        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar por correo, nombre, RUT o pasaporte…"
          className="w-full max-w-md border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />

        <div className="mt-5 overflow-x-auto rounded-2xl border border-slate-100 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="py-3 px-4 text-left font-medium">Correo</th>
                <th className="py-3 px-4 text-left font-medium">Teléfono</th>
                <th className="py-3 px-4 text-left font-medium">Nombre</th>
                <th className="py-3 px-4 text-left font-medium">Documento</th>
                <th className="py-3 px-4 text-left font-medium">Tipo</th>
                <th className="py-3 px-4 text-left font-medium">Validado</th>
                <th className="py-3 px-4 text-left font-medium">Estado</th>
                <th className="py-3 px-4 text-left font-medium">Acciones</th>
              </tr>
            </thead>

            <tbody>
              {loading ? (
                <tr>
                  <td className="py-6 px-4 text-slate-600" colSpan={8}>
                    Cargando usuarios…
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td className="py-6 px-4 text-slate-600" colSpan={8}>
                    No encontramos usuarios para tu búsqueda.
                  </td>
                </tr>
              ) : (
                filtered.map((u) => (
                  <tr key={u.id} className="border-t border-slate-100">
                    <td className="py-2.5 px-4 text-slate-800">
                      <div className="max-w-[260px] truncate">{u.email || "—"}</div>
                    </td>

                    <td className="py-2.5 px-4 text-slate-700">
                      {u.phone || "—"}
                    </td>

                    <td className="py-2.5 px-4 text-slate-700">
                      {u.full_name || "—"}
                    </td>

                    <td className="py-2.5 px-4 text-slate-700">
                      {getProfileDocumentType(u) === DOCUMENT_TYPES.PASSPORT ? (
                        <span>
                          Pasaporte {maskIdentifier(u.passport_number) || "—"}
                          {u.document_issuing_country ? ` (${u.document_issuing_country})` : ""}
                        </span>
                      ) : (
                        u.rut || "—"
                      )}
                      {u.nationality ? (
                        <div className="text-[11px] text-slate-400">
                          {getCountryName(u.nationality)}
                        </div>
                      ) : null}
                    </td>

                    <td className="py-2.5 px-4 text-slate-700">
                      {roleLabel(u.user_type || USER_TYPES.STANDARD)}
                    </td>

                    <td className="py-2.5 px-4">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-1 text-xs font-medium ${
                          u.validado
                            ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                            : "bg-slate-100 text-slate-600 border border-slate-200"
                        }`}
                      >
                        {u.validado ? "Validado" : "No validado"}
                      </span>
                    </td>

                    <td className="py-2.5 px-4">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-1 text-xs font-medium ${
                          u.is_blocked
                            ? "bg-red-50 text-red-700 border border-red-200"
                            : "bg-green-50 text-green-700 border border-green-200"
                        }`}
                      >
                        {u.is_blocked ? "Bloqueado" : "Activo"}
                      </span>
                    </td>

                    <td className="py-2.5 px-4">
                      <button
                        onClick={() => openEditModal(u)}
                        className="rounded-lg px-3 py-1.5 text-xs font-semibold border border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                      >
                        Editar
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <p className="mt-4 text-[11px] text-gray-400">
          Tip: tipos de usuario = Free, Standard, Admin. Comisiones dependen de seller_tier (Basic, Pro, Elite).
        </p>
      </div>

      {/* MODAL */}
      {isModalOpen && selectedUser ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-4">
          {/* overlay */}
          <div
            className="absolute inset-0 bg-black/40"
            onClick={saving ? undefined : closeModal}
          />

          {/* card */}
          <div className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl bg-white shadow-xl border border-slate-100 p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Editar usuario</h2>
                <p className="text-sm text-slate-500 mt-1">
                  ID: <span className="font-mono text-[12px]">{selectedUser.id}</span>
                </p>
              </div>

              <button
                onClick={saving ? undefined : closeModal}
                className="rounded-lg px-3 py-1.5 text-sm border border-slate-200 bg-white hover:bg-slate-50"
              >
                Cerrar
              </button>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-3">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Nombre
                </label>
                <input
                  value={editForm.full_name}
                  onChange={handleFormChange("full_name")}
                  disabled={saving}
                  className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>

              {Object.prototype.hasOwnProperty.call(selectedUser, "document_type") ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Nacionalidad
                    </label>
                    <select
                      value={editForm.nationality}
                      onChange={handleFormChange("nationality")}
                      disabled={saving}
                      className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white"
                    >
                      <option value="">No declarada</option>
                      {countryOptions.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Tipo de documento
                    </label>
                    <select
                      value={editForm.document_type}
                      onChange={handleFormChange("document_type")}
                      disabled={saving}
                      className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white"
                    >
                      <option value={DOCUMENT_TYPES.RUT}>RUT</option>
                      <option value={DOCUMENT_TYPES.PASSPORT}>Pasaporte</option>
                    </select>
                  </div>
                </div>
              ) : null}

              {editForm.document_type === DOCUMENT_TYPES.PASSPORT ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Pasaporte
                    </label>
                    <input
                      value={editForm.passport_number}
                      onChange={handleFormChange("passport_number")}
                      disabled={saving}
                      className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      País emisor
                    </label>
                    <select
                      value={editForm.document_issuing_country}
                      onChange={handleFormChange("document_issuing_country")}
                      disabled={saving}
                      className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white"
                    >
                      <option value="">Selecciona</option>
                      {countryOptions.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    RUT
                  </label>
                  <input
                    value={editForm.rut}
                    onChange={handleFormChange("rut")}
                    disabled={saving}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
                  />
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Correo
                </label>
                <input
                  value={editForm.email}
                  onChange={handleFormChange("email")}
                  disabled={saving}
                  className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Teléfono
                </label>
                <input
                  value={editForm.phone}
                  onChange={handleFormChange("phone")}
                  disabled={saving}
                  placeholder="+569..."
                  className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Tipo de usuario
                </label>
                <select
                  value={editForm.user_type}
                  onChange={handleFormChange("user_type")}
                  disabled={saving}
                  className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white"
                >
                  {USER_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2">
                <div>
                  <p className="text-sm font-medium text-slate-800">Estado</p>
                  <p className="text-xs text-slate-500">
                    Si está bloqueado, no debería operar en la plataforma.
                  </p>
                </div>

                <label className="inline-flex items-center gap-2 text-sm">
                  <span className="text-slate-700">
                    {editForm.is_blocked ? "Bloqueado" : "Activo"}
                  </span>
                  <input
                    type="checkbox"
                    checked={editForm.is_blocked}
                    onChange={handleFormChange("is_blocked")}
                    disabled={saving}
                    className="h-4 w-4"
                  />
                </label>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2">
                <div>
                  <p className="text-sm font-medium text-slate-800">Validación manual</p>
                  <p className="text-xs text-slate-500">
                    Marcar sólo cuando el documento y nombre ya fueron revisados por admin.
                    Registrar un pasaporte no valida la cuenta.
                  </p>
                </div>

                <label className="inline-flex items-center gap-2 text-sm">
                  <span className="text-slate-700">
                    {editForm.validado ? "Validado" : "No validado"}
                  </span>
                  <input
                    type="checkbox"
                    checked={editForm.validado}
                    onChange={handleFormChange("validado")}
                    disabled={saving}
                    className="h-4 w-4"
                  />
                </label>
              </div>
            </div>

            {/* Cuenta bancaria / liquidación */}
            <div className="mt-4 rounded-xl border border-slate-200 px-3 py-3">
              <p className="text-sm font-medium text-slate-800">Cuenta bancaria</p>
              {payoutLoading && !payoutAccount ? (
                <p className="text-xs text-slate-500 mt-1">Cargando…</p>
              ) : payoutAccount ? (
                <div className="mt-1 space-y-1 text-xs text-slate-600">
                  <p>
                    {payoutAccount.account_scope === "international" ? "Internacional" : "Nacional"}
                    {payoutAccount.bank_country ? ` · ${getCountryName(payoutAccount.bank_country)}` : ""}
                    {" · "}
                    {payoutAccount.bank_name} · {payoutAccount.account_type} ·{" "}
                    <span className="font-mono">{payoutAccount.account_number}</span>
                  </p>
                  {payoutAccount.swift_bic || payoutAccount.iban ? (
                    <p className="font-mono">
                      {payoutAccount.swift_bic ? `SWIFT ${payoutAccount.swift_bic}` : ""}
                      {payoutAccount.iban ? ` · IBAN ${payoutAccount.iban}` : ""}
                      {payoutAccount.currency ? ` · ${payoutAccount.currency}` : ""}
                    </p>
                  ) : null}
                  <p>
                    Titular: {payoutAccount.holder_name}
                    {payoutAccount.holder_rut
                      ? ` · RUT ${payoutAccount.holder_rut}`
                      : payoutAccount.holder_document_number
                        ? ` · Pasaporte ${maskIdentifier(payoutAccount.holder_document_number)}`
                        : ""}
                  </p>
                  {payoutAccount.account_scope === "international" ? (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <span className="font-semibold">
                        Revisión: {REVIEW_STATUS_LABELS[payoutAccount.payout_review_status] || "—"}
                      </span>
                      <button
                        type="button"
                        onClick={() => reviewPayoutAccount("approved")}
                        disabled={payoutLoading || payoutAccount.payout_review_status === "approved"}
                        className="rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 font-semibold text-emerald-700 disabled:opacity-50"
                      >
                        Aprobar liquidación
                      </button>
                      <button
                        type="button"
                        onClick={() => reviewPayoutAccount("rejected")}
                        disabled={payoutLoading || payoutAccount.payout_review_status === "rejected"}
                        className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 font-semibold text-rose-700 disabled:opacity-50"
                      >
                        Rechazar
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="text-xs text-slate-500 mt-1">Sin cuenta configurada.</p>
              )}
              {payoutMsg ? <p className="text-xs text-slate-700 mt-2">{payoutMsg}</p> : null}
              <p className="text-[11px] text-slate-400 mt-2">
                Aprobar una cuenta internacional confirma que soporte puede pagarle manualmente. Sus
                órdenes nunca entran a lotes de transferencia nacional.
              </p>
            </div>

            {errorMsg ? (
              <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {errorMsg}
              </div>
            ) : null}

            <div className="mt-6 flex items-center justify-end gap-2">
              <button
                onClick={closeModal}
                disabled={saving}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
              >
                Cancelar
              </button>

              <button
                onClick={handleSave}
                disabled={saving}
                className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {saving ? "Guardando…" : "Guardar cambios"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
