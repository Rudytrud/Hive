import Link from "next/link";
import type { ReactNode } from "react";
import { explorerAccount, explorerTx, shortAddress } from "@hive/shared";
import { cluster } from "@/lib/env";

export function PageHeader({ title, lede, children }: { title: string; lede: string; children?: ReactNode }) {
  return (
    <div className="shell pb-8 pt-12 md:pt-16">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <h1 className="text-[clamp(1.75rem,3.2vw,2.5rem)] font-semibold leading-[1.1]">{title}</h1>
          <p className="mt-3 max-w-[62ch] text-base leading-relaxed text-muted">{lede}</p>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Section({ title, aside, children, id }: { title: string; aside?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="shell py-8">
      <div className="mb-5 flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        {aside && <div className="text-sm text-muted">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

/** A row of figures separated by hairlines. Not cards: one ledger line. */
export function Figures({ items }: { items: Array<{ label: string; value: string; note?: string }> }) {
  return (
    <dl className="grid grid-cols-2 border-y border-line md:grid-cols-3 lg:grid-flow-col lg:auto-cols-fr lg:grid-cols-none">
      {items.map((it, i) => (
        <div key={it.label} className={`flex flex-col-reverse gap-1.5 px-0 py-5 pr-4 lg:px-5 lg:first:pl-0 ${i > 0 ? "lg:border-l lg:border-line" : ""}`}>
          <dt className="text-sm text-muted lg:whitespace-nowrap">{it.label}</dt>
          <dd className="num text-[1.375rem] font-semibold tracking-[-0.02em]">
            {it.value}
            {it.note && <span className="ml-1.5 text-sm font-normal text-muted">{it.note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Empty({ title, body, action }: { title: string; body: string; action?: { href: string; label: string } }) {
  return (
    <div className="flex flex-col items-start gap-3 border border-dashed border-line px-6 py-10">
      <svg width="34" height="38" viewBox="0 0 34 38" fill="none" aria-hidden="true">
        <path d="M17 1.5l15 8.6v17.8l-15 8.6-15-8.6V10.1z" stroke="#45443f" strokeWidth="1.5" />
      </svg>
      <h3 className="text-base font-semibold">{title}</h3>
      <p className="max-w-[56ch] text-[0.9375rem] leading-relaxed text-muted">{body}</p>
      {action && (
        <Link href={action.href} className="btn btn-quiet mt-2">
          {action.label}
        </Link>
      )}
    </div>
  );
}

export function LoadError({ message }: { message: string }) {
  return (
    <div role="alert" className="border border-danger/50 bg-surface px-6 py-6">
      <h3 className="text-base font-semibold">Could not load this data</h3>
      <p className="mt-2 max-w-[60ch] text-[0.9375rem] leading-relaxed text-muted">{message}</p>
    </div>
  );
}

export function TxLink({ signature }: { signature: string }) {
  return (
    <a href={explorerTx(signature, cluster)} target="_blank" rel="noreferrer" className="num font-mono text-[0.8125rem] text-muted underline decoration-line hover:text-honey">
      {shortAddress(signature, 6, 6)}
    </a>
  );
}

export function AccountLink({ address }: { address: string }) {
  return (
    <a href={explorerAccount(address, cluster)} target="_blank" rel="noreferrer" className="num font-mono text-[0.8125rem] text-muted underline decoration-line hover:text-honey">
      {shortAddress(address, 6, 6)}
    </a>
  );
}

export function Pill({ tone, children }: { tone: "on" | "off" | "warn"; children: ReactNode }) {
  const color = tone === "on" ? "text-honey" : tone === "warn" ? "text-danger" : "text-muted";
  const dot = tone === "on" ? "bg-honey" : tone === "warn" ? "bg-danger" : "bg-[#5a5a58]";
  return (
    <span className={`inline-flex items-center gap-2 text-sm ${color}`}>
      <span aria-hidden="true" className={`h-2 w-2 ${dot}`} style={{ clipPath: "var(--hex-clip)" }} />
      {children}
    </span>
  );
}

export function Meter({ bps, label }: { bps: number | null; label: string }) {
  if (bps === null) return <span className="text-muted">Unavailable</span>;
  const p = Math.max(0, Math.min(10_000, bps)) / 100;
  return (
    <span className="inline-flex items-center gap-2.5">
      <span role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p)} className="block h-1.5 w-20 bg-raised">
        <span className="block h-full bg-honey" style={{ width: `${p}%` }} />
      </span>
      <span className="num text-[0.8125rem] text-muted">{p.toFixed(0)}%</span>
    </span>
  );
}

export function TokenAvatar({ image, symbol, size = 28 }: { image: string | null; symbol: string | null; size?: number }) {
  return (
    <span className="relative inline-block shrink-0 bg-raised" style={{ width: size, height: size, clipPath: "var(--hex-clip)" }}>
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image} alt="" width={size} height={size} loading="lazy" className="h-full w-full object-cover" />
      ) : (
        <span className="flex h-full w-full items-center justify-center text-[0.625rem] font-semibold text-muted">{(symbol ?? "?").slice(0, 2)}</span>
      )}
    </span>
  );
}
