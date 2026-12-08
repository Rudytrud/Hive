import type { NextConfig } from "next";

const config: NextConfig = {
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
