import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@tracepilot/core": r("./packages/core/src/index.ts"),
      "@tracepilot/recovery": r("./packages/recovery/src/index.ts"),
      "@tracepilot/policy": r("./packages/policy/src/index.ts"),
      "@tracepilot/steel": r("./packages/steel/src/index.ts"),
      "@tracepilot/fixtures": r("./apps/fixtures/src/index.ts"),
      "@tracepilot/server": r("./apps/server/src/scenario.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Real-browser integration tests share one Chrome; keep files sequential.
    fileParallelism: false,
  },
});
