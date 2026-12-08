"use client";

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";

type Mode = "exit" | "enter" | "pin" | "cross";

/**
 * Writes scroll progress for its own section into the CSS variable --p (0 to 1) and lets CSS do the rest.
 * No React re-renders, no scroll-jacking: the page scrolls natively and the section reads its position.
 *   exit  : 0 at the top of the page, 1 when the section has scrolled away (hero zoom-out)
 *   enter : 0 as the section's top meets the bottom of the screen, 1 when it is settled
 *   cross : 0 when the section's middle is low on the screen, 1 once it has risen past the centre
 *   pin   : for a tall section with a sticky child; 0 when it pins, 1 when it releases
 * Reduced motion gets the finished state. `stillBelow` does the same on narrow screens.
 */
export function ScrollScene({ mode, children, className, style, stillBelow = 0, onStep, steps = 0, id, label }: { mode: Mode; children: ReactNode; className?: string; style?: CSSProperties; stillBelow?: number; onStep?: (step: number) => void; steps?: number; id?: string; label?: string }) {
  const ref = useRef<HTMLElement>(null);
  const lastStep = useRef<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    const update = () => {
      frame = 0;
      const vh = window.innerHeight;
      const rect = el.getBoundingClientRect();
      const still = reduced.matches || window.innerWidth < stillBelow;
      let p: number;
      if (still) p = mode === "exit" ? 0 : 1;
      else if (mode === "exit") p = -rect.top / Math.max(1, rect.height);
      else if (mode === "enter") p = (vh - rect.top) / (vh * 0.8);
      else if (mode === "cross") p = (vh * 0.88 - (rect.top + rect.height / 2)) / (vh * 0.46);
      else p = -rect.top / Math.max(1, rect.height - vh);
      p = Math.min(1, Math.max(0, p));
      el.style.setProperty("--p", p.toFixed(4));
      el.toggleAttribute("data-still", still);
      if (onStep && steps > 0) {
        const step = still ? -1 : Math.min(steps - 1, Math.floor(p * steps));
        if (step !== lastStep.current) {
          lastStep.current = step;
          onStep(step);
        }
      }
    };
    const request = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", request, { passive: true });
    window.addEventListener("resize", request);
    reduced.addEventListener("change", request);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", request);
      window.removeEventListener("resize", request);
      reduced.removeEventListener("change", request);
    };
  }, [mode, stillBelow, onStep, steps]);

  return (
    <section ref={ref} id={id} aria-label={label} className={className} style={{ ["--p" as string]: mode === "exit" ? 0 : 1, ...style }}>
      {children}
    </section>
  );
}
