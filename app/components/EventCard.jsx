// app/components/EventCard.jsx
import EventPoster from "./EventPoster";
import Link from "next/link";
import EventAlertButton from "./EventAlertButton";
import EventAvailability from "./EventAvailability";

function formatEventDate(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return new Intl.DateTimeFormat("es-CL", {
      timeZone: "America/Santiago",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  } catch {
    return String(iso);
  }
}

function getPrimaryCtaLabel(availableTickets) {
  return availableTickets > 0 ? "Ver entradas →" : "Ver evento →";
}

export default function EventCard({ event, showAlert = true }) {
  const title = event?.title || event?.name || "Evento";
  const dateLabel = formatEventDate(event?.starts_at || event?.date);
  const venue = event?.venue || event?.location || "";
  const city = event?.city || "";
  const availableTickets = Number(event.availableTickets ?? event.availableListings ?? 0);
  const hasTickets = availableTickets > 0;
  const eventHref = `/events/${event.id}`;
  const primaryCtaLabel = getPrimaryCtaLabel(availableTickets);

  return (
    <article className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-[#e6e1f1] bg-white shadow-sm transition hover:border-violet-300 hover:shadow-md">
      <Link href={eventHref} prefetch={false} className="flex flex-1 flex-col focus-visible:outline-violet-600">
        <EventPoster event={event} />
        <div className="flex flex-1 flex-col p-4 pb-3">
          <time dateTime={event.starts_at || event.date} className="text-xs font-bold uppercase tracking-wide text-[#6331bb]">{dateLabel}</time>
          <h3 className="font-display mt-2 break-words text-lg font-bold leading-tight text-[#1a1333]">{title}</h3>
          <p className="mt-1.5 text-sm text-slate-600">{[venue, city && !venue.endsWith(city) && city].filter(Boolean).join(" · ")}</p>
          <div className="mt-auto pt-4">
            <EventAvailability event={event} />
          </div>
        </div>
      </Link>
      <div className="mx-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 py-3">
        <Link prefetch={false} href={eventHref} className="brand-focus text-sm font-semibold text-[#4a1e9e] hover:underline">
          {primaryCtaLabel}
        </Link>
        {!hasTickets && showAlert ? (
          <EventAlertButton
            eventId={event?.id}
            eventName={title}
            compact
            hideHelper
            allowUnsubscribe={false}
          />
        ) : null}
      </div>
    </article>
  );
}
