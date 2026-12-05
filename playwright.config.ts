import { defineConfig, devices } from "@playwright/test";

/** E2E sur une base D1 locale ISOLÉE (.wrangler/e2e), vierge à chaque exécution, port 8788. */
const PORT = 8788;
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "off" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: [
      "npm run build:web",
      "rm -rf .wrangler/e2e",
      "npx wrangler d1 migrations apply DB --local --persist-to .wrangler/e2e",
      `npx wrangler dev --local --ip 127.0.0.1 --port ${PORT} --persist-to .wrangler/e2e --var APP_ENV:development --var DEV_AUTH:true`,
    ].join(" && "),
    url: `http://127.0.0.1:${PORT}/api/v1/me`,
    timeout: 180_000,
    reuseExistingServer: false,
    stdout: "ignore",
    stderr: "pipe",
  },
});
