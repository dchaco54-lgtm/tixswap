"use client";

import { useState } from "react";
import Image from "next/image";

export default function EventPoster({ event, priority = false }) {
  const [failed, setFailed] = useState("");
  const src = (event.image_url || event.poster_url || event.cover_image || "").trim();
  return (
    <div className="relative isolate aspect-[2/1] overflow-hidden bg-gradient-to-br from-[#361879] via-[#6827ba] to-[#e14f93]" aria-hidden="true">
      {src && failed !== src ? (
        <>
          <div className="absolute -inset-5 bg-cover bg-center opacity-60 blur-xl"
            style={{ backgroundImage: 'url(' + JSON.stringify(src) + ')' }} />
          <Image src={src} alt="" fill unoptimized priority={priority}
            className="object-contain" onError={() => setFailed(src)} />
        </>
      ) : (
        <span className="absolute inset-0 grid place-items-center text-5xl font-black text-white/90">
          {(event.title || event.name || "TixSwap").split(/\s+/).slice(0, 2).map(word => word[0]).join("")}
        </span>
      )}
    </div>
  );
}
