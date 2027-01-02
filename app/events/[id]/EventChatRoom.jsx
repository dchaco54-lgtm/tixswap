"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";

const topics = { general: "General", fila: "Fila", carpool: "Compartir auto", carrete: "Carrete", fanclub: "Fan club" };
const dates = new Intl.DateTimeFormat("es-CL", { timeZone: "America/Santiago", dateStyle: "short", timeStyle: "short" });
const field = "rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";
const action = "rounded-xl bg-violet-700 px-4 py-2 font-semibold text-white disabled:opacity-50";

function ping(audio) {
  if (!document.hasFocus() || document.hidden || audio?.state !== "running") return;
  const tone = audio.createOscillator();
  const volume = audio.createGain();
  const now = audio.currentTime;
  tone.frequency.setValueAtTime(780, now);
  tone.frequency.exponentialRampToValueAtTime(1120, now + 0.08);
  volume.gain.setValueAtTime(0.05, now);
  volume.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
  tone.connect(volume).connect(audio.destination);
  tone.start();
  tone.stop(now + 0.17);
}

export default function EventChatRoom({ eventId }) {
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState(undefined);
  const audio = useRef(null);
  useEffect(() => {
    function followLink() {
      if (window.location.hash === "#comunidad") {
        setOpen(true);
        document.getElementById("comunidad")?.scrollIntoView();
      }
    }
    followLink();
    window.addEventListener("hashchange", followLink);
    return () => {
      window.removeEventListener("hashchange", followLink);
      audio.current?.close();
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const { data } = createClient().auth.onAuthStateChange((_, current) => setSession(current));
    return () => data.subscription.unsubscribe();
  }, [open]);

  function enableSound() {
    if (window.AudioContext && document.hasFocus()) {
      audio.current ??= new AudioContext();
      audio.current.resume().catch(() => {});
    }
  }

  return (
    <section id="comunidad" className="scroll-mt-24 rounded-2xl border border-violet-100 bg-white p-5 text-slate-800" onPointerDown={enableSound} onKeyDown={enableSound}>
      <button type="button" className="flex w-full items-center justify-between text-left" aria-expanded={open}
        onClick={() => { setOpen(!open); setSession(undefined); }}>
        <span><strong className="block text-xl text-[#1a1333]">Comunidad</strong>
          <span className="text-sm text-slate-600">Coordina la fila, comparte auto o encuentra a otros fans.</span></span>
        <span className="ml-3 font-semibold text-violet-700">{open ? "Cerrar" : "Abrir"}</span>
      </button>
      {open && (session === undefined ? <p>Cargando comunidad…</p> : !session ? (
        <div className="mt-4 rounded-xl bg-violet-50 p-4">
          <p className="mb-3">Crea tu cuenta gratis en Entribe para ver y unirte a la comunidad de este evento.</p>
          <Link href={`/register?redirectTo=${encodeURIComponent("/events/" + eventId + "#comunidad")}`} className="font-semibold text-violet-800">Crear cuenta</Link>
          <Link href={`/login?redirectTo=${encodeURIComponent("/events/" + eventId + "#comunidad")}`} className="ml-4 underline">Iniciar sesión</Link>
        </div>
      ) : <Room key={eventId + session.user.id} eventId={eventId} session={session} audio={audio} />)}
    </section>
  );
}

async function request(path, token, method = "GET", payload) {
  const response = await fetch(path, {
    method, cache: "no-store", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "No se pudo cargar la comunidad.");
  return data;
}

function Room({ eventId, session, audio }) {
  const path = "/api/events/" + eventId + "/chat";
  const token = session.access_token;
  const uid = session.user.id;
  const [info, setInfo] = useState(null);
  const [filter, setFilter] = useState("");
  const [tag, setTag] = useState("general");
  const [body, setBody] = useState("");
  const [report, setReport] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);

  useEffect(() => {
    let live = true;
    async function check() {
      try {
        const data = await request(path, token);
        if (live) setInfo(data);
      } catch {
        if (live) setInfo({ reason: "No se pudo cargar la comunidad." });
      }
    }
    check();
    const timer = setInterval(check, 30000);
    return () => { live = false; clearInterval(timer); };
  }, [path, token, revision]);

  async function submit(event, kind) {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get("reason");
    setBusy(true);
    setNotice("");
    try {
      if (kind === "report") {
        await request(path + "/messages/" + report + "/report", token, "POST", { reason });
        setReport("");
        setNotice("Tu reporte llegó a soporte.");
      } else if (kind === "lock") {
        setInfo(await request(path, token, "PATCH", { locked: !info.room.is_locked }));
      } else {
        await request(path + "/messages", token, "POST", { body, tag });
        setBody("");
        if (filter) setFilter(tag);
        refresh();
      }
    } catch (error) {
      setNotice(error.message);
    } finally {
      setBusy(false);
    }
  }
  if (!info) return <p>Cargando…</p>;
  return (
    <div className="mt-4 space-y-3">
      {info.reason && <p className="rounded-xl bg-slate-50 p-3">{info.reason}</p>}
      {info.room && <>
        {info.admin && <form onSubmit={e => submit(e, "lock")}>
          <button disabled={busy} className="text-sm font-semibold text-red-700">{info.room.is_locked ? "Reabrir comunidad" : "Pausar comunidad"}</button>
        </form>}
        <div className="flex flex-wrap gap-2">
          {Object.entries({ "": "Todos", ...topics }).map(([id, label]) => (
            <button key={id} aria-pressed={filter === id} className={filter === id ? action : field}
              onClick={() => { setFilter(id); setTag(id || "general"); setReport(""); }}>{label}</button>
          ))}
        </div>
        {info.canJoin && <form className="space-y-2" onSubmit={e => submit(e, "send")}>
          <textarea aria-label="Mensaje" required maxLength={600} className={field + " w-full"} value={body}
            onChange={e => setBody(e.target.value)} placeholder="Escribe aquí sin enlaces, compraventa ni datos de contacto." />
          <div className="flex flex-wrap justify-between gap-2">
            <select className={field} aria-label="Tema" value={tag} onChange={e => setTag(e.target.value)}>
              {Object.entries(topics).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <button className={action} disabled={busy || !body.trim()}>Enviar</button>
          </div>
        </form>}
        {report && <form className="flex flex-wrap gap-2 rounded-xl bg-slate-100 p-3" onSubmit={e => submit(e, "report")}>
          <input name="reason" aria-label="Motivo del reporte" required maxLength={400} className={field + " min-w-0 flex-1"} placeholder="¿Qué pasó?" />
          <button className={action} disabled={busy}>Enviar reporte</button>
          <button type="button" onClick={() => setReport("")}>Cancelar</button>
        </form>}
        <p role="status">{notice}</p>
        <Feed key={info.room.id + filter} {...{ path, token, uid, audio, filter, revision, info, setReport }} />
      </>}
    </div>
  );
}

function Feed({ path, token, uid, audio, filter, revision, info, setReport }) {
  const [page, setPage] = useState(null);
  const [cursor, setCursor] = useState("");
  const [error, setError] = useState("");
  const rid = info.room.id;
  useEffect(() => {
    let live = true;
    let sequence = 0;
    async function load(older = "", sound = false) {
      if (document.hidden && !older) return;
      const current = ++sequence;
      try {
        const data = await request(path + "/messages?tag=" + filter + "&cursor=" + older, token);
        if (!live || current !== sequence) return;
        const rect = document.getElementById("comunidad")?.getBoundingClientRect();
        if (sound && rect?.bottom > 0 && rect.top < window.innerHeight) ping(audio.current);
        setError("");
        setPage(previous => {
          if (!previous) return data;
          const combined = older ? [...previous.messages, ...data.messages] : [...data.messages, ...previous.messages];
          return { messages: [...new Map(combined.map(m => [m.id, m])).values()],
            cursor: older ? data.cursor : previous.cursor || (previous.messages.length < 30 ? data.cursor : null) };
        });
        if (older) setCursor("");
      } catch {
        if (live && current === sequence) {
          setPage(null);
          setCursor("");
          setError("No se pudo actualizar la conversación.");
        }
      }
    }
    load(cursor);
    if (cursor) return () => { live = false; };
    const db = createClient();
    const channel = db.channel("community-" + rid + "-" + crypto.randomUUID())
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "event_chat_messages", filter: "room_id=eq." + rid },
        ({ new: message }) => {
          if (!filter || filter === message.tag) load("", message.sender_id !== uid);
        }).subscribe();
    const timer = setInterval(() => load(), 20000);
    const visible = () => load();
    document.addEventListener("visibilitychange", visible);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
      db.removeChannel(channel);
    };
  }, [rid, filter, token, uid, audio, path, revision, cursor]);

  if (!page) return <p>{error || "Cargando mensajes…"}</p>;
  return (
    <div className="max-h-96 divide-y overflow-y-auto" aria-label="Mensajes recientes">
      {!page.messages.length && <p className="py-4 text-slate-600">Aún no hay mensajes en este tema.</p>}
      {page.messages.map(m => (
        <article key={m.id} className="py-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <strong>{uid === m.sender_id ? "Tú" : "Fan " + m.sender_id.slice(0, 8)}</strong>
            {m.badge && <span className="rounded-full bg-emerald-50 px-2 py-1 text-emerald-800">{m.badge === "buyer" ? "Comprador verificado" : "Vendedor verificado"}</span>}
            {info.admin && m.is_flagged && <strong className="text-amber-800">Revisar · Cuenta nueva</strong>}
            <span>{topics[m.tag]}</span><time dateTime={m.created_at}>{dates.format(new Date(m.created_at))}</time>
            <button className="ml-auto underline" onClick={() => { setReport(m.id); requestAnimationFrame(() => document.querySelector('#comunidad input[name="reason"]')?.focus()); }}>Reportar</button>
          </div>
          <p className="mt-1 break-words">{m.body}</p>
        </article>
      ))}
      {page.cursor && <button className="py-3 font-semibold text-violet-700" disabled={!!cursor} onClick={() => setCursor(page.cursor)}>Ver mensajes anteriores</button>}
    </div>
  );
}
