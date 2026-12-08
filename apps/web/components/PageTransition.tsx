"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

type Doc = Document & { startViewTransition?: (cb: () => Promise<void> | void) => unknown };

/**
 * Page changes use the browser's View Transitions: the old page lifts and fades,
 * the new one settles in (see ::view-transition rules in globals.css).
 * Browsers without it, reduced motion, modified clicks and external links navigate normally.
 */
export function PageTransition() {
  const router = useRouter();
  const pathname = usePathname();
  const done = useRef<(() => void) | null>(null);

  useEffect(() => {
    // The new route has rendered: let the transition finish.
    const finish = done.current;
    if (!finish) return;
    done.current = null;
    requestAnimationFrame(() => requestAnimationFrame(finish));
  }, [pathname]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const doc = document as Doc;
      if (!doc.startViewTransition || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname.startsWith("/api/") || url.pathname === window.location.pathname) return;
      e.preventDefault();
      e.stopPropagation();
      if (done.current) return;
      doc.startViewTransition(
        () =>
          new Promise<void>((resolve) => {
            done.current = resolve;
            router.push(url.pathname + url.search + url.hash);
            window.setTimeout(() => {
              if (done.current === resolve) done.current = null;
              resolve();
            }, 1800); // never leave the page frozen if the route is slow
          }),
      );
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [router]);

  return null;
}
