import { LogoMark } from "./Logo";

/**
 * The five-step loop from the mockup: Trading activity -> Creator fees -> Treasury -> Buybacks -> Burns.
 * Cards sit on a circle around the Hive mark; amber arcs with arrowheads join them and draw in once.
 */
const ICON = { fill: "none", stroke: "currentColor", strokeWidth: 2.1, strokeLinecap: "round", strokeLinejoin: "round" } as const;
export const icons = {
  trading: (
    <svg viewBox="0 0 48 48" {...ICON}>
      <path d="M12 14v24M12 20h0M8.5 22h7v9h-7zM24 8v26M20.5 14h7v11h-7zM36 6v22M32.5 10h7v9h-7z" />
    </svg>
  ),
  fees: (
    <svg viewBox="0 0 48 48" {...ICON}>
      <ellipse cx="24" cy="13" rx="13" ry="5.5" />
      <path d="M11 13v11c0 3 5.8 5.5 13 5.5S37 27 37 24V13M11 24v11c0 3 5.8 5.5 13 5.5S37 38 37 35V24" />
    </svg>
  ),
  treasury: (
    <svg viewBox="0 0 48 48" {...ICON}>
      <path d="M7 18 24 8l17 10zM10 40h28M12 35h24M15 22v13M21 22v13M27 22v13M33 22v13M11 18h26" />
    </svg>
  ),
  buybacks: (
    <svg viewBox="0 0 48 48" {...ICON}>
      <path d="M39 22a15 15 0 0 0-27-7.5M9 26a15 15 0 0 0 27 7.5M12 6v9h9M36 42v-9h-9" />
    </svg>
  ),
  burns: (
    <svg viewBox="0 0 48 48" {...ICON}>
      <path d="M24 5c2 7 11 12 11 22a11 11 0 0 1-22 0c0-4 2-7 4-9 0 4 2 6 4 6 0-7 1-13 3-19z" />
    </svg>
  ),
};

export const STEPS: Array<{ key: keyof typeof icons; label: string }> = [
  { key: "trading", label: "Trading activity" },
  { key: "fees", label: "Creator fees" },
  { key: "treasury", label: "Treasury" },
  { key: "buybacks", label: "Buybacks" },
  { key: "burns", label: "Burns" },
];

const C = 50;
const R = 37;
const angle = (i: number) => -90 + i * 72;
const at = (deg: number, r = R): [number, number] => [C + r * Math.cos((deg * Math.PI) / 180), C + r * Math.sin((deg * Math.PI) / 180)];

export function FlywheelDiagram({ active = -1 }: { active?: number }) {
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[46rem]" role="img" aria-label="Flywheel: trading activity creates creator fees, fees fill the treasury, the treasury funds buybacks, buybacks are burned, and burns feed back into trading">
      <svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full" aria-hidden="true">
        <circle cx={C} cy={C} r="19.5" fill="#fbf6f0" stroke="#ece3d8" strokeWidth="0.25" />
        {STEPS.map((_, i) => {
          // Leave room for the cards at each end of the arc.
          const [x1, y1] = at(angle(i) + 23);
          const [x2, y2] = at(angle(i + 1) - 24);
          const heading = angle(i + 1) - 24 + 90; // direction of travel where the arc ends
          return (
            <g key={i} style={{ ["--i" as string]: i }}>
              <path d={`M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${R} ${R} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`} fill="none" stroke="#c8881a" strokeWidth="0.42" strokeLinecap="round" pathLength={1} strokeDasharray="1" className="flywheel__arc" />
              {/* The arrowhead is its own shape so it only appears once its line has arrived. */}
              <path d="M -1.7 -1.35 L 0 0 L -1.7 1.35" fill="none" stroke="#c8881a" strokeWidth="0.42" strokeLinecap="round" strokeLinejoin="round" transform={`translate(${x2.toFixed(2)} ${y2.toFixed(2)}) rotate(${heading})`} className="flywheel__head" />
            </g>
          );
        })}
      </svg>

      <div className="flywheel__core absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center">
        <LogoMark size={64} className="h-[clamp(2.5rem,7vw,4.5rem)] w-[clamp(2.5rem,7vw,4.5rem)]" />
        <span className="display mt-1 text-[clamp(1.5rem,4vw,3rem)] leading-none">Hive</span>
      </div>

      {STEPS.map((s, i) => {
        const [x, y] = at(angle(i));
        return (
          <div key={s.key} className="absolute aspect-square w-[23%] -translate-x-1/2 -translate-y-1/2" style={{ left: `${x}%`, top: `${y}%` }}>
            {/* The wrapper holds the position; the surface carries the motion so it never slides from under the pointer. */}
            <div data-on={active === i || undefined} className="flywheel__card card flex h-full w-full flex-col items-center justify-center gap-[6%] px-2 text-center">
              <span className="block w-[40%] text-ink">{icons[s.key]}</span>
              <span className="text-[clamp(0.75rem,1.55vw,1.375rem)] font-medium leading-[1.15] tracking-[-0.01em]">{s.label}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
