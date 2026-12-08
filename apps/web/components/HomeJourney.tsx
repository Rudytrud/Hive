"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { PROTOCOL } from "@/lib/env";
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

/** Still image of the comb for reduced motion, data-saver and low-power devices. */
function StillComb() {
  const s = 44;
  const SQ3 = Math.sqrt(3);
  const cells: Array<[number, number, number]> = [];
  for (let q = -5; q <= 5; q++) for (let r = Math.max(-5, -q - 5); r <= Math.min(5, -q + 5); r++) cells.push([q, r, Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r))]);
  return (
    <svg viewBox="0 0 900 700" preserveAspectRatio="xMidYMid slice" className="h-full w-full" aria-hidden="true">
      <defs>
        <linearGradient id="lacquer" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#262624" />
          <stop offset="1" stopColor="#101010" />
        </linearGradient>
        <linearGradient id="gilt" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffd766" />
          <stop offset="1" stopColor="#b9801a" />
        </linearGradient>
      </defs>
      <g transform="translate(560 350)">
        {cells.map(([q, r, ring]) => (
          <polygon key={`${q},${r}`} points={hexPoints(s * SQ3 * (q + r / 2), s * 1.5 * r, s - 3)} fill={ring === 0 ? "url(#gilt)" : "url(#lacquer)"} stroke="#6b4f14" strokeWidth="1" opacity={ring === 0 ? 1 : Math.max(0.12, 1 - ring * 0.17)} />
        ))}
        <text x="0" y="5" textAnchor="middle" fontSize="13" fontWeight="650" fill="#1a1407">
          $HIVE
        </text>
      </g>
    </svg>
  );
}

