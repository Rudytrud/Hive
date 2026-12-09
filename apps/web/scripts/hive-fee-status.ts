/**
 * READ-ONLY. Reports whether $HIVE's Pump.fun fee sharing already sends 100% of its creator fees to the Hive vault PDA,
 * who controls it, and whether that is the expected creator wallet. Signs and sends nothing. Any cluster.
 *
 *   SOLANA_RPC_URL=... HIVE_MINT=... NEXT_PUBLIC_HIVE_PROGRAM_ID=... [EXPECTED_CREATOR=<wallet>] pnpm exec tsx scripts/hive-fee-status.ts
 * EXPECTED_CREATOR defaults to hive.creator for the RPC's network from config/genesis-paired-tokens.json.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, PublicKey } from "@solana/web3.js";
import { parseGenesisConfig } from "../lib/genesis-config";
import { networkOf } from "../lib/genesis";
import { checkHiveMint, hiveFeeStatus } from "../lib/hive-mint";

const here = dirname(fileURLToPath(import.meta.url));
const need = (n: string) => process.env[n] || (() => { throw new Error(`${n} is not set`); })();

async function main() {
  const connection = new Connection(need("SOLANA_RPC_URL"), "confirmed");
  const net = networkOf(await connection.getGenesisHash());
  const config = parseGenesisConfig(JSON.parse(readFileSync(process.env.GENESIS_CONFIG ?? resolve(here, "../../../config/genesis-paired-tokens.json"), "utf8")));
  const hive = new PublicKey(process.env.HIVE_MINT ?? config.hive.mint ?? need("HIVE_MINT"));
  const vault = PublicKey.findProgramAddressSync([Buffer.from("sol_vault")], new PublicKey(need("NEXT_PUBLIC_HIVE_PROGRAM_ID")))[0];
  const expected = process.env.EXPECTED_CREATOR ?? (net ? config.hive.creator[net] : undefined);
  console.log(`network ${net ?? "unknown"}  $HIVE ${hive.toBase58()}  vault ${vault.toBase58()}  expected creator ${expected ?? "(none)"}`);
  const info = await checkHiveMint(connection, hive);
  console.log(`mint check: ok (${info.stage}, token program ${info.tokenProgram}, curve creator ${info.curveCreator})`);
  const st = await hiveFeeStatus(connection, hive, vault, expected ? new PublicKey(expected) : undefined);
  console.log(`fee sharing: ${st.state.toUpperCase()}\n  ${st.detail}`);
  if (st.state !== "match" || st.adminIsExpectedCreator === false) process.exitCode = 2;
}
main().catch((e) => {
  console.error(`STOPPED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
