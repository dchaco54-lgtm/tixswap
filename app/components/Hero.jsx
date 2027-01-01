// app/components/Hero.jsx
"use client";

import Link from "next/link";
import EventPoster from "./EventPoster";
import EventAvailability from "./EventAvailability";
import { useEffect, useMemo, useRef, useState } from "react";

export default function Hero({
  featured,
  query,
  onQueryChange,
  suggestions = [],
  isLoading = false,
  onSelectSuggestion,
}) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef(null);

  useEffect(() => {
    const onDocClick = (e) => {
      if (!wrapperRef.current) return;
      if (!wrapperRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  useEffect(() => {
    if ((query || "").trim().length > 0) setOpen(true);
    else setOpen(false);
  }, [query]);

  const hasResults = useMemo(() => (suggestions || []).length > 0, [suggestions]);

  return (
    <section className="relative z-10 bg-[#1a1039] text-white" style={{ backgroundImage: "radial-gradient(ellipse at 85% 40%, #6333b2, transparent 54%), radial-gradient(ellipse at 65% 115%, #8b255f, transparent 43%)" }}>
      <div className="relative mx-auto grid max-w-6xl items-center gap-8 px-4 py-10 md:grid-cols-[1.2fr_1fr] md:gap-14 md:py-16">
        <div className="relative z-10 min-w-0">
          <p className="mb-4 text-xs font-bold uppercase tracking-[0.2em] text-violet-200">Cartelera de Chile</p>
          <h1 className="font-display text-4xl font-extrabold leading-tight sm:text-5xl lg:text-6xl">
            Tu próximo evento <span className="block text-[#ffabc9]">empieza aquí</span>
          </h1>
          <p className="mt-4 text-violet-100">Compra y vende entradas entre personas.</p>
          <form action="/events" role="search" ref={wrapperRef} className="relative mt-6 flex rounded-2xl bg-white p-1.5 shadow-lg"
            onKeyDown={e => { if (e.key === "Escape") setOpen(false); }}
            onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
            <input
              name="q"
              autoComplete="off"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              onFocus={() => query?.trim() && setOpen(true)}
              placeholder="Artista, evento o ciudad"
              aria-label="Buscar eventos"
              className="brand-focus min-w-0 flex-1 rounded-xl px-3 text-base text-[#1a1333]"
            />
            <button type="submit" className="brand-focus rounded-xl bg-[#602ac3] px-4 py-3 font-semibold hover:bg-[#4a1e9e]">Buscar</button>
            {open && (
              <div className="absolute top-full left-0 right-0 mt-2 bg-white border rounded-xl shadow-lg overflow-hidden text-left z-20">
                {isLoading ? (
                  <div className="px-4 py-3 text-sm text-gray-600">
                    Buscando eventos…
                  </div>
                ) : hasResults ? (
                  <ul className="max-h-[38vh] overflow-auto">
                    {suggestions.map((ev) => (
                      <li key={ev.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            onSelectSuggestion?.(ev);
                          }}
                          onMouseDown={e => e.preventDefault()}
                          className="brand-focus w-full px-4 py-3 hover:bg-[#F2ECFF] flex flex-col text-left"
                        >
                          <span className="font-semibold text-gray-900">
                            {ev.title}
                          </span>
                          <span className="text-sm text-gray-600">
                            {ev.meta}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="px-4 py-3 text-sm text-gray-600">
                    No encontré eventos con ese texto.
                  </div>
                )}
              </div>
            )}
          </form>
          <div className="mt-5 flex flex-wrap gap-x-6 gap-y-3 text-sm font-semibold">
            <Link className="brand-focus hover:underline" href="/events">Ver cartelera →</Link>
            <Link className="brand-focus text-violet-200 hover:underline" href="/sell">Vender mi entrada →</Link>
          </div>
        </div>
        {isLoading && <div aria-hidden="true" className="aspect-[4/3] rounded-3xl bg-white/10 motion-safe:animate-pulse" />}
        {featured && (
          <Link href={`/events/${featured.id}`} className="brand-focus block min-w-0 overflow-hidden rounded-3xl bg-white text-[#1a1333] shadow-2xl">
            <EventPoster key={featured.id} event={featured} priority />
            <div className="p-5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm font-bold">
                <span className="text-[#5925ad]">{new Date(featured.starts_at).toLocaleDateString("es-CL", { timeZone: "America/Santiago", day: "numeric", month: "long", year: "numeric" })}</span>
              </div>
              <h2 className="font-display text-xl font-bold leading-tight">{featured.title}</h2>
              <p className="mt-1 text-sm text-slate-600">{[featured.venue, featured.city].filter(Boolean).join(" · ")}</p>
              <div className="mt-3"><EventAvailability event={featured} /></div>
            </div>
          </Link>
        )}
      </div>
    </section>
  );
}
