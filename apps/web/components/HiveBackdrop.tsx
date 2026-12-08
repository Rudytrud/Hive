"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * The hive stays with you: a large, soft copy of the glass cells fixed behind every page.
 * On the homepage it is hidden while the crisp hero artwork is on screen and comes up as that
 * dissolves, so the hero seems to sink back into the page. It drifts and turns slowly with scroll.
 * Purely decorative: no pointer events, hidden from assistive tech, still under reduced motion.
 */
export function HiveBackdrop() {
  const pathname = usePathname();
  const ref = useRef<HTMLDivElement>(null);
  const home = pathname === "/";

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    const update = () => {
      frame = 0;
      const vh = window.innerHeight;
      const s = reduced.matches ? 0 : window.scrollY / vh; // screens scrolled
      // On the homepage: invisible at the top, fully in by 0.9 of a screen.
      const show = home ? Math.min(1, Math.max(0, (window.scrollY / vh - 0.25) / 0.65)) : 1;
      el.style.setProperty("--s", s.toFixed(4));
      el.style.setProperty("--show", show.toFixed(4));
    };
    const request = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", request, { passive: true });
    window.addEventListener("resize", request);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", request);
      window.removeEventListener("resize", request);
    };
  }, [home]);

  return (
    <div ref={ref} aria-hidden="true" className="hive-backdrop pointer-events-none fixed inset-0 -z-10 overflow-hidden" style={{ ["--show" as string]: home ? 0 : 1 }}>
      <div className="hive-backdrop__art">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/hero-cells.jpg" alt="" width={1848} height={1564} loading="lazy" className="h-full w-full object-contain" />
      </div>
    </div>
  );
}
