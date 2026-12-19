/**
 * The end-to-end runs, in Chromium at a phone's width, against the production build served by
 * `vite preview` (`docs/web-app.md`, *Tests*). Local only, not in CI: they need a browser
 * (`npx playwright install chromium`).
 *
 * - `npm run e2e`: every screen against the fake backend (`e2e/vite.fake.config.ts`), sample data
 *   only, and a screenshot of each into `e2e-results/screens/`.
 * - `npm run e2e:backend`: pairing and the devices against the backend's own `npm run dev`
 *   (`wrangler dev`, started here, in `../backend`), with the test playing the watch. Searches need
 *   the open data key, which a local run has not: the run checks that the screen says so.
 */
import { defineConfig, devices } from "@playwright/test";

const realBackend = process.env["E2E"] === "backend";
const port = realBackend ? 4176 : 4175;

export default defineConfig({
  testDir: "e2e",
  testMatch: realBackend ? "backend.spec.ts" : "fake.spec.ts",
  outputDir: "e2e-results/output",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: {
    ...devices["Pixel 7"],
    baseURL: `http://127.0.0.1:${String(port)}`,
    timezoneId: "Europe/Zurich",
    locale: "en-GB",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: realBackend
    ? [
        {
          command: "npx wrangler dev --port 8787 --ip 127.0.0.1",
          cwd: "../backend",
          env: { WRANGLER_HIDE_BANNER: "true", WRANGLER_SEND_METRICS: "false" },
          url: "http://127.0.0.1:8787/api/health",
          reuseExistingServer: true,
          timeout: 120_000,
        },
        {
          command: `npx vite preview --port ${String(port)} --strictPort --host 127.0.0.1`,
          url: `http://127.0.0.1:${String(port)}/`,
          reuseExistingServer: false,
        },
      ]
    : {
        command: `npx vite preview --config e2e/vite.fake.config.ts --port ${String(port)} --strictPort --host 127.0.0.1`,
        url: `http://127.0.0.1:${String(port)}/`,
        reuseExistingServer: false,
      },
});
