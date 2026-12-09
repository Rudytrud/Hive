import type { NextConfig } from "next";

const config: NextConfig = {
  // A second local build can sit next to a running one (NEXT_DIST_DIR=.next-alt); unset everywhere else.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  transpilePackages: ["@hive/shared", "@hive/config", "@hive/database", "@hive/ranking", "@hive/keeper", "@hive/indexer"],
  serverExternalPackages: ["postgres"],
  images: { unoptimized: true },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};
export default config;
