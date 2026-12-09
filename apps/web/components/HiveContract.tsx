import { CopyAddress } from "@/components/CopyAddress";
import { hiveMintAddress, pumpCoinUrl, solscanTokenUrl } from "@/lib/featured";

/** $HIVE mint in the hero. Uses the public env when set, otherwise the known mainnet mint. */
export function HiveContract({ configured }: { configured: string | null | undefined }) {
  const mint = hiveMintAddress(configured);
  return (
    <div id="hive-contract" className="mt-6 max-w-full rounded-[1.25rem] border border-line bg-surface/80 p-4 sm:mt-8 sm:p-5">
      <p className="text-[0.75rem] font-medium uppercase tracking-[0.14em] text-muted">$HIVE contract</p>
      <CopyAddress value={mint} full className="mt-2 items-start text-[0.95rem] font-medium leading-snug text-ink sm:text-base" />
      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <a href={pumpCoinUrl(mint)} target="_blank" rel="noreferrer" className="btn btn-quiet min-h-11 w-full px-5 text-sm sm:w-auto">
          Pump.fun
        </a>
        <a href={solscanTokenUrl(mint)} target="_blank" rel="noreferrer" className="btn btn-quiet min-h-11 w-full px-5 text-sm sm:w-auto">
          Solscan
        </a>
      </div>
    </div>
  );
}
