import { createRequire } from "node:module";
import { defineConfig } from "vitest/config";

// @pump-fun/pump-sdk's ESM build does `import { BN } from "@coral-xyz/anchor"`, a CommonJS package. Node 22 (CI)
// rejects that named import ("Named export 'BN' not found"); Node 24 tolerates it. Tests load the SDK's CommonJS
// build instead, which behaves the same on every Node.
const require = createRequire(import.meta.url + "/../services/keeper/");
const pumpSdkCjs = require.resolve("@pump-fun/pump-sdk");

export default defineConfig({
  resolve: { alias: [{ find: /^@pump-fun\/pump-sdk$/, replacement: pumpSdkCjs }] },
  test: { include: ["tests/**/*.test.ts", "services/*/tests/**/*.test.ts"] },
});
