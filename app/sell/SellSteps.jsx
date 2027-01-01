const labels = ["Detalles", "Archivo", "Confirmar"];

export default function SellSteps({ step }) {
  return (
    <div className="tix-stage mb-6 rounded-2xl px-2 py-5 sm:p-7">
      <ol aria-label="Pasos de publicación" className="grid grid-cols-3">
        {labels.map((label, index) => (
          <li key={label} aria-current={step === index + 1 ? "step" : undefined}
            className="relative flex flex-col items-center gap-2 text-xs font-semibold sm:text-base">
            {index > 0 && <span aria-hidden="true" className={`absolute right-[70%] top-5 h-0.5 w-3/5 ${index < step ? "bg-white" : "bg-white/30"}`} />}
            <span className={`grid h-10 w-10 place-items-center rounded-full text-base ${index + 1 === step
              ? "bg-white text-[#4a1e9e] ring-4 ring-white/20" : "bg-white/15"}`}>
              {index + 1 < step ? "✓" : index + 1}
            </span>
            {label}
          </li>
        ))}
      </ol>
    </div>
  );
}
