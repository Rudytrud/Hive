"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Logo } from "./Logo";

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
    const onScroll = () => setScrolled(window.scrollY > 16);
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
    <header className={`fixed inset-x-0 top-0 z-40 transition-[background-color,backdrop-filter] duration-300 ${scrolled || open ? "bg-page/90 backdrop-blur-lg" : "bg-transparent"}`}>
      <div className="shell">
        <div className="flex h-[5.25rem] items-center gap-6 border-b border-ink">
          <Link href="/" aria-label="Hive home" className="shrink-0">
            <Logo />
          </Link>

          <nav aria-label="Main" className="ml-auto hidden items-center gap-[clamp(1rem,3.4vw,3.5rem)] lg:flex">
            {LINKS.map((l) => (
              <Link key={l.href} href={l.href} aria-current={active(l.href) ? "page" : undefined} className="group relative py-2 text-[1.0625rem] font-medium text-ink">
                {l.label}
                <span aria-hidden="true" className={`absolute inset-x-0 bottom-0 h-[1.5px] origin-left bg-ink transition-transform duration-500 ease-out-expo ${active(l.href) ? "scale-x-100" : "scale-x-0 group-hover:scale-x-100"}`} />
              </Link>
            ))}
          </nav>

          <Link href="/launch" className="btn btn-primary ml-[clamp(1rem,4vw,5rem)] hidden min-h-12 lg:inline-flex">
            Launch token
          </Link>

          <button type="button" className="ml-auto inline-flex h-11 w-11 items-center justify-center lg:hidden" aria-expanded={open} aria-controls="mobile-menu" aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen((v) => !v)}>
            <svg width="26" height="26" viewBox="0 0 26 26" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
              {open ? <path d="M5 5l16 16M21 5L5 21" /> : <path d="M3 9h20M3 17h20" />}
            </svg>
          </button>
        </div>
      </div>

      {open && (
        <div id="mobile-menu" className="fixed inset-x-0 bottom-0 top-[5.25rem] z-40 overflow-y-auto bg-page lg:hidden">
          <nav aria-label="Mobile" className="shell flex flex-col py-4">
            {LINKS.map((l) => (
              <Link key={l.href} href={l.href} aria-current={active(l.href) ? "page" : undefined} className={`display flex min-h-16 items-center justify-between border-b border-line text-[2rem] ${active(l.href) ? "text-amber" : "text-ink"}`}>
                {l.label}
              </Link>
            ))}
            <Link href="/launch" className="btn btn-primary mt-8 w-full">
              Launch token
            </Link>
          </nav>
        </div>
      )}
    </header>
  );
}
