import { PROTOCOL } from "@/lib/env";

/** The allocation rule as a single bar: half to $HIVE, the other half split evenly across the selected tokens (up to three). */
export function SplitBar() {
  const slot = (PROTOCOL.ecosystemSharePct / PROTOCOL.targets).toFixed(2).replace(/\.?0+$/, "");
  return (
    <figure>
      <div className="splitbar flex h-16 w-full gap-1.5" role="img" aria-label={`${PROTOCOL.hiveSharePct}% buys and burns $HIVE; ${PROTOCOL.ecosystemSharePct}% is split equally across the selected paired tokens (up to ${PROTOCOL.targets})`}>
        <div className="flex items-center rounded-l-full rounded-r-xl px-7 text-base font-semibold text-ink" style={{ width: `${PROTOCOL.hiveSharePct}%`, background: "linear-gradient(180deg,#fbd062,#f5b82e)" }}>
          $HIVE {PROTOCOL.hiveSharePct}%
        </div>
        {Array.from({ length: PROTOCOL.targets }, (_, i) => (
          <div key={i} className={`flex flex-1 items-center justify-center border border-line bg-surface px-2 text-sm text-ink ${i === PROTOCOL.targets - 1 ? "rounded-l-xl rounded-r-full" : "rounded-xl"}`}>
            <span className="num">#{i + 1}</span>
            <span className="num ml-1.5 hidden text-muted sm:inline">{slot}%</span>
          </div>
        ))}
      </div>
      <figcaption className="mt-3 max-w-[68ch] text-sm leading-relaxed text-muted">
        Each burn spends the amount the dev chooses (suggested: all of $HIVE's creator fees plus the treasury share of every other coin's). Half buys $HIVE. The other half is split evenly across the selected tokens: {slot}% each with three,
        {PROTOCOL.ecosystemSharePct / 2}% each with two, all {PROTOCOL.ecosystemSharePct}% with one. With no eligible token that half is not spent. Rounding dust goes to $HIVE.
      </figcaption>
    </figure>
  );
}
