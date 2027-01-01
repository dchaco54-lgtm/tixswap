const calendar = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Santiago",
  year: "numeric", month: "2-digit", day: "2-digit",
});

export function chileDay(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? calendar.format(date) : "";
}

export function upcomingEvents(events, now = new Date()) {
  const today = chileDay(now);
  return events.filter(event => event.starts_at && chileDay(event.starts_at) >= today)
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
}

export function normalizeSearch(text) {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
}

export function matchesEvent(event, query) {
  const text = normalizeSearch([event.title || event.name, event.venue || event.location, event.city].join(" "));
  return normalizeSearch(query).split(/\s+/).every(word => text.includes(word));
}
