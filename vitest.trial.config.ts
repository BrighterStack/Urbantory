import { defineConfig } from "vitest/config";

// The MarketMan dress rehearsal (see trial/marketman-week.trial.ts). Not part of `npm test`.
export default defineConfig({
  resolve: { alias: { "@": process.cwd() } },
  test: { include: ["trial/**/*.trial.ts"], setupFiles: ["trial/setup.ts"] },
});
