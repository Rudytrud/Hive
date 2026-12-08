"use client";

import { ColorType, createChart, type UTCTimestamp } from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";

export interface Candle { t: string; open: string; high: string; low: string; close: string }
const FRAMES = [{ label: "1m", s: 60 }, { label: "5m", s: 300 }, { label: "1h", s: 3600 }, { label: "1d", s: 86400 }];

/** Prices arrive as integers (quote base units per 1e9 token base units); scaled only for display. */
const toNum = (v: string) => Number(BigInt(v)) / 1e9;

export function PriceChart({ candles }: { candles: Candle[] }) {
  const el = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState(FRAMES[1]);

  const data = useMemo(() => {
    const buckets = new Map<number, { time: UTCTimestamp; open: number; high: number; low: number; close: number }>();
    for (const c of candles) {
      const ts = Math.floor(new Date(c.t).getTime() / 1000);
      const key = ts - (ts % frame.s);
      const b = buckets.get(key);
      const [o, h, l, cl] = [toNum(c.open), toNum(c.high), toNum(c.low), toNum(c.close)];
      if (!b) buckets.set(key, { time: key as UTCTimestamp, open: o, high: h, low: l, close: cl });
      else {
        b.high = Math.max(b.high, h);
        b.low = Math.min(b.low, l);
        b.close = cl;
      }
    }
    return [...buckets.values()].sort((a, b) => a.time - b.time);
  }, [candles, frame]);

  useEffect(() => {
    if (!el.current || data.length === 0) return;
    const chart = createChart(el.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#929292", fontFamily: "var(--font-geist-sans)" },
      grid: { vertLines: { color: "#222220" }, horzLines: { color: "#222220" } },
      rightPriceScale: { borderColor: "#2e2e2c" },
      timeScale: { borderColor: "#2e2e2c", timeVisible: frame.s < 86400 },
      handleScroll: { vertTouchDrag: false },
    });
    const series = chart.addCandlestickSeries({ upColor: "#f5b82e", borderUpColor: "#f5b82e", wickUpColor: "#f5b82e", downColor: "#6b6a66", borderDownColor: "#6b6a66", wickDownColor: "#6b6a66", priceFormat: { type: "price", precision: 9, minMove: 0.000000001 } });
    series.setData(data);
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [data, frame]);

  if (candles.length === 0) {
    return <p className="border border-dashed border-line px-6 py-12 text-[0.9375rem] text-muted">No trades have been indexed for this token yet, so there is no price history to chart.</p>;
  }
  return (
    <div>
      <div role="group" aria-label="Chart timeframe" className="mb-3 flex gap-1">
        {FRAMES.map((f) => (
          <button key={f.label} type="button" aria-pressed={f.label === frame.label} onClick={() => setFrame(f)} className={`min-h-11 min-w-11 px-3 text-sm ${f.label === frame.label ? "bg-raised text-ivory" : "text-muted hover:text-ivory"}`}>
            {f.label}
          </button>
        ))}
      </div>
      <div ref={el} className="h-[20rem] w-full md:h-[26rem]" />
      <p className="mt-2 text-xs text-muted">Price in $HIVE per token, from indexed on-chain trades.</p>
    </div>
  );
}
