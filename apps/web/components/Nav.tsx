"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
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

  useEffect(() => setOpen(false), [pathname]);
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

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-carbon/92 backdrop-blur-md">
      <div className="shell flex h-16 items-center gap-6">
        <Link href="/" aria-label="Hive home" className="shrink-0">
          <Logo />
        </Link>

        <nav aria-label="Main" className="ml-4 hidden items-center gap-1 lg:flex">
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              aria-current={active(l.href) ? "page" : undefined}
              className={`px-3 py-2 text-[0.9375rem] transition-colors ${
                active(l.href) ? "text-ivory" : "text-muted hover:text-ivory"
              }`}
            >
              {l.label}
              <span
                aria-hidden="true"
                className={`mt-1 block h-px origin-left bg-honey transition-transform duration-300 ease-out-expo ${
                  active(l.href) ? "scale-x-100" : "scale-x-0"
                }`}
              />
            </Link>
          ))}
        </nav>

        <div className="ml-auto hidden items-center gap-3 lg:flex">
          <WalletButton />
          <Link href="/launch" className="btn btn-primary">
            Launch token
          </Link>
        </div>

        <button
          type="button"
          className="ml-auto inline-flex h-11 w-11 items-center justify-center lg:hidden"
          aria-expanded={open}
          aria-controls="mobile-menu"
          aria-label={open ? "Close menu" : "Open menu"}
          onClick={() => setOpen((v) => !v)}
        >
          <svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            {open ? <path d="M5 5l12 12M17 5L5 17" /> : <path d="M3 7h16M3 15h16" />}
          </svg>
        </button>
      </div>

      {open && (
        <div id="mobile-menu" className="fixed inset-x-0 top-16 bottom-0 z-40 overflow-y-auto bg-carbon lg:hidden">
          <nav aria-label="Mobile" className="shell flex flex-col py-4">
            {LINKS.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                aria-current={active(l.href) ? "page" : undefined}
                className={`rule flex min-h-14 items-center justify-between text-lg first:border-t-0 ${
                  active(l.href) ? "text-honey" : "text-ivory"
                }`}
              >
                {l.label}
              </Link>
            ))}
            <div className="rule mt-2 flex flex-col gap-3 pt-6">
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
