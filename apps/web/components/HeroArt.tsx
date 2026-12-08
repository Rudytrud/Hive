"use client";

import { useEffect, useRef } from "react";

/**
 * The hero artwork. Three nested layers so the motions never fight:
 * outer settles in on load, middle zooms as the hero scrolls away (reads --p from the section),
 * inner drifts slowly and leans a few pixels toward the pointer on devices with a mouse.
 */
export function HeroArt() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !window.matchMedia("(hover: hover) and (pointer: fine)").matches || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    let tx = 0;
    let ty = 0;
    let x = 0;
    let y = 0;
    const tick = () => {
      x += (tx - x) * 0.06;
      y += (ty - y) * 0.06;
      el.style.setProperty("--mx", x.toFixed(4));
      el.style.setProperty("--my", y.toFixed(4));
      frame = Math.abs(tx - x) + Math.abs(ty - y) > 0.001 ? requestAnimationFrame(tick) : 0;
    };
    const onMove = (e: PointerEvent) => {
      tx = e.clientX / window.innerWidth - 0.5;
      ty = e.clientY / window.innerHeight - 0.5;
      if (!frame) frame = requestAnimationFrame(tick);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div ref={ref} aria-hidden="true" className="hero-art pointer-events-none absolute inset-y-0 right-0 hidden w-[60%] lg:block">
      <div className="hero-art__zoom absolute inset-0">
        <div className="hero-art__drift absolute inset-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/hero-cells.jpg" alt="" width={1848} height={1564} fetchPriority="high" className="absolute bottom-0 right-[-3%] h-[86%] w-auto max-w-none [mask-image:linear-gradient(90deg,transparent,#000_24%),linear-gradient(180deg,transparent_4%,#000_22%)] [mask-composite:intersect]" />
        </div>
      </div>
    </div>
  );
}
