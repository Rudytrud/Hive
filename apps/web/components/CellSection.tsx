import type { ReactNode } from "react";
import cells from "@/lib/cells.json";
import { ScrollScene } from "./ScrollScene";

/**
 * One cell of the hive, one part of the flywheel. The cell that left the hero arrives here:
 * it flies in from the side as the section enters, settles beside the heading and keeps a slow float.
 */
export function CellSection({ cell, side, eyebrow, title, children, icon }: { cell: string; side: "left" | "right"; eyebrow: string; title: string; children: ReactNode; icon?: ReactNode }) {
  const c = cells.find((x) => x.id === cell)!;
  return (
    <ScrollScene mode="enter" className="cell-in shell grid items-center gap-10 py-[clamp(4.5rem,11vh,8rem)] lg:grid-cols-2 lg:gap-20" style={{ ["--side" as string]: side === "left" ? -1 : 1 }}>
      <div className={`cell-in__art relative mx-auto w-[72%] max-w-[30rem] lg:w-full ${side === "right" ? "lg:order-2" : ""}`}>
        <div className="cell-in__float relative" style={{ aspectRatio: `${c.w} / ${c.h}` }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/cells/${c.id}.webp`} alt="" width={c.w} height={c.h} loading="lazy" className="absolute inset-0 h-full w-full drop-shadow-[0_40px_50px_rgba(150,100,30,0.28)]" />
          {icon && <span className="absolute left-1/2 top-[46%] block w-[17%] -translate-x-1/2 -translate-y-1/2 text-ink/75">{icon}</span>}
        </div>
      </div>
      <div className="cell-in__copy">
        <p className="eyebrow">{eyebrow}</p>
        <h2 className="display mt-7 max-w-[14ch] text-[clamp(2.25rem,4.6vw,4.5rem)] leading-[1.02]">{title}</h2>
        <div className="lede mt-7 max-w-[32ch]">{children}</div>
      </div>
    </ScrollScene>
  );
}
