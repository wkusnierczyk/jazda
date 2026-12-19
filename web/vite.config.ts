import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";
import { cspPlugin } from "./build/csp.ts";
import { precachePlugin, SW_FILE } from "./build/precache.ts";
import { parseBackendUrl } from "./src/config.ts";

// The web app's build (docs/development.md, The web app). Two entries: the page (index.html) and
// the service worker (src/sw/sw.ts), which is written to /sw.js, not hashed, since the browser
// checks that one address for a new worker. The rest is hashed under assets/.

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

// The backend's address for the build: empty, the web app's own origin (src/config.ts).
const backendUrl = parseBackendUrl(process.env["BACKEND_URL"]);

// What npm run dev and npm run preview forward /api/ to: the backend's npm run dev by default, or
// BACKEND_URL. A build made with BACKEND_URL set calls it directly, so preview forwards nothing.
const devBackend = backendUrl === "" ? "http://127.0.0.1:8787" : backendUrl;

export default defineConfig(({ command }) => ({
  // Served at the root of its own origin: the manifest's scope and the worker's are "/".
  base: "/",
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    // In npm run dev the page calls its own origin, which forwards /api/ (server.proxy below).
    __BACKEND_URL__: JSON.stringify(command === "serve" ? "" : backendUrl),
  },
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  build: {
    target: "es2022",
    // No source maps: the source is public, and npm run dev serves it unbundled.
    sourcemap: false,
    rolldownOptions: {
      input: { index: "index.html", sw: "src/sw/sw.ts" },
      output: {
        entryFileNames: (chunk) => (chunk.name === "sw" ? SW_FILE : "assets/[name]-[hash].js"),
      },
    },
  },
  plugins: [cspPlugin(backendUrl), precachePlugin()],
  server: {
    proxy: { "/api/": { target: devBackend, changeOrigin: true } },
  },
  test: {
    environment: "happy-dom",
    include: ["test/**/*.test.{ts,tsx}"],
  },
}));
