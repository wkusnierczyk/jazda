import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The tests run in the local Workers runtime (workerd), configured from
// wrangler.jsonc, never in plain Node.js. No test needs the open data API key.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // A fake key: the tests answer every call to OJP themselves (`ojpAnswers` in test/search.test.ts).
      miniflare: { bindings: { OJP_API_KEY: "test-key-not-a-real-one" } },
    }),
  ],
});
