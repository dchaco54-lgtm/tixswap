"use client";

import { useState } from "react";
import Link from "next/link";
import EventCard from "./EventCard";

export default function EventGrid({ title = "Eventos destacados", events = [], loading = false }) {
  const [limit, setLimit] = useState(8);
  const topEvents = events.slice(0, limit);

  return (
    <section className="max-w-6xl mx-auto px-4 py-12">
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-display text-2xl font-bold text-[#1A1333] md:text-3xl">{title}</h2>

        <Link
          href="/events"
          className="brand-focus rounded text-sm font-semibold text-[#4A1E9E] hover:underline"
        >
          Todos los eventos →
        </Link>
      </div>

      {loading && <p role="status" className="mt-6">Cargando cartelera…</p>}
      {!loading && !topEvents.length && <p className="mt-6">Aún no hay fechas anunciadas.</p>}
      <div id="home-events" className="mt-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        {topEvents.map((event) => (
          <EventCard key={event.id} event={event} />
        ))}
      </div>
      {events.length > 0 && (
        <div className="mt-8 flex flex-col items-center gap-3">
          <p role="status" className="text-sm text-slate-600">{topEvents.length} de {events.length} fechas</p>
          {limit < events.length && (
            <button type="button" aria-controls="home-events" className="tix-action min-w-48"
              onClick={() => setLimit(value => value + 8)}>
              Ver más <span aria-hidden="true">↓</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}
