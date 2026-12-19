/**
 * What the service worker and the build that lists its files (`build/precache.ts`) share. Plain
 * types and values only, so the build's Node.js type-check reads it too.
 */

/** The build's files, relative to the worker's scope, and the cache they go in. */
export interface Precache {
  cache: string;
  files: readonly string[];
}

/** Every cache the worker makes starts with this, so activation deletes only its own. */
export const CACHE_PREFIX = "jazda-";

/**
 * The page, precached at the scope's root, `/`, not as `index.html`: a host may redirect
 * `/index.html` to `/` (Cloudflare's static assets do), and a cached answer that followed a
 * redirect is refused as the answer to a page load, which would break the offline start.
 */
export const SHELL = "./";

/** The page's file in the build, listed as `SHELL` (`build/precache.ts`). */
export const SHELL_FILE = "index.html";
