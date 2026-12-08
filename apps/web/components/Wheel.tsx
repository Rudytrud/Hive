import { CYCLE_STATE_LABEL, type CycleState } from "@hive/shared";
import { hexPoints } from "./Logo";

const PHASES: CycleState[] = ["accumulating", "ranking", "committing", "buying", "burning", "finalizing"];
const SHORT: Record<string, string> = { accumulating: "Accumulate", ranking: "Rank", committing: "Commit", buying: "Buy", burning: "Burn", finalizing: "Finalize" };
const C = 180;
const R = 124;

/**
 * Shows the state the protocol is actually in. Only the active phase is lit,
 * and nothing moves unless a cycle is executing: no pretend activity.
 */
export function Wheel({ state }: { state: CycleState | "not_started" }) {
  const effective: CycleState | "not_started" = state === "awaiting_conditions" ? "accumulating" : state;
  const activeIndex = PHASES.indexOf(effective as CycleState);
  const executing = ["ranking", "committing", "buying", "burning", "finalizing"].includes(state);
  const centre = state === "not_started" ? "Not started" : CYCLE_STATE_LABEL[state];
  const halted = state === "paused" || state === "failed";

  return (
    <svg viewBox="0 0 360 360" className="w-full max-w-[24rem]" role="img" aria-label={`Flywheel state: ${centre}`}>
      <polygon points={hexPoints(C, C, R)} fill="none" stroke="#cfc3af" strokeWidth="1.5" />
      {activeIndex >= 0 && executing && (
        <polygon points={hexPoints(C, C, R)} fill="none" stroke="#F5B82E" strokeWidth="2" strokeDasharray="60 684" strokeLinecap="round">
          <animate attributeName="stroke-dashoffset" from="0" to="-744" dur="6s" repeatCount="indefinite" />
        </polygon>
      )}
      <polygon points={hexPoints(C, C, 66)} fill="#efe5d6" stroke={halted ? "#e5674f" : "#cfc3af"} strokeWidth="1.5" />
      {centre.split(/, | (?=awaiting|execution|purchased)/).slice(0, 2).map((line, i, arr) => (
        <text key={line} x={C} y={C + 5 + (i - (arr.length - 1) / 2) * 18} textAnchor="middle" fontSize="13" fontWeight="600" fill={halted ? "#e5674f" : "#141414"}>
          {line}
        </text>
      ))}
      {PHASES.map((p, k) => {
        const a = (Math.PI / 180) * (60 * k - 90);
        const x = C + R * Math.cos(a);
        const y = C + R * Math.sin(a);
        const on = k === activeIndex && !halted;
        const lx = C + (R + 34) * Math.cos(a);
        const ly = C + (R + 30) * Math.sin(a);
        return (
          <g key={p}>
            <polygon points={hexPoints(x, y, 12)} fill={on ? "#F5B82E" : "#F4EADE"} stroke={on ? "#F5B82E" : "#b3a791"} strokeWidth="1.5" />
            <text x={lx} y={ly + 4} textAnchor="middle" fontSize="11.5" fill={on ? "#141414" : "#6b655a"} fontWeight={on ? 600 : 400}>
              {SHORT[p]}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
