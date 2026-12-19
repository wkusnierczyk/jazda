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
