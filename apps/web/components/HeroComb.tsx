"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

const HoneyChunk = dynamic(() => import("./HoneyChunk"), { ssr: false });

export function canRun3D(): boolean {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  if (nav.connection?.saveData) return false;
  if ((nav.deviceMemory ?? 8) <= 2 || (nav.hardwareConcurrency ?? 8) <= 2) return false;
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

/** The hero honeycomb: a still photograph first, replaced by the live 3D piece where the device can run it. */
export function HeroComb() {
  const wrap = useRef<HTMLDivElement>(null);
  const [use3D, setUse3D] = useState(false);
  const [ready, setReady] = useState(false);
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    setUse3D(canRun3D());
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.02 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={wrap} className="relative aspect-[13/10] w-full">
      {/* Contact shadow, falling to the left like a single studio light from the right. */}
      <div aria-hidden="true" className="absolute bottom-[7%] left-[-6%] h-[13%] w-[78%] rounded-[50%] bg-[radial-gradient(closest-side,rgba(92,52,8,0.42),rgba(92,52,8,0.12)_60%,transparent)] blur-xl" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/honeycomb-still.jpg"
        alt="A piece of golden honeycomb"
        width={780}
        height={600}
        fetchPriority="high"
        className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-700 [mask-image:radial-gradient(closest-side,#000_82%,transparent)] ${use3D && ready ? "opacity-0" : "opacity-100"}`}
      />
      {use3D && (
        <div className={`absolute inset-0 transition-opacity duration-1000 ${ready ? "opacity-100" : "opacity-0"}`} role="img" aria-label="A piece of golden honeycomb, slowly turning">
          <HoneyChunk active={visible} onReady={() => setTimeout(() => setReady(true), 120)} />
        </div>
      )}
    </div>
  );
}
