// app/events/page.jsx
"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";

import EventCard from "../components/EventCard";
import { chileDay, matchesEvent, upcomingEvents } from "@/lib/eventCatalog";

const PAGE_SIZE = 12;
const MONTH = new Intl.DateTimeFormat("es-CL", {
  timeZone: "America/Santiago", month: "long", year: "numeric",
});

export default function EventsPage() {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [searchQuery, setSearchQuery] = useState("");

  const [month, setMonth] = useState("");
  const [city, setCity] = useState("");
  const [onlyTickets, setOnlyTickets] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);

  useEffect(() => {
    setSearchQuery(new URLSearchParams(window.location.search).get("q") || "");
    const load = async () => {
      try {
        setLoading(true);
        setErrorMsg("");

        const res = await fetch("/api/events", { cache: "no-store" });
        const json = await res.json().catch(() => ({}));


        if (!res.ok) {
          throw new Error(json?.details || json?.error || "No se pudieron cargar los eventos.");
        }

        setEvents(Array.isArray(json.events) ? json.events : []);
      } catch (e) {
        console.error('[Events] Error:', e);
        setErrorMsg(e?.message || "No se pudieron cargar los eventos.");
        setEvents([]);
      } finally {
        setLoading(false);
      }
    };

    load();
  }, []);

  const upcoming = useMemo(() => upcomingEvents(events), [events]);
  const cities = useMemo(() => [...new Set(upcoming.map(e => e.city).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "es")), [upcoming]);
  const months = useMemo(() => new Map(upcoming.map(e => [
    chileDay(e.starts_at).slice(0, 7), MONTH.format(new Date(e.starts_at)),
  ])), [upcoming]);
  const filtered = upcoming.filter(e =>
    (!month || chileDay(e.starts_at).startsWith(month)) &&
    (!city || city === e.city) &&
    (!onlyTickets || e.availableTickets > 0) &&
    matchesEvent(e, searchQuery)
  );

  function clearFilters() {
    setSearchQuery("");
    setMonth("");
    setCity("");
    setOnlyTickets(false);
    setLimit(PAGE_SIZE);
    window.history.replaceState(window.history.state, "", "/events");
  }

  const field = "brand-focus w-full min-w-0 rounded-xl border border-violet-100 bg-white px-4 py-3 text-base text-slate-900";
  return (
    <main className="mx-auto max-w-6xl px-4 py-8 md:py-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <Link href="/" className="brand-focus text-sm font-semibold text-[#5925ad]">← Inicio</Link>
          <h1 className="font-display mt-3 text-4xl font-extrabold text-[#1a1333]">Cartelera de eventos</h1>
        </div>
        <Link href="/sell" className="brand-focus rounded-full bg-[#602ac3] px-5 py-3 text-sm font-semibold text-white hover:bg-[#4a1e9e]">Vender mi entrada</Link>
      </div>
      <div className="my-6 grid grid-cols-2 gap-3 rounded-2xl bg-[#eee8fc] p-3 md:grid-cols-[2fr_1fr_1fr_auto]"
        onChange={() => setLimit(PAGE_SIZE)}>
        <input type="search" aria-label="Buscar eventos" placeholder="Artista, recinto o ciudad"
          value={searchQuery} onChange={e => setSearchQuery(e.target.value)}
          className={field + " col-span-2 md:col-span-1"} />
        <select aria-label="Mes" value={month} className={field} onChange={e => setMonth(e.target.value)}>
          <option value="">Todos los meses</option>
          {[...months].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <select aria-label="Ciudad" value={city} className={field} onChange={e => setCity(e.target.value)}>
          <option value="">Todo Chile</option>
          {cities.map(name => <option key={name}>{name}</option>)}
        </select>
        <label className="col-span-2 flex cursor-pointer items-center gap-2 px-2 py-2 text-sm font-semibold text-[#4a1e9e] md:col-span-1">
          <input type="checkbox" checked={onlyTickets} onChange={e => setOnlyTickets(e.target.checked)}
            className="h-5 w-5 accent-[#5925ad]" /> Con entradas
        </label>
      </div>
      {loading ? <p role="status">Cargando cartelera…</p> : errorMsg ? (
        <p role="alert">No pudimos cargar la cartelera. <button className="underline" onClick={() => window.location.reload()}>Reintentar</button></p>
      ) : (
        <>
          <div className="mb-5 flex items-center justify-between gap-3">
            <p role="status" className="text-sm text-slate-600">{filtered.length} {filtered.length === 1 ? "fecha" : "fechas"}</p>
            {(month || city || searchQuery || onlyTickets) && (
              <button className="brand-focus text-sm font-semibold text-[#5925ad]" onClick={clearFilters}>Limpiar filtros</button>
            )}
          </div>
          {!filtered.length && <p className="py-10 text-center">No encontramos eventos con esos filtros. Prueba con otra fecha o ciudad.</p>}
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filtered.slice(0, limit).map(event => <EventCard key={event.id} event={event} showAlert={false} />)}
          </div>
          {limit < filtered.length && (
            <div className="mt-8 text-center">
              <button className="tix-action min-w-48" onClick={() => setLimit(value => value + PAGE_SIZE)}>Ver más eventos</button>
            </div>
          )}
        </>
      )}
    </main>
  );
}
