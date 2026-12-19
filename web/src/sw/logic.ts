/**
 * What the service worker does, apart from the events that call it (`sw.ts`), so that tests drive
 * it with a made-up cache and network. It uses only what both a page and a worker have.
 *
 * - **Precache**: every file of the build, listed by `build/precache.ts`, is cached at install
 *   under a name made from their contents; activation deletes the caches of older builds.
 * - **The backend is never touched**: `/api/...`, another origin, and anything but a GET go to the
 *   network as if there were no worker. The backend's answers are `no-store` and stay that way.
 * - **A page load** goes to the network first, so a new build shows at once, and falls back to the
 *   cached `index.html` offline.
 * - **A precached file** comes from the cache: its name carries its hash, or it is one of the few
 *   fixed files (the manifest, the icons) that the cache name changes with.
 */

import { CACHE_PREFIX, type Precache } from "./shared";

export { CACHE_PREFIX, type Precache };

/** What a request needs for routing; a navigation `Request` cannot be built outside a browser. */
export type RequestLike = Pick<Request, "method" | "url" | "mode">;

export type Route = "network" | "page" | "precached";

/** The page every navigation falls back to offline. */
export const SHELL = "index.html";

export async function install(caches: CacheStorage, precache: Precache, scope: string): Promise<void> {
  const cache = await caches.open(precache.cache);
  await cache.addAll(precache.files.map((file) => new URL(file, scope).href));
}

export async function activate(caches: CacheStorage, precache: Precache): Promise<void> {
  const names = await caches.keys();
  await Promise.all(
    names
      .filter((name) => name.startsWith(CACHE_PREFIX) && name !== precache.cache)
      .map((name) => caches.delete(name)),
  );
}

export function route(request: RequestLike, precache: Precache, scope: string): Route {
  if (request.method !== "GET") return "network";
  const url = new URL(request.url);
  const base = new URL(scope);
  if (url.origin !== base.origin) return "network";
  if (url.pathname.startsWith(new URL("api/", base).pathname)) return "network";
  if (request.mode === "navigate") return "page";
  const path = url.pathname.slice(base.pathname.length);
  return url.search === "" && precache.files.includes(path) ? "precached" : "network";
}

/**
 * How a precached file is looked up: by its URL alone. `ignoreVary`, because a server may answer
 * with `Vary: Origin` (Vite's does), and the page's module script and stylesheet are asked with an
 * `Origin` header that the install's requests had not: matched on it, they would never be found.
 */
const MATCH: CacheQueryOptions = { ignoreVary: true };

/** The answer for a request `route` sent to `page` or `precached`. */
export async function respond(
  kind: Exclude<Route, "network">,
  request: Request,
  caches: CacheStorage,
  precache: Precache,
  scope: string,
  network: (request: Request) => Promise<Response>,
): Promise<Response> {
  const cache = await caches.open(precache.cache);
  if (kind === "page") {
    try {
      return await network(request);
    } catch (error) {
      const shell = await cache.match(new URL(SHELL, scope).href, MATCH);
      if (shell !== undefined) return shell;
      throw error;
    }
  }
  return (await cache.match(request.url, MATCH)) ?? network(request);
}
