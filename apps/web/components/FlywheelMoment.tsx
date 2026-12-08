"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { PROTOCOL } from "@/lib/env";
import { Arrow } from "./Arrow";
import { FlywheelDiagram, STEPS } from "./FlywheelDiagram";
import { ScrollScene } from "./ScrollScene";

const DETAIL = [
  "People trade $HIVE and the tokens paired to it.",
  `Every trade pays a creator fee: all of $HIVE's, plus ${PROTOCOL.treasuryFeeSharePct}% from tokens launched here.`,
  "Fees collect in a program-owned vault with no withdraw function.",
  `${PROTOCOL.hiveSharePct}% buys $HIVE. The rest is split across the top ${PROTOCOL.targets} paired tokens.`,
  "Everything bought is burned in the same cycle. Then it starts again.",
];

/**
 * The flywheel, told by scroll. On desktop the section holds the screen for a few scrolls while the
 * loop is walked one step at a time: its card lifts, its arrow draws, its line of explanation lights.
 * On phones and under reduced motion it is the finished diagram with all five lines.
 */
export function FlywheelMoment() {
  const [active, setActive] = useState(-1);
  const onStep = useCallback((s: number) => setActive(s), []);
  return (
    <ScrollScene mode="pin" stillBelow={1024} steps={STEPS.length} onStep={onStep} id="mechanism-scene" label="How the flywheel works" className="flywheel lg:h-[340vh]">
      <div className="shell grid items-center gap-12 py-[clamp(5rem,12vh,9rem)] lg:sticky lg:top-0 lg:h-[100svh] lg:grid-cols-[minmax(0,0.82fr)_minmax(0,1fr)] lg:py-0 lg:pt-[5.5rem]">
        <div>
          <p className="eyebrow">The mechanism</p>
          <h2 id="mechanism" className="display mt-6 text-[clamp(2.5rem,4.3vw,4.5rem)] leading-[1.02]">
            Powered by the flywheel
          </h2>
          <ol className="mt-7 grid gap-0">
            {STEPS.map((s, i) => {
              const on = active === -1 || active === i;
              return (
                <li key={s.key} aria-current={active === i ? "step" : undefined} className={`flex gap-5 border-t border-line py-3 transition-[opacity] duration-500 ease-out-expo ${on ? "opacity-100" : "opacity-35"}`}>
                  <span className={`num mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[0.8125rem] font-semibold transition-colors duration-500 ${active === i ? "bg-ink text-page" : "bg-raised text-ink"}`}>{i + 1}</span>
                  <div>
                    <p className="text-[1.125rem] font-semibold tracking-[-0.01em]">{s.label}</p>
                    <p className="mt-0.5 max-w-[46ch] text-[0.9375rem] leading-normal text-muted">{DETAIL[i]}</p>
                  </div>
                </li>
              );
            })}
          </ol>
          <Link href="/flywheel" className="link-cta mt-6 !text-base">
            Learn how it works <Arrow />
          </Link>
        </div>
        <FlywheelDiagram active={active} />
      </div>
    </ScrollScene>
  );
}
