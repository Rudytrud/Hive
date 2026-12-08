import Link from "next/link";

export interface NetworkToken {
  mint: string;
  symbol: string;
}

/** Where the four outer cells sit in the artwork, as a percentage of its width and height. */
const SLOTS = [
  { left: 37, top: 23.8 },
  { left: 16.7, top: 50 },
  { left: 80, top: 42.4 },
  { left: 67.4, top: 79.1 },
];

/**
 * The glass network from the mockup. The centre cell is $HIVE; the four outer cells show
 * the top paired tokens when they exist, and read "Open" when they do not. Nothing is invented.
 */
export function Network({ tokens }: { tokens: NetworkToken[] }) {
  return (
    <div className="network relative mx-auto aspect-[972/790] w-full max-w-[54rem]">
      <div aria-hidden="true" className="network__glow absolute left-1/2 top-[52%] h-[46%] w-[46%] -translate-x-1/2 -translate-y-1/2 rounded-full" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/hive-network.jpg"
        alt="A honey-coloured glass hexagon marked Hive, joined to four clear glass hexagons around it"
        width={1944}
        height={1580}
        loading="lazy"
        className="network__art absolute inset-0 h-full w-full object-cover [mask-image:radial-gradient(ellipse_at_center,#000_48%,transparent_72%)]"
      />
      {SLOTS.map((slot, i) => {
        const t = tokens[i];
        return (
          <div key={i} className="network__label absolute -translate-x-1/2 -translate-y-1/2 text-center" style={{ left: `${slot.left}%`, top: `${slot.top}%`, ["--i" as string]: i }}>
            {t ? (
              <Link href={`/coins/${t.mint}`} className="text-[clamp(0.75rem,1.35vw,1.25rem)] font-medium uppercase tracking-[0.14em] text-ink hover:text-amber">
                {t.symbol.slice(0, 8)}
              </Link>
            ) : (
              <span className="text-[clamp(0.6875rem,1.1vw,1rem)] font-medium uppercase tracking-[0.18em] text-[#8f8474]">Open</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
