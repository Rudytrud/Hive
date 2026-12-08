"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * Page changes are covered by a wall of hexagonal cells that turn over in 3D, spreading
 * from where the visitor clicked, then turn away to reveal the next page.
 * Skipped entirely for reduced motion, modified clicks, external links and same-page anchors.
 */
type Phase = "idle" | "cover" | "reveal";
const COVER_MS = 520;
const REVEAL_MS = 620;

export function PageTransition() {
  const router = useRouter();
  const pathname = usePathname();
  const [phase, setPhase] = useState<Phase>("idle");
  const [origin, setOrigin] = useState<[number, number]>([0.5, 0.5]);
  const [box, setBox] = useState<[number, number]>([0, 0]);
  const pending = useRef<string | null>(null);
  const from = useRef(pathname);

  const start = useCallback(
    (href: string, x: number, y: number) => {
      setBox([window.innerWidth, window.innerHeight]);
      setOrigin([x / window.innerWidth, y / window.innerHeight]);
      pending.current = href;
      from.current = window.location.pathname;
      setPhase("cover");
      window.setTimeout(() => router.push(href), COVER_MS);
      // If the route never changes (failed navigation), do not leave the page covered.
      window.setTimeout(() => pending.current === href && setPhase((p) => (p === "cover" ? "reveal" : p)), COVER_MS + 4000);
    },
    [router],
  );

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname.startsWith("/api/")) return;
      if (url.pathname === window.location.pathname) return; // same page: let hash and query links behave normally
      // Capture phase: stop the link's own navigation so the cover can play first.
      e.preventDefault();
      e.stopPropagation();
      if (pending.current) return;
      start(url.pathname + url.search + url.hash, e.clientX || window.innerWidth / 2, e.clientY || window.innerHeight / 2);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [start]);

  useEffect(() => {
    if (phase === "cover" && pathname !== from.current) setPhase("reveal");
  }, [pathname, phase]);

  useEffect(() => {
    if (phase !== "reveal") return;
    const id = window.setTimeout(() => {
      pending.current = null;
      setPhase("idle");
    }, REVEAL_MS + 80);
    return () => window.clearTimeout(id);
  }, [phase]);

  const tiles = useMemo(() => {
    const [w, h] = box;
    if (!w) return [];
    const size = w < 700 ? 74 : 112; // centre-to-vertex
    const tw = Math.sqrt(3) * size;
    const out: Array<{ x: number; y: number; d: number }> = [];
    const ox = origin[0] * w;
    const oy = origin[1] * h;
    const far = Math.hypot(Math.max(ox, w - ox), Math.max(oy, h - oy));
    for (let row = -1; row * 1.5 * size < h + size; row++) {
      for (let col = -1; col * tw < w + tw; col++) {
        const x = col * tw + (row % 2 ? tw / 2 : 0);
        const y = row * 1.5 * size;
        out.push({ x, y, d: Math.hypot(x - ox, y - oy) / far });
      }
    }
    return out.map((t) => ({ ...t, size, tw }));
  }, [box, origin]);

  if (phase === "idle") return null;
  return (
    <div aria-hidden="true" className="pointer-events-auto fixed inset-0 z-[100] overflow-hidden" style={{ perspective: "1400px" }}>
      {tiles.map((t, i) => (
        <span
          key={i}
          className="absolute block"
          style={{
            left: t.x - t.tw / 2 - 1,
            top: t.y - t.size - 1,
            width: t.tw + 2,
            height: t.size * 2 + 2,
            clipPath: "var(--hex-clip)",
            background: "#5a4312",
            backfaceVisibility: "hidden",
            animation:
              phase === "cover"
                ? `cell-cover ${COVER_MS * 0.62}ms cubic-bezier(0.16,1,0.3,1) ${t.d * COVER_MS * 0.38}ms both`
                : `cell-reveal ${REVEAL_MS * 0.6}ms cubic-bezier(0.7,0,0.84,0) ${(1 - t.d) * REVEAL_MS * 0.4}ms both`,
          }}
        >
          <span className="absolute inset-[1.5px] block" style={{ clipPath: "var(--hex-clip)", background: "linear-gradient(160deg,#262523 0%,#161615 45%,#0d0d0c 100%)" }} />
        </span>
      ))}
    </div>
  );
}
