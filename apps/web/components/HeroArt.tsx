"use client";

import { useEffect, useRef } from "react";

/**
 * The hero artwork, alive: it sways and breathes, the honey cell glows, light sweeps across the
 * glass and small glints catch on its edges. Nested layers keep the motions from fighting:
 * outer develops on load, middle zooms as the hero scrolls away (reads --p from the section),
 * inner sways and leans a few pixels toward the pointer on devices with a mouse.
 */
const GLINTS = [
  { left: 60, top: 15, delay: 0, size: 1 },
  { left: 22, top: 62, delay: 1.7, size: 0.8 },
  { left: 85, top: 40, delay: 3.1, size: 0.9 },
  { left: 46, top: 88, delay: 4.4, size: 0.7 },
];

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
        <div className="hero-art__lean absolute inset-0">
          <div className="hero-art__sway absolute bottom-0 right-[-3%] aspect-[1848/1564] h-[86%] [mask-image:linear-gradient(90deg,transparent,#000_24%),linear-gradient(180deg,transparent_4%,#000_22%)] [mask-composite:intersect]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/hero-cells.jpg" alt="" width={1848} height={1564} fetchPriority="high" className="absolute inset-0 h-full w-full" />
            <span className="hero-art__glow" />
            <span className="hero-art__rays" />
            <span className="hero-art__sheen" />
            {GLINTS.map((g, i) => (
              <span key={i} className="hero-art__glint" style={{ left: `${g.left}%`, top: `${g.top}%`, animationDelay: `${g.delay}s`, ["--gs" as string]: g.size }} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
