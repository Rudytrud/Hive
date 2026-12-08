import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "./globals.css";
import { Providers } from "@/components/Providers";
import { Nav } from "@/components/Nav";
import { Footer } from "@/components/Footer";
import { env, isLive } from "@/lib/env";

export const metadata: Metadata = {
  metadataBase: env.NEXT_PUBLIC_APP_URL ? new URL(env.NEXT_PUBLIC_APP_URL) : undefined,
  title: { default: "Hive: independent tokens, collective growth", template: "%s | Hive" },
  description: "Launch tokens into a connected Solana ecosystem powered by an automated buyback-and-burn engine.",
  icons: { icon: "/icon.svg" },
  openGraph: { title: "Hive", description: "Independent tokens. Collective growth.", type: "website" },
};
export const viewport: Viewport = { themeColor: "#141414", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className="min-h-dvh">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:bg-honey focus:px-4 focus:py-2 focus:text-carbon">
          Skip to content
        </a>
        <Providers>
          <Nav />
          {!isLive && (
            <p className="border-b border-line bg-surface py-2.5 text-center text-sm text-muted">
              <span className="shell block">Hive is in prelaunch. $HIVE has not launched, so every figure on this site is zero.</span>
            </p>
          )}
          <main id="main">{children}</main>
          <Footer />
        </Providers>
      </body>
    </html>
  );
}
