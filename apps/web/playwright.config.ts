import { defineConfig, devices } from "@playwright/test";

// End-to-end tests run against `pnpm s2rl serve` (built app + model proxy).
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:8799",
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    command: "pnpm -C ../.. s2rl serve --port 8799",
    url: "http://127.0.0.1:8799/api/health",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
