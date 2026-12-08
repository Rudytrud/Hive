export function Arrow({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size * 0.62} viewBox="0 0 26 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1 8h23M17 1.5 24 8l-7 6.5" />
    </svg>
  );
}
