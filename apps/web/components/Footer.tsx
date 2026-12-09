import { feeWallet } from "@hive/config";
import Link from "next/link";
import { explorerAccount, shortAddress } from "@hive/shared";
import { cluster, env } from "@/lib/env";
import { isLive } from "@/lib/server-status";
import { LogoMark } from "./Logo";

function External({ href, children }: { href?: string; children: string }) {
  // A link that has not been set up yet is shown as plain text, never as a dead or invented URL.
  if (!href) return <span className="text-[#857d70]">{children} (not published yet)</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer" className="text-muted transition-colors hover:text-ink">
      {children}
    </a>
  );
}

function Address({ label, value }: { label: string; value?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-muted">{label}</dt>
      <dd className="num font-mono text-[0.8125rem]">
        {value ? (
          <a href={explorerAccount(value, cluster)} target="_blank" rel="noreferrer" className="hover:text-honey">
            {shortAddress(value, 6, 6)}
          </a>
        ) : (
          <span className="text-[#857d70]">Not deployed</span>
        )}
      </dd>
    </div>
  );
}

export function Footer() {
  return (
    <footer className="relative z-10 mt-10 border-t border-line bg-page/70 backdrop-blur-sm">
      <div className="shell grid gap-12 py-14 md:grid-cols-[1.1fr_1fr_1.4fr]">
        <div>
          <LogoMark size={44} />
          <p className="mt-5 max-w-xs text-sm leading-relaxed text-muted">
            Independent tokens. Collective growth. Creator fees buy $HIVE and the strongest paired tokens, and everything bought is burned.
          </p>
          <p className="mt-5 inline-flex items-center gap-2 text-sm">
            <span aria-hidden="true" className={`h-2.5 w-2.5 ${isLive ? "bg-honey" : "bg-[#a89c86]"}`} style={{ clipPath: "var(--hex-clip)" }} />
            Protocol status: {isLive ? "live" : "prelaunch"}
          </p>
        </div>

        <nav aria-label="Footer" className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
          <Link href="/docs" className="text-muted transition-colors hover:text-ink">Documentation</Link>
          <External href={env.NEXT_PUBLIC_X_URL}>X</External>
          <Link href="/proof" className="text-muted transition-colors hover:text-ink">Proof</Link>
          <External href={env.NEXT_PUBLIC_GITHUB_URL}>GitHub</External>
          <Link href="/terms" className="text-muted transition-colors hover:text-ink">Terms</Link>
          <Link href="/risk" className="text-muted transition-colors hover:text-ink">Risk disclosures</Link>
        </nav>

        <dl className="grid content-start gap-3 text-sm">
          <Address label="$HIVE mint" value={env.NEXT_PUBLIC_HIVE_MINT} />
          <Address label="Fee wallet (dev wallet)" value={feeWallet(env)} />
        </dl>
      </div>
      <div className="shell rule py-6 text-xs leading-relaxed text-[#857d70]">
        Hive is experimental software. Fees go to the dev wallet, not a program; buybacks and burns are done by hand from it, and nothing has been audited. Tokens launched here can lose all value. Nothing on this site is financial advice.
      </div>
    </footer>
  );
}
