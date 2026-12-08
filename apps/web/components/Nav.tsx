"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { isLive } from "@/lib/env";
import { Logo } from "./Logo";
import { WalletButton } from "./WalletButton";

const LINKS = [
  { href: "/explore", label: "Explore" },
  { href: "/flywheel", label: "Flywheel" },
  { href: "/treasury", label: "Treasury" },
  { href: "/activity", label: "Activity" },
  { href: "/proof", label: "Proof" },
];

export function Nav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open]);

  const active = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const solid = scrolled || open;

  return (
    <header className={`fixed inset-x-0 top-0 z-40 transition-[background-color,border-color,backdrop-filter] duration-500 ${solid ? "border-b border-line bg-carbon/85 backdrop-blur-xl" : "border-b border-transparent"}`}>
      <div className="shell flex h-[4.5rem] items-center gap-6">
        <Link href="/" aria-label="Hive home" className="shrink-0">
          <Logo />
        </Link>
        {!isLive && (
          <span className="hidden items-center gap-2 border border-line px-2.5 py-1 text-xs text-[#a3a09a] sm:inline-flex" title="$HIVE has not launched. Every figure on this site is zero.">
            <span aria-hidden="true" className="h-1.5 w-1.5 bg-[#6b6a66]" style={{ clipPath: "var(--hex-clip)" }} />
            Prelaunch
          </span>
        )}

        <nav aria-label="Main" className="ml-auto hidden items-center gap-1 lg:flex">
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} aria-current={active(l.href) ? "page" : undefined} className={`group relative px-3.5 py-2 text-[0.875rem] tracking-[0.01em] transition-colors duration-300 ${active(l.href) ? "text-ivory" : "text-[#a3a09a] hover:text-ivory"}`}>
              {l.label}
              <span aria-hidden="true" className={`absolute inset-x-3.5 -bottom-0.5 h-px origin-left bg-honey transition-transform duration-500 ease-out-expo ${active(l.href) ? "scale-x-100" : "scale-x-0 group-hover:scale-x-100"}`} />
            </Link>
          ))}
        </nav>

        <div className="ml-4 hidden items-center gap-3 lg:flex">
          <WalletButton />
          <Link href="/launch" className="btn btn-primary">
            Launch token
          </Link>
        </div>

        <button type="button" className="ml-auto inline-flex h-11 w-11 items-center justify-center lg:hidden" aria-expanded={open} aria-controls="mobile-menu" aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen((v) => !v)}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            {open ? <path d="M5 5l14 14M19 5L5 19" /> : <path d="M3 8h18M3 16h18" />}
          </svg>
        </button>
      </div>

      {open && (
        <div id="mobile-menu" className="fixed inset-x-0 bottom-0 top-[4.5rem] z-40 overflow-y-auto bg-carbon lg:hidden">
          <nav aria-label="Mobile" className="shell flex flex-col py-6">
            {LINKS.map((l) => (
              <Link key={l.href} href={l.href} aria-current={active(l.href) ? "page" : undefined} className={`display flex min-h-16 items-center border-b border-line text-[2rem] ${active(l.href) ? "text-honey" : "text-ivory"}`}>
                {l.label}
              </Link>
            ))}
            <div className="mt-8 flex flex-col gap-3">
              <Link href="/launch" className="btn btn-primary w-full">
                Launch token
              </Link>
              <WalletButton fullWidth />
            </div>
          </nav>
        </div>
      )}
    </header>
  );
}
