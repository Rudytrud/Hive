"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { PROTOCOL } from "@/lib/env";
import { canRun3D } from "./HeroComb";
import type { SceneToken } from "./HiveScene";
import { hexPoints } from "./Logo";

const HiveScene = dynamic(() => import("./HiveScene"), { ssr: false });

const STAGES = [
  { name: "Trading", title: "It starts with a trade.", body: "People buy and sell $HIVE and the tokens paired to it. Nothing else has to happen for the engine to run." },
  { name: "Creator fees", title: "Every trade pays a fee.", body: `All of $HIVE's creator fees, and ${PROTOCOL.treasuryFeeSharePct}% of the fees from tokens launched here, are routed to one place.` },
  { name: "Treasury", title: "Fees gather in a vault no one can empty.", body: "The treasury is owned by a program. It has no withdraw function: funds can only leave to buy tokens that are then burned." },
  { name: "Selection", title: "Three tokens are chosen.", body: `Paired tokens are ranked by real buyers and the volume behind them. The top ${PROTOCOL.targets} are committed on-chain before a single buy.` },
  { name: "Buybacks", title: "The vault buys.", body: `${PROTOCOL.hiveSharePct}% buys $HIVE. The other ${PROTOCOL.ecosystemSharePct}% is split evenly across the chosen three.` },
  { name: "Burns", title: "Then it burns everything it bought.", body: "Supply leaves for good, in the same cycle, with a transaction anyone can check. Then the cycle begins again." },
];

/** Still comb for reduced motion, data-saver and low-power devices. */
function StillComb() {
  const s = 46;
  const SQ3 = Math.sqrt(3);
  const cells: Array<[number, number, number]> = [];
  for (let q = -5; q <= 5; q++) for (let r = Math.max(-5, -q - 5); r <= Math.min(5, -q + 5); r++) cells.push([q, r, Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r))]);
  return (
    <svg viewBox="0 0 900 700" preserveAspectRatio="xMidYMid slice" className="h-full w-full" aria-hidden="true">
      <g transform="translate(600 350)">
        {cells.map(([q, r, ring]) => (
          <polygon key={`${q},${r}`} points={hexPoints(s * SQ3 * (q + r / 2), s * 1.5 * r, s - 3)} fill={ring === 0 ? "#F5B82E" : "#EAD9B8"} stroke="#D98A16" strokeWidth="1" opacity={ring === 0 ? 1 : Math.max(0.15, 1 - ring * 0.16)} />
        ))}
        <text x="0" y="5" textAnchor="middle" fontSize="13" fontWeight="700" fill="#141414">
          $HIVE
        </text>
      </g>
    </svg>
  );
}

