import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    environment: "node",
    env: {
      DATABASE_URL:
        process.env.TEST_DATABASE_URL ?? "postgresql://sidekick:sidekick@localhost:5432/sidekickae_test",
    },
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/global-setup.ts"],
    // Tests share one Postgres database, so run files serially.
    fileParallelism: false,
    testTimeout: 20000,
  },
});
