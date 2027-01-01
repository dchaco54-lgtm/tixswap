import EventPoster from "./EventPoster";

export default function EventBanner({ title, subtitle, imageUrl, heading = true }) {
  const Heading = heading ? "h1" : "h2";
  return (
    <div className="tix-stage grid items-center overflow-hidden rounded-3xl shadow-sm md:grid-cols-[2fr_3fr]">
      <EventPoster event={{ title, image_url: imageUrl }} priority />
      <div className="min-w-0 p-5 md:p-8">
        <Heading className="font-display break-words text-2xl font-bold leading-tight md:text-3xl">{title}</Heading>
        {subtitle && <p className="mt-3 text-sm leading-relaxed text-violet-100 md:text-base">{subtitle}</p>}
      </div>
    </div>
  );
}