/** Six screens. The scene stays put while the copy scrolls past; scroll position drives the camera and the comb. */
export function HomeJourney({ tokens }: { tokens: SceneToken[] }) {
  const router = useRouter();
  const journey = useRef<HTMLDivElement>(null);
  const stageRef = useRef(0);
  const [use3D, setUse3D] = useState(false);
  const [ready, setReady] = useState(false);
  const [inView, setInView] = useState(false);
  const [activeStage, setActiveStage] = useState(0);
  const [slot, setSlot] = useState<number | null>(null);

  useEffect(() => {
    setUse3D(canRun3D());
    const onScroll = () => {
      const el = journey.current;
      if (!el) return;
      const vh = window.innerHeight;
      const rect = el.getBoundingClientRect();
      // Stage 1 when the first screen is pinned, 6 on the last; 0 while the section is still arriving.
      const stage = Math.min(6, Math.max(0, 1 - rect.top / vh));
      stageRef.current = stage;
      setActiveStage(Math.round(stage));
      setInView(rect.top < vh && rect.bottom > 0 && document.visibilityState === "visible");
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    document.addEventListener("visibilitychange", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      document.removeEventListener("visibilitychange", onScroll);
    };
  }, []);

  const token = slot && slot > 0 ? tokens[slot - 1] ?? null : null;
  const pinned = inView && activeStage >= 1 && (journey.current?.getBoundingClientRect().bottom ?? 0) > (typeof window === "undefined" ? 0 : window.innerHeight * 0.6);

  return (
    <div ref={journey} className="relative border-t border-ink" id="how-it-works">
      <div className="pointer-events-none sticky top-0 h-[100svh] w-full overflow-hidden" style={{ marginBottom: "-100svh" }}>
        <div className={`absolute inset-0 transition-opacity duration-1000 ${use3D && ready ? "opacity-0" : "opacity-100"}`}>
          <StillComb />
        </div>
        {use3D && (
          <div className={`pointer-events-auto absolute inset-0 transition-opacity duration-[1200ms] ${ready ? "opacity-100" : "opacity-0"}`}>
            <HiveScene
              stageRef={stageRef}
              tokens={tokens}
              active={inView}
              onReady={() => setReady(true)}
              onHover={setSlot}
              onPick={(s) => {
                const t = s > 0 ? tokens[s - 1] : null;
                if (t && window.matchMedia("(hover: hover)").matches) router.push(`/coins/${t.mint}`);
                else setSlot(s);
              }}
            />
          </div>
        )}
        {/* Paper-coloured scrims keep the type readable over the scene. */}
        <div className="absolute inset-0 hidden bg-[linear-gradient(90deg,#f4eade_0%,rgba(244,234,222,0.9)_28%,rgba(244,234,222,0.3)_52%,transparent_68%)] md:block" />
        <div className="absolute inset-0 bg-[linear-gradient(0deg,#f4eade_0%,rgba(244,234,222,0.94)_32%,rgba(244,234,222,0.2)_58%,transparent_72%)] md:hidden" />
        <div className="absolute inset-x-0 top-0 h-28 bg-[linear-gradient(180deg,#f4eade,transparent)]" />
        <div className="absolute inset-x-0 bottom-0 h-28 bg-[linear-gradient(0deg,#f4eade,transparent)]" />
      </div>

      {/* Stage rail: the diagram of the mechanism, in step with the scene. */}
      <ol aria-label="Flywheel stages" className={`fixed right-[clamp(1rem,3vw,2.5rem)] top-1/2 z-20 hidden -translate-y-1/2 flex-col gap-4 transition-opacity duration-500 lg:flex ${pinned ? "opacity-100" : "pointer-events-none opacity-0"}`}>
        {STAGES.map((s, i) => {
          const on = activeStage === i + 1;
          return (
            <li key={s.name} className="flex items-center justify-end gap-3" aria-current={on ? "step" : undefined}>
              <span className={`text-sm transition-colors duration-300 ${on ? "font-semibold text-ink" : "text-[#6b655a]"}`}>{s.name}</span>
              <span className={`h-3 w-3 transition-colors duration-300 ${on ? "bg-amber" : "bg-[#b3a791]"}`} style={{ clipPath: "var(--hex-clip)" }} />
            </li>
          );
        })}
      </ol>

      {STAGES.map((s, i) => (
        <section key={s.name} className="shell relative z-10 flex min-h-[100svh] flex-col justify-end pb-[clamp(3rem,10vh,7rem)] md:justify-center md:pb-0">
          <div className="max-w-[34rem]">
            <p className="num mb-5 text-sm font-medium text-[#6b655a]">
              {i + 1} of 6 <span className="lg:hidden">· {s.name}</span>
            </p>
            <h2 className="display text-[clamp(2.25rem,4.6vw,4rem)] leading-[0.98]">{s.title}</h2>
            <p className="mt-6 max-w-[40ch] text-[1.125rem] leading-relaxed text-[#3a362f]">{s.body}</p>
            {token && i === 3 && (
              <p className="mt-4 text-sm">
                {token.name} (${token.symbol}){" "}
                <Link href={`/coins/${token.mint}`} className="underline">
                  Open token page
                </Link>
              </p>
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