export function HomeJourney({ tokens, live }: { tokens: SceneToken[]; live: boolean }) {
  const router = useRouter();
  const journey = useRef<HTMLDivElement>(null);
  const stageRef = useRef(0);
  const [use3D, setUse3D] = useState(false);
  const [ready, setReady] = useState(false);
  const [inView, setInView] = useState(true);
  const [activeStage, setActiveStage] = useState(0);
  const [slot, setSlot] = useState<number | null>(null);

  useEffect(() => {
    setUse3D(canRun3D());
    const onScroll = () => {
      const el = journey.current;
      if (!el) return;
      const vh = window.innerHeight;
      const top = el.getBoundingClientRect().top;
      const stage = Math.min(6, Math.max(0, -top / vh));
      stageRef.current = stage;
      setActiveStage(Math.round(stage));
      setInView(el.getBoundingClientRect().bottom > 0);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    const onVis = () => setInView(document.visibilityState === "visible" && (journey.current?.getBoundingClientRect().bottom ?? 0) > 0);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  const token = slot && slot > 0 ? tokens[slot - 1] ?? null : null;
  const caption = slot === null ? null : slot === 0 ? "$HIVE: every other cell is paired to it." : token ? `${token.name} ($${token.symbol})` : "Open cell. No token is paired here yet.";

  return (
    <div ref={journey} className="relative">
      {/* The scene stays fixed behind the story and is cut off by the solid sections that follow. */}
      <div className="pointer-events-none sticky top-0 -z-0 h-[100svh] w-full overflow-hidden" style={{ marginBottom: "-100svh" }}>
        <div className={`absolute inset-0 transition-opacity duration-1000 ${use3D && ready ? "opacity-0" : "opacity-100"}`}>
          <StillComb />
        </div>
        {use3D && (
          <div className={`pointer-events-auto absolute inset-0 transition-opacity duration-[1400ms] ${ready ? "opacity-100" : "opacity-0"}`}>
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
        {/* Scrims keep the type readable over the scene. */}
        <div className="absolute inset-0 hidden bg-[linear-gradient(90deg,#141414_0%,rgba(20,20,20,0.86)_26%,rgba(20,20,20,0.28)_52%,transparent_70%)] md:block" />
        <div className="absolute inset-0 bg-[linear-gradient(0deg,#141414_0%,rgba(20,20,20,0.9)_30%,rgba(20,20,20,0.15)_58%,transparent_72%)] md:hidden" />
        <div className="absolute inset-x-0 bottom-0 h-32 bg-[linear-gradient(0deg,#141414,transparent)]" />
      </div>

      {/* Stage rail: the diagram of the mechanism. It tracks the scene. */}
      <ol
        aria-label="Flywheel stages"
        className={`fixed right-[clamp(1rem,3vw,2.5rem)] top-1/2 z-20 hidden -translate-y-1/2 flex-col gap-4 transition-opacity duration-500 lg:flex ${activeStage >= 1 && inView ? "opacity-100" : "pointer-events-none opacity-0"}`}
      >
        {STAGES.map((s, i) => {
          const on = activeStage === i + 1;
          return (
            <li key={s.name} className="flex items-center justify-end gap-3" aria-current={on ? "step" : undefined}>
              <span className={`text-[0.8125rem] transition-colors duration-300 ${on ? "text-ivory" : "text-[#8d8d8b]"}`}>{s.name}</span>
              <span className={`h-2.5 w-2.5 transition-colors duration-300 ${on ? "bg-honey" : "bg-[#4a4946]"}`} style={{ clipPath: "var(--hex-clip)" }} />
            </li>
          );
        })}
      </ol>

      <section className="shell relative z-10 flex min-h-[100svh] flex-col justify-end pb-[clamp(3rem,9vh,6.5rem)] pt-28 md:justify-center md:pb-0">
        <div className="max-w-[40rem]" data-enter>
          <h1 className="display text-[clamp(3rem,7.4vw,6rem)] leading-[0.94]">
            Independent tokens.
            <br />
            <em>Collective growth.</em>
          </h1>
          <p className="mt-7 max-w-[40ch] text-[1.0625rem] leading-relaxed text-[#b9b6ae] md:text-lg">
            Launch tokens into a connected Solana ecosystem powered by an automated buyback-and-burn engine.
          </p>
          <div className="mt-9 flex flex-wrap gap-3">
            <Link href="/launch" className="btn btn-primary">
              Launch a Token
            </Link>
            <Link href="/explore" className="btn btn-ghost">
              Explore the Hive
            </Link>
          </div>
          <p aria-live="polite" className="mt-6 min-h-5 text-sm text-[#a3a09a]">
            {caption}
            {token && (
              <>
                {" "}
                <Link href={`/coins/${token.mint}`} className="text-ivory underline">
                  Open token page
                </Link>
              </>
            )}
          </p>
        </div>
        <p className="absolute bottom-6 right-[clamp(1.25rem,4vw,2.5rem)] hidden items-center gap-3 text-sm text-[#a3a09a] md:flex">
          <span className={`h-2 w-2 ${live ? "bg-honey" : "bg-[#6b6a66]"}`} style={{ clipPath: "var(--hex-clip)" }} />
          {live ? "Protocol live" : "Prelaunch"}
          <span aria-hidden="true" className="ml-4 h-10 w-px bg-[linear-gradient(#f5b82e,transparent)]" />
          Scroll to follow a cycle
        </p>
      </section>

      {STAGES.map((s) => (
        <section key={s.name} className="shell relative z-10 flex min-h-[100svh] flex-col justify-end pb-[clamp(3rem,10vh,7rem)] md:justify-center md:pb-0">
          <div className="max-w-[30rem]">
            <p className="mb-4 text-sm text-honey lg:hidden">{s.name}</p>
            <h2 className="display text-[clamp(2.25rem,4.6vw,3.75rem)] leading-[1.02]">{s.title}</h2>
            <p className="mt-5 max-w-[42ch] text-[1.0625rem] leading-relaxed text-[#b9b6ae]">{s.body}</p>
          </div>
        </section>
      ))}
    </div>
  );
}
