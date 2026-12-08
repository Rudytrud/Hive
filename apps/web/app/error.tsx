"use client";
export default function Error({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="shell py-24" role="alert">
      <h1 className="text-3xl font-semibold">This page failed to load</h1>
      <p className="mt-3 max-w-[52ch] text-muted">Something went wrong while rendering. Your wallet and funds are not affected. Try again; if it keeps failing, the index may be down.</p>
      <button type="button" onClick={reset} className="btn btn-quiet mt-8">Try again</button>
    </div>
  );
}
