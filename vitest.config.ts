import { defineConfig } from "vitest/config";

// Node 25+ ships its own global localStorage, which hides jsdom's in tests and
// fails every test that touches storage. Turn it off where Node knows the flag
// (22.4+); older Node rejects it.
const noWebStorage = "--no-experimental-webstorage";
const execArgv = process.allowedNodeEnvironmentFlags.has(noWebStorage)
  ? [noWebStorage]
  : [];

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}", "tests/fake-agent/**/*.test.ts", "tests/phone-hub/**/*.test.mjs"],
    setupFiles: ["src/vitest.setup.ts"],
    poolOptions: { forks: { execArgv } },
  },
});
