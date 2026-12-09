"use client";

import { useState } from "react";
import { shortAddress } from "@hive/shared";

export function CopyAddress({ value, full = false, className = "" }: { value: string; full?: boolean; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={`num inline-flex min-h-11 max-w-full min-w-0 items-center gap-2 font-mono text-[0.8125rem] text-muted transition-colors hover:text-ink ${className}`}
      aria-label={copied ? "Address copied" : `Copy address ${value}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard blocked: the full address stays visible to select by hand */
        }
      }}
    >
      <span className={full ? "break-all text-left" : ""}>{full ? value : shortAddress(value, 6, 6)}</span>
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true" className="shrink-0">
        {copied ? <path d="M2.5 7.5l3 3 6-7" /> : <path d="M4.5 4.5v-2h7v7h-2M2.5 4.5h7v7h-7z" />}
      </svg>
      <span aria-live="polite" className="sr-only">{copied ? "Copied" : ""}</span>
    </button>
  );
}
