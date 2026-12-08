"use client";

import { useEffect, useRef } from "react";
import cells from "@/lib/cells.json";

/**
 * The hero hive, built from seven separate glass cells cut from the artwork.
 * On load the cells fly in and lock together. As the hero scrolls away (--p from the section)
 * they come apart again, each along its own line out from the honey cell.
 * A full copy of the artwork sits underneath while the hive is whole, for the light on the table.
 */
const GLINTS = [
  { left: 60, top: 15, delay: 0, size: 1 },
  { left: 22, top: 62, delay: 1.7, size: 0.8 },
  { left: 85, top: 40, delay: 3.1, size: 0.9 },
  { left: 46, top: 88, delay: 4.4, size: 0.7 },
];

export function HiveCluster({ lean = false, className = "" }: { lean?: boolean; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!lean || !el || !window.matchMedia("(hover: hover) and (pointer: fine)").matches || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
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
  }, [lean]);

  return (
    <div ref={ref} aria-hidden="true" className={`cluster ${className}`}>
      <div className="cluster__lean">
        <div className="cluster__sway">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/hero-cells.jpg" alt="" width={1848} height={1564} fetchPriority="high" className="cluster__base" />
          {cells.map((c, i) => (
            <span
              key={c.id}
              className="cluster__slot"
              style={{ left: `${c.left}%`, top: `${c.top}%`, width: `${c.width}%`, height: `${c.height}%`, ["--dx" as string]: c.dx, ["--dy" as string]: c.dy, ["--r" as string]: i % 2 ? 1 : -1, ["--i" as string]: i, zIndex: c.id === "hive" ? 3 : 2 }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/cells/${c.id}.webp`} alt="" width={c.w} height={c.h} className="cluster__cell" data-core={c.id === "hive" || undefined} />
            </span>
          ))}
          <span className="cluster__fx">
            <span className="hero-art__glow" />
            <span className="hero-art__rays" />
            <span className="hero-art__sheen" />
            {GLINTS.map((g, i) => (
              <span key={i} className="hero-art__glint" style={{ left: `${g.left}%`, top: `${g.top}%`, animationDelay: `${g.delay}s`, ["--gs" as string]: g.size }} />
            ))}
          </span>
        </div>
      </div>
    </div>
  );
}
