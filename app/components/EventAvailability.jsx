import { formatCLP } from "@/lib/format";

export default function EventAvailability({ event }) {
  const count = Number(event.availableTickets ?? event.availableListings ?? 0);
  const price = Number(event.minTicketPrice);
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
      <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 ${count > 0
        ? "bg-emerald-100 text-emerald-900"
        : "bg-slate-100 text-slate-600"}`}>
        <span aria-hidden="true" className={`h-2 w-2 rounded-full ${count > 0 ? "bg-emerald-600" : "bg-slate-400"}`} />
        {count > 0
          ? count === 1 ? "1 entrada disponible" : `${count} entradas disponibles`
          : "Sin entradas publicadas"}
      </span>
      {count > 0 && Number.isFinite(price) && price > 0 && (
        <span className="text-sm font-bold text-[#4a1e9e]">Desde {formatCLP(price)}</span>
      )}
    </div>
  );
}
