"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { hexPoints } from "./Logo";

export interface HoneyCell {
  mint: string;
  symbol: string;
  name: string;
}

const Honeycomb3D = dynamic(() => import("./Honeycomb3D"), { ssr: false });

const SQ3 = Math.sqrt(3);
const RING1: Array<[number, number]> = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]];
const RING2: Array<[number, number]> = [[2, 0], [1, 1], [0, 2], [-1, 2], [-2, 2], [-2, 1], [-2, 0], [-1, -1], [0, -2], [1, -2], [2, -2], [2, -1]];

/** Flat honeycomb: the server render, the reduced-motion view and the low-power fallback. */
function StaticComb({ cells }: { cells: HoneyCell[] }) {
  const s = 46;
  const xy = ([q, r]: [number, number]): [number, number] => [260 + s * SQ3 * (q + r / 2), 215 + s * 1.5 * r];
  return (
    <svg viewBox="0 0 520 430" className="h-full w-full" role="img" aria-label="Honeycomb with $HIVE at the centre and open cells for paired tokens around it">
      {RING2.map((c, i) => {
        const [x, y] = xy(c);
        const cell = cells[6 + i];
        return <polygon key={`o${i}`} points={hexPoints(x, y, s - 5)} fill={cell ? "#232321" : "none"} stroke="#2a2a28" strokeWidth="1.5" />;
      })}
      {RING1.map((c, i) => {
        const [x, y] = xy(c);
        const cell = cells[i];
        return (
          <g key={`i${i}`}>
            <polygon points={hexPoints(x, y, s - 5)} fill={cell ? "#2b2a27" : "#1a1a19"} stroke="#3a3936" strokeWidth="1.5" />
            {cell && (
              <text x={x} y={y + 4} textAnchor="middle" fontSize="12" fontWeight="600" fill="#F5F2EA">
                ${cell.symbol.slice(0, 6)}
              </text>
            )}
          </g>
        );
      })}
      <polygon points={hexPoints(260, 215, s - 5)} fill="#F5B82E" />
      <text x="260" y="220" textAnchor="middle" fontSize="13" fontWeight="650" fill="#141414">
        $HIVE
      </text>
    </svg>
  );
}

function canRun3D(): boolean {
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

export function HoneycombHero({ cells }: { cells: HoneyCell[] }) {
  const router = useRouter();
  const wrap = useRef<HTMLDivElement>(null);
  const [use3D, setUse3D] = useState(false);
  const [ready, setReady] = useState(false);
  const [visible, setVisible] = useState(true);
  const [index, setIndex] = useState<number | null>(null);

  useEffect(() => {
    setUse3D(canRun3D());
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.05 });
    io.observe(el);
    const onVis = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVis);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  useEffect(() => {
    if (!use3D) return;
    const id = setTimeout(() => setReady(true), 60);
    return () => clearTimeout(id);
  }, [use3D]);

  // index 0 is $HIVE, 1..18 are token slots.
  const cell = index !== null && index > 0 ? cells[index - 1] ?? null : null;
  const caption =
    index === null
      ? cells.length === 0
        ? "Each open cell is a slot for a token paired to $HIVE."
        : "Hover or tap a cell to see its token."
      : index === 0
        ? "$HIVE, the token every other cell is paired to."
        : cell
          ? `${cell.name} ($${cell.symbol})`
          : "Open cell. No token is paired here yet.";

  return (
    <div className="relative">
      <div ref={wrap} className="relative aspect-[52/43] w-full touch-pan-y">
        <div className={`absolute inset-0 transition-opacity duration-700 ${use3D && ready ? "opacity-0" : "opacity-100"}`} aria-hidden={use3D && ready}>
          <StaticComb cells={cells} />
        </div>
        {use3D && (
          <div className={`absolute inset-0 transition-opacity duration-700 ${ready ? "opacity-100" : "opacity-0"}`}>
            <Honeycomb3D
              cells={cells}
              active={visible}
              onHover={setIndex}
              onSelect={(i) => {
                const picked = i > 0 ? cells[i - 1] : null;
                const hoverCapable = window.matchMedia("(hover: hover)").matches;
                // With a mouse, a click opens the token. On touch, the first tap selects and the link below opens it.
                if (picked && hoverCapable) router.push(`/coins/${picked.mint}`);
                else setIndex(i);
              }}
            />
          </div>
        )}
      </div>
      <p aria-live="polite" className="mt-2 min-h-6 text-center text-sm text-muted lg:text-left">
        {caption}
        {cell && (
          <>
            {" "}
            <Link href={`/coins/${cell.mint}`} className="text-ivory underline">
              Open token page
            </Link>
          </>
        )}
      </p>
    </div>
  );
}
