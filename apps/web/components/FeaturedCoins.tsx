import { CopyAddress } from "@/components/CopyAddress";
import { TokenAvatar } from "@/components/ui";
import { pumpCoinUrl, solscanTokenUrl, type LaunchedCoin } from "@/lib/featured";

/** Static launched coins: name, the repo image, the mint, and the two public links. */
export function FeaturedCoins({ coins }: { coins: LaunchedCoin[] }) {
  if (coins.length === 0) return null;
  return (
    <ul className="grid gap-4 sm:grid-cols-2">
      {coins.map((c) => (
        <li key={c.mint} className="card flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:p-5">
          <TokenAvatar image={c.image} symbol={c.symbol} size={72} />
          <div className="min-w-0 flex-1">
            <p className="text-lg font-semibold leading-tight">
              {c.name} <span className="text-muted">${c.symbol}</span>
            </p>
            <CopyAddress value={c.mint} full className="mt-2 text-[0.8125rem] leading-snug text-ink sm:text-sm" />
            <div className="mt-3 flex flex-wrap gap-2">
              <a href={pumpCoinUrl(c.mint)} target="_blank" rel="noreferrer" className="btn btn-quiet min-h-11 px-4 text-sm">
                Pump.fun
              </a>
              <a href={solscanTokenUrl(c.mint)} target="_blank" rel="noreferrer" className="btn btn-quiet min-h-11 px-4 text-sm">
                Solscan
              </a>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
