/**
 * What the service worker does, apart from the events that call it (`sw.ts`), so that tests drive
 * it with a made-up cache and network. It uses only what both a page and a worker have.
 *
 * - **Precache**: every file of the build, listed by `build/precache.ts`, is cached at install
 *   under a name made from their contents; activation deletes the caches of older builds.
 * - **The backend is never touched**: `/api/...`, another origin, and anything but a GET go to the
 *   network as if there were no worker. The backend's answers are `no-store` and stay that way.
 * - **A page load** goes to the network first, so a new build shows as soon as it is served, and
 *   falls back to this worker's cached page, precached as `/` (`SHELL`), offline, on a server error
 *   (5xx: the host's error page would hide the shell, which says the backend does not answer), or
 *   when the network has not answered within `PAGE_TIMEOUT_MS`: on a train, a weak signal would
 *   otherwise leave a blank screen until the browser gives up. So on a slow network a page can
 *   come from the build before, until the network answers on a later load.
 * - **A precached file** comes from the cache: its name carries its hash, or it is one of the few
 *   fixed files (the manifest, the icons) that the cache name changes with.
 */

import { CACHE_PREFIX, type Precache, SHELL } from "./shared";

export { CACHE_PREFIX, type Precache, SHELL };

/** What a request needs for routing; a navigation `Request` cannot be built outside a browser. */
export type RequestLike = Pick<Request, "method" | "url" | "mode">;

export type Route = "network" | "page" | "precached";

export async function install(caches: CacheStorage, precache: Precache, scope: string): Promise<void> {
  const cache = await caches.open(precache.cache);
  // cache: "reload", past the HTTP cache: the files without a hash in their name (the page, the
  // manifest, the icons) must be this build's, whatever caching headers the host gives them.
  await cache.addAll(precache.files.map((file) => new Request(new URL(file, scope), { cache: "reload" })));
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
  const path = url.pathname.slice(base.pathname.length) || SHELL;
  return url.search === "" && precache.files.includes(path) ? "precached" : "network";
}

/**
 * How a precached file is looked up: by its URL alone. `ignoreVary`, because a server may answer
 * with `Vary: Origin` (Vite's does), and the page's module script and stylesheet are asked with an
 * `Origin` header that the install's requests had not: matched on it, they would never be found.
 */
const MATCH: CacheQueryOptions = { ignoreVary: true };

/** How long a page load waits for the network before it takes the cached page. */
export const PAGE_TIMEOUT_MS = 3000;

/** The answer for a request `route` sent to `page` or `precached`. */
export async function respond(
  kind: Exclude<Route, "network">,
  request: Request,
  caches: CacheStorage,
  precache: Precache,
  scope: string,
  network: (request: Request) => Promise<Response>,
  timeoutMs = PAGE_TIMEOUT_MS,
): Promise<Response> {
  const cache = await caches.open(precache.cache);
  if (kind === "precached") return (await cache.match(request.url, MATCH)) ?? network(request);

  const shell = () => cache.match(new URL(SHELL, scope).href, MATCH);
  const fromNetwork = network(request);
  // A network failure after the cached page was taken is nobody's to handle.
  fromNetwork.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => {
      resolve("late");
    }, timeoutMs);
  });
  try {
    const first = await Promise.race([fromNetwork, late]);
    // Slow, or a server error: the cached page if there is one, else wait on (or pass the error on).
    if (first !== "late" && first.status < 500) return first;
    return (await shell()) ?? (await fromNetwork);
  } catch (error) {
    const cached = await shell();
    if (cached !== undefined) return cached;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
