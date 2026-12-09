/**
 * Headless end-to-end launch against a running Hive web app on devnet: it does exactly what the launch form
 * does (upload metadata, plan, sign, send, set fee sharing, confirm) with a throwaway keypair instead of a
 * browser wallet, then checks that the coin's pages render.
 *
 *   APP_URL=http://localhost:3100 LAUNCH_WALLET=keys/throwaway.json SOLANA_RPC_URL=... \
 *   NEXT_PUBLIC_HIVE_MINT=... NEXT_PUBLIC_HIVE_FEE_WALLET=... pnpm exec tsx scripts/e2e-launch.ts
 *
 * Devnet only: it refuses to run unless NEXT_PUBLIC_SOLANA_NETWORK is devnet.
 */
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { planLaunch } from "../lib/launch";

if (process.env.NEXT_PUBLIC_SOLANA_NETWORK !== "devnet") throw new Error("e2e-launch runs on devnet only");
const app = (process.env.APP_URL ?? "http://localhost:3100").replace(/\/$/, "");
const rpc = process.env.SOLANA_RPC_URL!;
const wallet = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.LAUNCH_WALLET!, "utf8"))));
const connection = new Connection(rpc, "confirmed");
const headers: Record<string, string> = process.env.VERCEL_BYPASS ? { "x-vercel-protection-bypass": process.env.VERCEL_BYPASS } : {};

/** A 32x32 solid PNG, built by hand so the script needs no image library. */
function png(r: number, g: number, b: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(t));
    return Buffer.concat([len, t, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(32, 0);
  ihdr.writeUInt32BE(32, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: 32 }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: 32 }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** Polls for confirmation over HTTP (the box's RPC proxy has no websocket). */
async function confirm(signature: string, lastValidBlockHeight: number) {
  for (;;) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const st = value[0];
    if (st?.err) throw new Error(`${signature} failed ${JSON.stringify(st.err)}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return;
    if ((await connection.getBlockHeight("confirmed")) > lastValidBlockHeight) throw new Error(`${signature} expired`);
    await new Promise((r) => setTimeout(r, 1500));
  }
}

async function page(path: string, expect?: string) {
  const res = await fetch(app + path, { headers });
  const html = await res.text();
  const ok = res.ok && (!expect || html.includes(expect));
  console.log(`${ok ? "ok  " : "FAIL"} GET ${path} ${res.status}${expect ? ` (expects ${expect.slice(0, 12)}…: ${html.includes(expect)})` : ""}`);
  return ok;
}

async function main() {
  if ((await connection.getGenesisHash()) !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("SOLANA_RPC_URL is not devnet. Refusing to run.");
  const name = `Hive E2E ${new Date().toISOString().slice(11, 16).replace(":", "")}`;
  const symbol = "HE2E";
  const form = new FormData();
  for (const [k, v] of Object.entries({ name, symbol, description: "Headless end-to-end launch on devnet.", website: "", x: "", telegram: "", initialBuy: "0" })) form.append(k, v);
  form.append("image", new Blob([new Uint8Array(png(242, 183, 5))], { type: "image/png" }), "token.png");
  const up = await fetch(`${app}/api/metadata`, { method: "POST", body: form, headers });
  const meta = (await up.json()) as { uri?: string; image?: string; error?: string };
  if (!up.ok || !meta.uri) throw new Error(`metadata: ${up.status} ${meta.error}`);
  console.log(`metadata ${meta.uri}`);
  const served = await fetch(meta.uri, { headers });
  console.log(`metadata served ${served.status} ${JSON.stringify(await served.json()).slice(0, 120)}`);

  const plan = await planLaunch({
    connection,
    creator: wallet.publicKey,
    hiveMint: new PublicKey(process.env.NEXT_PUBLIC_HIVE_MINT!),
    treasury: new PublicKey(process.env.NEXT_PUBLIC_HIVE_FEE_WALLET!),
    treasuryShareBps: Number(process.env.NEXT_PUBLIC_TREASURY_FEE_SHARE_BPS ?? 2000),
    name,
    symbol,
    uri: meta.uri,
    initialBuyHive: 0n,
  });
  plan.createTx.sign([wallet]);
  plan.feeShareTx.sign([wallet]);
  const signature = await connection.sendRawTransaction(plan.createTx.serialize(), { maxRetries: 3 });
  await confirm(signature, plan.lastValidBlockHeight);
  const mint = plan.mint.publicKey.toBase58();
  console.log(`created ${mint} https://explorer.solana.com/tx/${signature}?cluster=devnet`);
  const sig2 = await connection.sendRawTransaction(plan.feeShareTx.serialize(), { maxRetries: 3 });
  await confirm(sig2, plan.lastValidBlockHeight);
  console.log(`fee share https://explorer.solana.com/tx/${sig2}?cluster=devnet`);

  const res = await fetch(`${app}/api/launch/confirm`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ mint, signature, name, symbol, uri: meta.uri, image: meta.image }),
  });
  console.log(`confirm ${res.status} ${(await res.text()).slice(0, 200)}`);

  let ok = res.ok;
  for (const [path, expect] of [["/", undefined], ["/launch", undefined], ["/explore", symbol], [`/coins/${mint}`, symbol], ["/treasury", undefined], ["/activity", undefined], ["/flywheel", undefined], ["/proof", undefined], ["/api/health", undefined]] as const) {
    ok = (await page(path, expect)) && ok;
  }
  if (!ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
