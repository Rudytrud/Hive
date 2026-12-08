/**
 * Hive mark: three cells sharing edges, the upper one lit.
 * Flat, no gradients, reads at 16px. Geometry: pointy-top hexagons of radius 11
 * on a 48 grid, centres one cell-width apart, drawn at radius 10 so the seams show.
 */
const R = 10;
const SQ3 = Math.sqrt(3);
const CENTRES: Array<[number, number]> = [
  [24, 24 - 11 * 0.92],
  [24 - (11 * SQ3) / 2, 24 + 11 * 0.58],
  [24 + (11 * SQ3) / 2, 24 + 11 * 0.58],
];

export function hexPoints(cx: number, cy: number, r: number): string {
  return Array.from({ length: 6 }, (_, k) => {
    const a = (Math.PI / 180) * (60 * k - 90);
    return `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
  }).join(" ");
}

export function LogoMark({ size = 28, mono = false, className }: { size?: number; mono?: boolean; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" className={className} aria-hidden="true" focusable="false">
      <polygon points={hexPoints(...CENTRES[0], R)} fill={mono ? "currentColor" : "#F5B82E"} />
      <polygon points={hexPoints(...CENTRES[1], R)} fill={mono ? "currentColor" : "#F5B82E"} />
      <polygon points={hexPoints(...CENTRES[2], R)} fill={mono ? "currentColor" : "#EFA81F"} />
    </svg>
  );
}

export function Logo({ size = 44 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2.5 text-ink">
      <LogoMark size={size} />
      <span className="text-[1.875rem] font-bold leading-none tracking-[-0.045em]">Hive</span>
    </span>
  );
}
