/**
 * The service worker's precache: after the build is written, lists every file in `dist/` but the
 * worker itself and source maps, names a cache after their contents, and writes both into
 * `dist/sw.js` in place of `__JAZDA_PRECACHE__` (`src/sw/sw.ts`). A build whose files change gets a
 * new cache name, so a new worker, which installs them and deletes the old cache (`src/sw/logic.ts`).
 *
 * It also fails the build unless the worker is one self-contained classic script, which is how
 * `/sw.js` is registered: its chunk loads no other chunk, statically or by `import()`, and exports
 * nothing; and the written file compiles as a script, so no `import.meta` either.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { Script } from "node:vm";
import type { Plugin } from "vite";
import { CACHE_PREFIX, type Precache, SHELL, SHELL_FILE } from "../src/sw/shared.ts";

export const SW_FILE = "sw.js";
export const PLACEHOLDER = "__JAZDA_PRECACHE__";

/** Every file under `dir`, relative to it with `/` separators, sorted. */
export function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(relative(dir, path).split(sep).join("/"));
    }
  };
  walk(dir);
  return out.sort();
}

/** Whether a built file is precached: everything but the worker and source maps. */
export function precached(file: string): boolean {
  return file !== SW_FILE && !file.endsWith(".map");
}

/**
 * The precache of these files: their list, with the page as `SHELL` (`src/sw/shared.ts`), and a
 * cache named after their paths and contents.
 */
export function precacheFor(files: readonly { path: string; content: Uint8Array }[]): Precache {
  const kept = files.filter((file) => precached(file.path)).sort((a, b) => (a.path < b.path ? -1 : 1));
  const hash = createHash("sha256");
  for (const file of kept) {
    hash.update(file.path).update("\0").update(file.content).update("\0");
  }
  return {
    cache: CACHE_PREFIX + hash.digest("hex").slice(0, 16),
    files: kept.map((file) => (file.path === SHELL_FILE ? SHELL : file.path)),
  };
}

/** The worker's code with the precache written in; the placeholder must be there exactly once. */
export function inject(source: string, precache: Precache): string {
  const parts = source.split(PLACEHOLDER);
  if (parts.length !== 2) {
    throw new Error(`${SW_FILE}: expected ${PLACEHOLDER} once, found it ${String(parts.length - 1)} times`);
  }
  return parts.join(JSON.stringify(precache));
}

/** Throws unless the worker's chunk loads no other chunk, statically or by `import()`, and exports nothing. */
export function assertSelfContained(chunk: {
  imports: readonly string[];
  dynamicImports: readonly string[];
  exports: readonly string[];
}): void {
  const loads = [...chunk.imports, ...chunk.dynamicImports];
  if (loads.length > 0 || chunk.exports.length > 0) {
    throw new Error(
      `${SW_FILE} must be one classic script: it loads [${loads.join(", ")}] and exports [${chunk.exports.join(", ")}]`,
    );
  }
}

/** Throws unless `source` compiles as a classic script; compiling runs none of it. */
export function assertClassicScript(source: string): void {
  try {
    new Script(source, { filename: SW_FILE });
  } catch (error) {
    throw new Error(`${SW_FILE} must be a classic script: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

export function precachePlugin(): Plugin {
  let outDir = "";
  return {
    name: "jazda-precache",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    generateBundle(_options, bundle) {
      const sw = bundle[SW_FILE];
      if (sw?.type !== "chunk") this.error(`the build has no ${SW_FILE} chunk`);
      assertSelfContained(sw);
    },
    writeBundle() {
      const files = listFiles(outDir).map((path) => ({ path, content: readFileSync(join(outDir, path)) }));
      const precache = precacheFor(files);
      const swPath = join(outDir, SW_FILE);
      const worker = inject(readFileSync(swPath, "utf8"), precache);
      assertClassicScript(worker);
      writeFileSync(swPath, worker);
      this.info(`precache ${precache.cache}: ${String(precache.files.length)} files`);
    },
  };
}
