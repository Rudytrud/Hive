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
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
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

  return (
    <>
    <header data-scrolled={scrolled || undefined} className={`site-nav fixed inset-x-0 top-0 z-40 border-b transition-[background-color,backdrop-filter,border-color] duration-500 ${scrolled || open ? "border-line bg-page/80 backdrop-blur-xl backdrop-saturate-150" : "border-transparent bg-transparent"}`}>
      <div className="site-nav__bar shell flex items-center gap-6">
        <Link href="/" aria-label="Hive home" className="shrink-0">
          <Logo />
        </Link>

        <nav aria-label="Main" className="mx-auto hidden items-center gap-[clamp(1.25rem,3.6vw,4.25rem)] lg:flex">
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} aria-current={active(l.href) ? "page" : undefined} className={`nav-link relative py-2 text-[1.0625rem] ${active(l.href) ? "text-ink" : "text-ink/80"}`}>
              {l.label}
            </Link>
          ))}
        </nav>

        <div className="hidden items-center gap-3 lg:flex">
          <Link href="/launch" className="btn btn-quiet min-h-[3.25rem]">
            Launch Token
          </Link>
          <WalletButton />
        </div>

        <button type="button" className="ml-auto inline-flex h-11 w-11 items-center justify-center rounded-full lg:hidden" aria-expanded={open} aria-controls="mobile-menu" aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen((v) => !v)}>
          <svg width="26" height="26" viewBox="0 0 26 26" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
            {open ? <path d="M6 6l14 14M20 6L6 20" /> : <path d="M4 9h18M4 17h18" />}
          </svg>
        </button>
      </div>
    </header>

    {/* Outside <header> on purpose. The header has a view-transition-name and, once the menu
        is open, backdrop-filter; either one makes it the containing block for position:fixed
        descendants. Inside it, this panel's top-[5.5rem] and bottom-0 both resolved against the
        header's bottom edge, so the panel was 0px tall (the X showed, no links did).
        z-30 keeps the panel under the header bar (z-40, which holds the X) and above page content. */}
    {open && (
      <div id="mobile-menu" className={`fixed inset-x-0 bottom-0 z-30 overflow-y-auto overscroll-contain bg-page lg:hidden ${scrolled ? "top-[calc(4.5rem+1px)]" : "top-[calc(5.5rem+1px)]"}`}>
        <nav aria-label="Mobile" className="shell flex flex-col py-4">
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} onClick={() => setOpen(false)} aria-current={active(l.href) ? "page" : undefined} className={`display flex min-h-16 items-center border-b border-line text-[2rem] ${active(l.href) ? "text-amber" : "text-ink"}`}>
              {l.label}
            </Link>
          ))}
          <div className="mt-8 flex flex-col gap-3">
            <Link href="/launch" onClick={() => setOpen(false)} className="btn btn-quiet w-full">
              Launch Token
            </Link>
            <WalletButton fullWidth />
          </div>
        </nav>
      </div>
    )}
    </>
  );
}
