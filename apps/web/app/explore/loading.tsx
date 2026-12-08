export default function Loading() {
  return (
    <div className="shell pb-16 pt-36" role="status" aria-label="Loading tokens">
      <div className="h-9 w-40 animate-pulse bg-surface" />
      <div className="mt-10 grid gap-px">
        {Array.from({ length: 8 }, (_, i) => <div key={i} className="h-14 animate-pulse bg-surface" style={{ animationDelay: `${i * 60}ms` }} />)}
      </div>
    </div>
  );
}
