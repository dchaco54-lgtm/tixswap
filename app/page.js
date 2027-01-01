// app/page.js
"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Hero from "./components/Hero";
import EventGrid from "./components/EventGrid";
import Categories from "./components/Categories";
import CTA from "./components/CTA";
import Footer from "./components/Footer";
import { matchesEvent, upcomingEvents } from "@/lib/eventCatalog";

function formatMeta(event) {
  const venue = event?.venue || event?.location || "";
  const city = event?.city || "";
  let dateLabel = "";
  try {
    if (event?.starts_at) {
      dateLabel = new Intl.DateTimeFormat("es-CL", {
        timeZone: "America/Santiago",
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      }).format(new Date(event.starts_at));
    }
  } catch {}

  const parts = [dateLabel, venue, city].filter(Boolean);
  return parts.join(" · ");
}

export default function HomePage() {
  const router = useRouter();

  const [failed, setFailed] = useState(false);
  const [events, setEvents] = useState([]);
  const [eventsLoading, setEventsLoading] = useState(true);

  const [query, setQuery] = useState("");

  // Load events (para buscador y destacados)
  useEffect(() => {
    const loadEvents = async () => {
      setEventsLoading(true);
      try {
        const res = await fetch("/api/events", { cache: "no-store" });
        const json = await res.json().catch(() => ({}));

        if (!res.ok) {
          throw new Error(json?.details || json?.error || "No se pudieron cargar los eventos.");
        }

        const sorted = upcomingEvents(Array.isArray(json?.events) ? json.events : []);
        setEvents(sorted);
      } catch (error) {
        console.error("[Home] loadEvents error:", error);
        setFailed(true);
      }

      setEventsLoading(false);
    };

    loadEvents();
  }, []);

  const suggestions = useMemo(() => {
    const q = query.trim();
    if (!q) return [];

    const matches = (events || [])
      .filter(ev => matchesEvent(ev, q))
      .slice(0, 8)
      .map((ev) => ({
        id: ev.id,
        title: ev?.title || ev?.name || "Evento",
        meta: formatMeta(ev),
      }));

    return matches;
  }, [query, events]);

  const featured = events.find(event => event.availableTickets > 0) || events[0];

  return (
    <main className="min-h-screen">
      <Hero
        query={query}
        onQueryChange={setQuery}
        suggestions={suggestions}
        isLoading={eventsLoading}
        featured={featured}
        onSelectSuggestion={ev => router.push(`/events/${ev.id}`)}
      />

      {failed ? (
        <p role="alert" className="p-8 text-center">No pudimos cargar los eventos. <a className="underline" href="/events">Reintentar</a></p>
      ) : (
        <EventGrid title="Próximos eventos" events={events} loading={eventsLoading} />
      )}

      <section id="como-funciona" className="scroll-mt-24">
        <div id="how-it-works" className="h-0" />
        <Categories />
      </section>
      <CTA />
      <Footer />
    </main>
  );
}
