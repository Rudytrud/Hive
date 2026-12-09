"use client";
import { feeWallet } from "@hive/config";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatUnits } from "@hive/shared";
import { env, PROTOCOL } from "@/lib/env";
import { imageProblem, launchSchema, parseTokenAmount, type LaunchInput } from "@/lib/launch-schema";
import { WalletButton } from "./WalletButton";

type Step = "idle" | "uploading" | "building" | "signing" | "sending" | "confirming" | "first_buy" | "fee_share" | "indexing" | "done";
const STEP_TEXT: Record<Step, string> = {
  idle: "",
  uploading: "Uploading image and metadata",
  building: "Building and simulating the transaction",
  signing: "Waiting for approval in your wallet",
  sending: "Sending the create transaction",
  confirming: "Waiting for confirmation",
  first_buy: "Sending your first buy",
  fee_share: "Setting the fee share",
  indexing: "Verifying the pairing on-chain",
  done: "Token created",
};
const EMPTY: LaunchInput = { name: "", symbol: "", description: "", website: "", x: "", telegram: "", initialBuy: "" };

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-err`} className="mt-1.5 text-sm text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1.5 text-sm text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function LaunchForm({ enabled, blockers }: { enabled: boolean; blockers: string[] }) {
  const router = useRouter();
  const { connection } = useConnection();
  const { publicKey, signAllTransactions, connected } = useWallet();
  const [values, setValues] = useState<LaunchInput>(EMPTY);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof LaunchInput | "image", string>>>({});
  const [step, setStep] = useState<Step>("idle");
  const [failure, setFailure] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const busy = useRef(false); // blocks a second submit before React re-renders

  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const set = (k: keyof LaunchInput) => (e: { target: { value: string } }) => {
    setValues((v) => ({ ...v, [k]: e.target.value }));
    setErrors((er) => ({ ...er, [k]: undefined }));
  };
  const attrs = (k: keyof LaunchInput) => ({
    id: k,
    name: k,
    value: values[k],
    onChange: set(k),
    className: "field",
    "aria-invalid": !!errors[k],
    "aria-describedby": errors[k] ? `${k}-err` : undefined,
  });

  const initialBuy = /^\d*(\.\d{0,6})?$/.test(values.initialBuy) ? parseTokenAmount(values.initialBuy || "0") : 0n;
  const working = step !== "idle" && step !== "done";

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!enabled || busy.current) return;
    setFailure(null);
    setWarning(null);

    const parsed = launchSchema.safeParse(values);
    const next: typeof errors = {};
    if (!parsed.success) for (const issue of parsed.error.issues) next[issue.path[0] as keyof LaunchInput] ??= issue.message;
    const img = imageProblem(file);
    if (img) next.image = img;
    setErrors(next);
    if (Object.keys(next).length > 0) {
      document.getElementById(Object.keys(next)[0] === "image" ? "image" : Object.keys(next)[0])?.focus();
      return;
    }
    if (!publicKey || !signAllTransactions) return setFailure("Connect a wallet that can sign transactions first.");
    const treasury = feeWallet(env);
    if (!env.NEXT_PUBLIC_HIVE_MINT || !treasury) return;

    busy.current = true;
    try {
      setStep("uploading");
      const form = new FormData();
      Object.entries(values).forEach(([k, v]) => form.append(k, v));
      form.append("image", file!);
      const up = await fetch("/api/metadata", { method: "POST", body: form });
      const meta = (await up.json()) as { uri?: string; image?: string; error?: string };
      if (!up.ok || !meta.uri) throw new Error(meta.error ?? "The image could not be stored. Try again.");

      setStep("building");
      const { planLaunch } = await import("@/lib/launch");
      const plan = await planLaunch({
        connection,
        creator: publicKey,
        hiveMint: new PublicKey(env.NEXT_PUBLIC_HIVE_MINT),
        treasury: new PublicKey(treasury),
        treasuryShareBps: env.NEXT_PUBLIC_TREASURY_FEE_SHARE_BPS,
        name: values.name.trim(),
        symbol: values.symbol.trim(),
        uri: meta.uri,
        initialBuyHive: initialBuy,
      });

      setStep("signing");
      const signed = await signAllTransactions([plan.createTx, plan.feeShareTx, ...(plan.buyTx ? [plan.buyTx] : [])]);
      const [createTx, feeShareTx, buyTx] = signed;

      setStep("sending");
      const signature = await connection.sendRawTransaction(createTx.serialize(), { skipPreflight: false, maxRetries: 3 });
      setStep("confirming");
      const conf = await connection.confirmTransaction({ signature, blockhash: plan.blockhash, lastValidBlockHeight: plan.lastValidBlockHeight }, "confirmed");
      if (conf.value.err) throw new Error("The create transaction failed on-chain. No token was created and only the network fee was spent.");

      const mint = plan.mint.publicKey.toBase58();
      if (buyTx) {
        // Large first buys go in their own transaction (create + buy is over Solana's size limit).
        setStep("first_buy");
        try {
          const sigBuy = await connection.sendRawTransaction(buyTx.serialize(), { maxRetries: 3 });
          const b = await connection.confirmTransaction({ signature: sigBuy, blockhash: plan.blockhash, lastValidBlockHeight: plan.lastValidBlockHeight }, "confirmed");
          if (b.value.err) throw new Error("buy failed");
        } catch {
          setWarning("Your token exists. Your first buy could not be confirmed: check your wallet's activity before buying again, because it may still go through.");
        }
      }
      setStep("fee_share");
      try {
        const sig2 = await connection.sendRawTransaction(feeShareTx.serialize(), { maxRetries: 3 });
        const f = await connection.confirmTransaction({ signature: sig2, blockhash: plan.blockhash, lastValidBlockHeight: plan.lastValidBlockHeight }, "confirmed");
        if (f.value.err) throw new Error("fee share failed");
      } catch {
        setWarning("Your token exists, but the fee-share transaction did not land. Until it is set, the token is listed without the “Launched on Hive” mark.");
      }

      setStep("indexing");
      await fetch("/api/launch/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mint, signature, name: values.name.trim(), symbol: values.symbol.trim(), uri: meta.uri, image: meta.image }),
      }).catch(() => null);

      setStep("done");
      router.push(`/coins/${mint}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      setFailure(
        /reject|denied|cancel/i.test(msg)
          ? "You declined the request in your wallet. Nothing was sent."
          : /blockhash|expired|block height/i.test(msg)
            ? "The transaction expired before it confirmed. Nothing was created. Try again."
            : /fetch|network|429|503/i.test(msg) && !/stored/.test(msg)
              ? "The Solana RPC did not respond. Nothing was sent. Try again in a moment."
              : msg || "The launch failed. Nothing was created.",
      );
      setStep("idle");
    } finally {
      busy.current = false;
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="grid gap-12 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <fieldset disabled={!enabled || working} className="grid min-w-0 gap-6 disabled:opacity-60">
        <legend className="sr-only">Token details</legend>
        <div className="grid gap-6 sm:grid-cols-[1fr_12rem]">
          <Field id="name" label="Name" error={errors.name}>
            <input {...attrs("name")} maxLength={32} autoComplete="off" />
          </Field>
          <Field id="symbol" label="Ticker" error={errors.symbol}>
            <input {...attrs("symbol")} maxLength={10} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
          </Field>
        </div>
        <Field id="description" label="Description" hint="Optional. Up to 500 characters." error={errors.description}>
          <textarea {...attrs("description")} rows={3} maxLength={500} />
        </Field>
        <Field id="image" label="Image" hint="PNG, JPG, WebP or GIF, up to 2 MB. Square works best." error={errors.image}>
          <div className="flex items-center gap-4">
            <span className="flex h-16 w-16 shrink-0 items-center justify-center bg-raised text-xs text-muted" style={{ clipPath: "var(--hex-clip)" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {preview ? <img src={preview} alt="Preview of the token image" className="h-full w-full object-cover" /> : "None"}
            </span>
            <input
              id="image"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              aria-invalid={!!errors.image}
              aria-describedby={errors.image ? "image-err" : "image-hint"}
              className="block w-full text-sm text-muted file:mr-4 file:min-h-11 file:cursor-pointer file:border-0 file:bg-raised file:px-4 file:text-sm file:text-ink"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setErrors((er) => ({ ...er, image: undefined }));
              }}
            />
          </div>
        </Field>
        <div className="grid gap-6 sm:grid-cols-3">
          <Field id="website" label="Website" error={errors.website}>
            <input {...attrs("website")} type="url" inputMode="url" placeholder="https://" />
          </Field>
          <Field id="x" label="X" error={errors.x}>
            <input {...attrs("x")} type="url" inputMode="url" placeholder="https://x.com/" />
          </Field>
          <Field id="telegram" label="Telegram" error={errors.telegram}>
            <input {...attrs("telegram")} type="url" inputMode="url" placeholder="https://t.me/" />
          </Field>
        </div>
        <div className="grid gap-6 sm:grid-cols-2">
          <Field id="quote" label="Paired with">
            <input id="quote" className="field" value="$HIVE (locked)" readOnly aria-describedby="quote-hint" />
            <p id="quote-hint" className="mt-1.5 text-sm text-muted">
              Every token launched here trades against $HIVE. This cannot be changed.
            </p>
          </Field>
          <Field id="initialBuy" label="Your first buy, in $HIVE" hint="Optional. Bought in the same transaction that creates the token." error={errors.initialBuy}>
            <input {...attrs("initialBuy")} inputMode="decimal" placeholder="0" autoComplete="off" />
          </Field>
        </div>
      </fieldset>

      <aside className="card h-fit p-7 lg:sticky lg:top-28">
        <h2 className="text-base font-semibold">Summary</h2>
        <dl className="mt-4 grid gap-3 text-sm">
          {[
            ["Token", values.name ? `${values.name}${values.symbol ? ` ($${values.symbol.toUpperCase()})` : ""}` : "Not named yet"],
            ["Paired with", "$HIVE"],
            ["First buy", initialBuy > 0n ? `${formatUnits(initialBuy, 6, 6)} HIVE, plus up to 3% slippage` : "None"],
            ["SOL needed", "About 0.035 SOL (rent and network fees, estimate)"],
            ["Hive launch fee", "None"],
            ["Creator fees", `${100 - PROTOCOL.treasuryFeeSharePct}% to you, ${PROTOCOL.treasuryFeeSharePct}% to the Hive treasury`],
            ["Wallet approvals", "One prompt, two transactions: create, then fee share"],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 border-b border-[#ddd2c0] pb-3">
              <dt className="shrink-0 text-muted">{k}</dt>
              <dd className="text-right">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-xs leading-relaxed text-muted">Pump.fun&apos;s own trading fees apply to every trade. The exact network cost is shown by your wallet before you approve.</p>

        <div className="mt-6">
          {!enabled ? (
            <div>
              <button type="button" className="btn w-full" disabled>
                Launching is not open yet
              </button>
              <ul className="mt-4 grid gap-1.5 text-sm text-muted">
                {blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>
          ) : !connected ? (
            <WalletButton fullWidth />
          ) : (
            <button type="submit" className="btn btn-primary w-full" disabled={working}>
              {working ? "Launching…" : "Launch token"}
            </button>
          )}
        </div>

        <div aria-live="polite" className="mt-4 min-h-5 text-sm">
          {working && <p className="text-ink">{STEP_TEXT[step]}…</p>}
          {failure && (
            <p role="alert" className="text-danger">
              {failure}
            </p>
          )}
          {warning && <p className="text-honey">{warning}</p>}
        </div>
      </aside>
    </form>
  );
}
