import { PROTOCOL } from "@/lib/env";
import { hexPoints } from "./Logo";

/**
 * The flywheel has six stages, so it is drawn as one hexagon: each vertex is a
 * stage and a light runs the perimeter in order. Shape and content match.
 */
const STAGES = [
  { title: "Trading", body: "People trade $HIVE and the tokens paired to it." },
  { title: "Creator fees", body: `Trades pay creator fees. All of $HIVE's, plus ${PROTOCOL.treasuryFeeSharePct}% from tokens launched here.` },
  { title: "Treasury", body: "Fees collect in a vault owned by the program. It has no withdraw function." },
  { title: "Selection", body: `Paired tokens are ranked by real buyers and volume. The top ${PROTOCOL.targets} are committed on-chain.` },
  { title: "Buybacks", body: `${PROTOCOL.hiveSharePct}% buys $HIVE. ${PROTOCOL.ecosystemSharePct}% is split across the selected tokens.` },
  { title: "Burns", body: "Everything bought is burned in the same cycle. Then it repeats." },
];

const CX = 200;
const CY = 200;
const R = 150;
const vertex = (k: number): [number, number] => {
  const a = (Math.PI / 180) * (60 * k - 90);
  return [CX + R * Math.cos(a), CY + R * Math.sin(a)];
};
const PATH = `M ${Array.from({ length: 6 }, (_, k) => vertex(k).map((n) => n.toFixed(1)).join(" ")).join(" L ")} Z`;

export function Mechanism() {
  return (
    <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,26rem)_1fr] lg:gap-16">
      <div className="relative mx-auto w-full max-w-[22rem] lg:max-w-none">
        <svg viewBox="0 0 400 400" className="w-full" role="img" aria-label="Six-stage cycle: trading, creator fees, treasury, selection, buybacks, burns, then back to trading">
          <polygon points={hexPoints(CX, CY, R)} fill="none" stroke="#2e2e2c" strokeWidth="1.5" />
          <polygon points={hexPoints(CX, CY, 62)} fill="#1c1c1c" stroke="#2e2e2c" strokeWidth="1.5" />
          <text x={CX} y={CY - 2} textAnchor="middle" fontSize="15" fontWeight="600" fill="#F5F2EA">
            One cycle
          </text>
          <text x={CX} y={CY + 18} textAnchor="middle" fontSize="12" fill="#929292">
            repeats automatically
          </text>
          {STAGES.map((s, k) => {
            const [x, y] = vertex(k);
            return (
              <g key={s.title}>
                <polygon points={hexPoints(x, y, 13)} fill="#141414" stroke="#F5B82E" strokeWidth="1.5" />
                <text x={x} y={y + 4} textAnchor="middle" fontSize="11" fontWeight="600" fill="#F5B82E">
                  {k + 1}
                </text>
              </g>
            );
          })}
          {/* The travelling light. Hidden for reduced motion by the global rule plus this static fallback. */}
          <circle r="5" fill="#F5B82E" style={{ offsetPath: `path("${PATH}")`, animation: "hex-orbit 12s linear infinite", filter: "drop-shadow(0 0 6px #F5B82E)" }} />
        </svg>
      </div>

      <ol className="grid gap-x-10 gap-y-7 sm:grid-cols-2">
        {STAGES.map((s, k) => (
          <li key={s.title} className="flex gap-4">
            <span aria-hidden="true" className="num mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center bg-raised text-xs font-semibold text-honey" style={{ clipPath: "var(--hex-clip)" }}>
              {k + 1}
            </span>
            <div>
              <h3 className="text-base font-semibold">{s.title}</h3>
              <p className="mt-1 max-w-[34ch] text-[0.9375rem] leading-relaxed text-muted">{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
