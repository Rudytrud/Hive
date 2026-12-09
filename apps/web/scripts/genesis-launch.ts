/**
 * Genesis on devnet: launches every coin in config/genesis-paired-tokens.json quoted in an EXISTING $HIVE (launched
 * outside Hive, e.g. by Proxima on Pump.fun), with a throwaway keypair. Same code path as the /launch/genesis admin
 * page (lib/genesis.ts); the page is what Pip uses on mainnet with his own wallet.
 *
 *   SOLANA_RPC_URL=<devnet> LAUNCH_WALLET=keys/throwaway.json HIVE_FEE_WALLET=<fee wallet address> HIVE_MINT=<$HIVE mint> \
 *   [APP_URL=http://localhost:3100] [GENESIS_CONFIG=../../config/genesis-paired-tokens.json] \
 *   [GENESIS_STATE=.genesis-state.json] pnpm exec tsx scripts/genesis-launch.ts
 *
 * HIVE_MINT (or hive.mint in the config) is required. Before signing anything it checks $HIVE is a live Pump.fun coin
 * that works as a quote token, that its creator fees already go 100% to the fee wallet (normally the launch wallet itself) (scripts/hive-fee-share.ts sets that on
 * devnet, or this key is $HIVE's creator and sets it in approval 1), and that the wallet holds enough SOL for the dev buys.
 * GENESIS_METADATA_BASE (else NEXT_PUBLIC_APP_URL, else APP_URL) resolves relative metadata URIs.
 * APP_URL set: registers each paired coin via /api/launch/confirm.
 * Rerun with the same GENESIS_STATE to resume; finished steps are skipped. Devnet only (genesis hash check).
 */
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { parseGenesisConfig } from "../lib/genesis-config";
import { formatReport, GENESIS_HASHES, runGenesis, type GenesisState } from "../lib/genesis";

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const here = dirname(fileURLToPath(import.meta.url));
const need = (n: string) => process.env[n] || (() => { throw new Error(`${n} is not set`); })();

async function main() {
  const connection = new Connection(need("SOLANA_RPC_URL"), "confirmed");
  if ((await connection.getGenesisHash()) !== DEVNET_GENESIS) throw new Error("SOLANA_RPC_URL is not devnet. Refusing to run.");
  const wallet = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(need("LAUNCH_WALLET"), "utf8"))));
  // The fee destination: the dev wallet (normally this launch wallet itself), not a program PDA.
  const feeWallet = new PublicKey(process.env.HIVE_FEE_WALLET ?? need("NEXT_PUBLIC_HIVE_FEE_WALLET"));
  const config = parseGenesisConfig(JSON.parse(readFileSync(process.env.GENESIS_CONFIG ?? resolve(here, "../../../config/genesis-paired-tokens.json"), "utf8")));
  const hiveMintStr = process.env.HIVE_MINT ?? config.hive.mint ?? (() => { throw new Error("HIVE_MINT is not set (and the config has no hive.mint)"); })();
  const statePath = process.env.GENESIS_STATE ?? resolve(here, "../.genesis-state.json");
  const app = process.env.APP_URL?.replace(/\/$/, "");
  const headers: Record<string, string> = process.env.VERCEL_BYPASS ? { "x-vercel-protection-bypass": process.env.VERCEL_BYPASS } : {};

  console.log(`creator ${wallet.publicKey.toBase58()}  ${(await connection.getBalance(wallet.publicKey)) / 1e9} SOL`);
  console.log(`fee wallet ${feeWallet.toBase58()}  state ${statePath}`);
  const rows = await runGenesis({
    connection,
    expectedGenesisHash: GENESIS_HASHES.devnet,
    signer: { publicKey: wallet.publicKey, signAll: async (txs) => txs.map((t) => (t.sign([wallet]), t)) },
    config,
    feeWallet,
    hiveMint: new PublicKey(hiveMintStr),
    // Base for relative metadata URIs written on-chain (keep it the public site, not localhost).
    appUrl: process.env.GENESIS_METADATA_BASE ?? process.env.NEXT_PUBLIC_APP_URL ?? app,
    store: {
      load: () => (existsSync(statePath) ? (JSON.parse(readFileSync(statePath, "utf8")) as GenesisState) : null),
      save: (s) => {
        // Atomic and private from the first byte: write a 0600 temp file, then rename over the journal.
        const tmp = `${statePath}.tmp`;
        writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
        chmodSync(tmp, 0o600);
        renameSync(tmp, statePath);
      },
    },
    register: app
      ? async (c) => {
          const res = await fetch(`${app}/api/launch/confirm`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(c) });
          console.log(`  ${c.symbol} register ${res.status} ${(await res.text()).slice(0, 160)}`);
          return res.ok;
        }
      : undefined,
    log: (l) => console.log(l),
  });
  console.log(`\n== genesis report\n${formatReport(rows, "devnet")}`);
}

main().catch((e) => {
  console.error(`STOPPED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
