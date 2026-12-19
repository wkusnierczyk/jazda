/// <reference lib="webworker" />
/**
 * The service worker, built to `/sw.js` as a classic script (no `import` or `export`, which
 * `build/precache.ts` checks) and registered by `src/register-sw.ts`. What it does is `logic.ts`.
 * Web push (0.2.0) adds its `push` and `notificationclick` handlers here.
 *
 * A new build's worker waits until no window of the old one is open, then takes over. Pages load
 * from the network first, so a waiting worker holds back a new build's page only when the network
 * is slow or failing and the active worker serves its own cached page (`logic.ts`).
 */
import { activate, install, type Precache, respond, route } from "./logic";

declare const self: ServiceWorkerGlobalScope;

/** Replaced at build time by the list of the build's files (`build/precache.ts`). */
declare const __JAZDA_PRECACHE__: Precache;
const precache: Precache = __JAZDA_PRECACHE__;

self.addEventListener("install", (event) => {
  event.waitUntil(install(self.caches, precache, self.registration.scope));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(activate(self.caches, precache).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const kind = route(event.request, precache, self.registration.scope);
  if (kind === "network") return;
  event.respondWith(
    respond(kind, event.request, self.caches, precache, self.registration.scope, (request) => fetch(request)),
  );
});
