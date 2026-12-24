import { defineConfig } from "@playwright/test";

/** One-off screenshot run against a manually started vite on :1436. */
export default defineConfig({
  testDir: "./tests/browser",
  testMatch: "live-working-status.spec.ts",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:1436",
    viewport: { width: 900, height: 640 },
    trace: "off",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
