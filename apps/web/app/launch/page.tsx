import type { Metadata } from "next";
import { LaunchForm } from "@/components/LaunchForm";
import { PageHeader } from "@/components/ui";
import { isLive, status } from "@/lib/server-status";

export const metadata: Metadata = { title: "Launch a token" };

export default function Launch() {
  const storage = (process.env.METADATA_STORAGE === "pinata" && !!process.env.PINATA_JWT) || (process.env.METADATA_STORAGE === "database" && !!process.env.DATABASE_URL);
  const blockers = [...status.blockers, ...(isLive && !storage ? ["Metadata storage is not configured."] : [])];
  return (
    <>
      <PageHeader
        title="Launch a token"
        lede="Create a Pump.fun token whose bonding curve is quoted in $HIVE. You sign in your own wallet; Hive never sees your keys."
      />
      <div className="shell pb-8">
        {blockers.length > 0 && (
          <div className="card mb-10 px-7 py-6">
            <h2 className="text-base font-semibold">Launching opens when $HIVE is live</h2>
            <p className="mt-2 max-w-[68ch] text-[0.9375rem] leading-relaxed text-muted">
              A token can only be paired to $HIVE after $HIVE exists on-chain. The form below is the real one, shown so you can see what launching involves. It is switched off until then.
            </p>
          </div>
        )}
        <LaunchForm enabled={blockers.length === 0} blockers={blockers} />
      </div>
    </>
  );
}
