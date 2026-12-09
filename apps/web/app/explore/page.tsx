import type { Metadata } from "next";
import Link from "next/link";
import type { TokenSort } from "@hive/database";
import { FeaturedCoins } from "@/components/FeaturedCoins";
import { TokenTable } from "@/components/TokenTable";
import { Empty, LoadError, PageHeader } from "@/components/ui";
import { listTokens } from "@/lib/data";
import { isLive } from "@/lib/server-status";
import { launchedCoins, unseenLaunched, type LaunchedCoin } from "@/lib/featured";

export const metadata: Metadata = { title: "Explore" };
export const dynamic = "force-dynamic";

const SORTS: Array<{ value: TokenSort; label: string }> = [
  { value: "rank", label: "Flywheel rank" },
  { value: "marketcap", label: "Market cap" },
  { value: "volume", label: "24h volume" },
  { value: "created", label: "Newest" },
];
const FILTERS = [
  { value: "all", label: "All tokens" },
  { value: "eligible", label: "Eligible for buybacks" },
  { value: "ineligible", label: "Not eligible" },
] as const;

export default async function Explore({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const q = (sp.q ?? "").slice(0, 64);
  const sort = (SORTS.find((s) => s.value === sp.sort)?.value ?? "rank") as TokenSort;
  const eligibility = FILTERS.find((f) => f.value === sp.show)?.value ?? "all";
  const tokens = await listTokens({ q, sort, eligibility });
  const rows = tokens.state === "ok" ? tokens.data : [];
  const filtered = q !== "" || eligibility !== "all";
  const qLower = q.trim().toLowerCase();
  const featured = eligibility === "all"
    ? unseenLaunched(launchedCoins(), rows.map((t) => t.mint)).filter((c) => matchesLaunch(c, qLower))
    : [];

  return (
    <>
      <PageHeader title="Explore" lede="Every token whose bonding curve is quoted in $HIVE, verified against the chain. Trending order is the flywheel rank: real buyers times the square root of their net volume." />
      <div className="shell">
        {/* A plain GET form: search, sort and filter work without JavaScript and are shareable as a URL. */}
        <form method="get" className="grid gap-3 border-y border-line py-4 md:grid-cols-[1fr_auto_auto_auto]" role="search">
          <label className="sr-only" htmlFor="q">Search by name, ticker or mint address</label>
          <input id="q" name="q" defaultValue={q} placeholder="Search name, ticker or mint address" className="field" autoComplete="off" spellCheck={false} />
          <label className="sr-only" htmlFor="sort">Sort by</label>
          <select id="sort" name="sort" defaultValue={sort} className="field md:w-44">
            {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <label className="sr-only" htmlFor="show">Eligibility</label>
          <select id="show" name="show" defaultValue={eligibility} className="field md:w-52">
            {FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
          <button type="submit" className="btn btn-quiet">Apply</button>
        </form>

        <div className="py-6" id="launched">
          {tokens.state === "error" && <LoadError message={tokens.message} />}
          {featured.length > 0 || rows.length > 0 ? (
            <>
              {featured.length > 0 && <FeaturedCoins coins={featured} />}
              {rows.length > 0 && <div className={featured.length > 0 ? "mt-8" : undefined}><TokenTable tokens={rows} /></div>}
              <p className="mt-4 text-sm text-muted">
                {rows.length + featured.length} {rows.length + featured.length === 1 ? "token" : "tokens"}. {rows.length > 0 ? "Indexed values are in $HIVE, the currency these tokens trade in. " : ""}<Link href="/proof#ranking" className="underline hover:text-ink">How ranking works</Link>
              </p>
            </>
          ) : tokens.state === "error" ? null : filtered && tokens.state === "ok" ? (
            <Empty title="No tokens match" body="Nothing fits that search and filter. Clear them to see every paired token." action={{ href: "/explore", label: "Clear search" }} />
          ) : (
            <Empty
              title="No tokens are paired to $HIVE yet"
              body={isLive ? "Tokens show up here within about a minute of launching." : "Indexed tokens show up here once the index is recording. The coins launched with Hive are listed above when they are configured."}
              action={{ href: "/launch", label: isLive ? "Launch a token" : "See how launching will work" }}
            />
          )}
        </div>
      </div>
    </>
  );
}

function matchesLaunch(c: LaunchedCoin, q: string): boolean {
  if (!q) return true;
  return c.name.toLowerCase().includes(q) || c.symbol.toLowerCase().includes(q) || c.mint.toLowerCase().includes(q);
}
