import { execFileSync } from "node:child_process";

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgresql://sidekick:sidekick@localhost:5432/sidekickae_test";

/** Apply the real migrations to the test database once per run. */
export default function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  execFileSync("npx", ["prisma", "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "pipe",
  });
}
