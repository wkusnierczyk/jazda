import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assertClassicScript, assertSelfContained, inject, listFiles, PLACEHOLDER, precached, precacheFor } from "../build/precache";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("precacheFor", () => {
  const files = [
    { path: "index.html", content: bytes("<html>") },
    { path: "sw.js", content: bytes("worker") },
    { path: "assets/index-abc.js", content: bytes("app") },
    { path: "assets/index-abc.js.map", content: bytes("map") },
  ];

  it("lists every built file but the worker and source maps, the page as the root", () => {
    expect(precacheFor(files).files).toEqual(["assets/index-abc.js", "./"]);
    expect(precached("sw.js")).toBe(false);
    expect(precached("manifest.webmanifest")).toBe(true);
  });

  it("names the cache after the files' paths and contents", () => {
    const one = precacheFor(files);
    expect(one.cache).toMatch(/^jazda-[0-9a-f]{16}$/);
    expect(precacheFor([...files].reverse()).cache).toBe(one.cache);
    expect(precacheFor(files.map((f) => (f.path === "index.html" ? { ...f, content: bytes("<html >") } : f))).cache).not.toBe(
      one.cache,
    );
    expect(precacheFor(files.map((f) => (f.path === "index.html" ? { ...f, path: "start.html" } : f))).cache).not.toBe(
      one.cache,
    );
  });

  it("does not change when only the worker or a map changes", () => {
    const changed = files.map((f) => (f.path.endsWith(".map") || f.path === "sw.js" ? { ...f, content: bytes("new") } : f));
    expect(precacheFor(changed).cache).toBe(precacheFor(files).cache);
  });
});

describe("inject", () => {
  const precache = { cache: "jazda-0123456789abcdef", files: ["index.html"] };

  it("writes the precache in place of the placeholder", () => {
    const out = inject(`var p=${PLACEHOLDER};self.x=p;`, precache);
    expect(out).toBe(`var p=${JSON.stringify(precache)};self.x=p;`);
  });

  it("refuses a worker without the placeholder, or with it twice", () => {
    expect(() => inject("var p=1;", precache)).toThrow("found it 0 times");
    expect(() => inject(`${PLACEHOLDER};${PLACEHOLDER}`, precache)).toThrow("found it 2 times");
  });
});

describe("assertClassicScript", () => {
  it("passes a classic script", () => {
    expect(() => {
      assertClassicScript('self.addEventListener("fetch",()=>{});var p={"files":[]};');
    }).not.toThrow();
  });

  it.each([
    'import { x } from "./x.js";',
    "export const x = 1;",
    "console.log(import.meta.url);",
    "self.x = (;",
  ])("refuses %s", (source) => {
    expect(() => {
      assertClassicScript(source);
    }).toThrow("must be a classic script");
  });
});

describe("assertSelfContained", () => {
  const none = { imports: [], dynamicImports: [], exports: [] };

  it("passes a chunk that loads and exports nothing", () => {
    expect(() => {
      assertSelfContained(none);
    }).not.toThrow();
  });

  // import() compiles in a classic script, so only the chunk's own lists catch it.
  it.each([
    { ...none, imports: ["assets/shared.js"] },
    { ...none, dynamicImports: ["assets/lazy.js"] },
    { ...none, exports: ["x"] },
  ])("refuses %o", (chunk) => {
    expect(() => {
      assertSelfContained(chunk);
    }).toThrow("must be one classic script");
  });
});

describe("listFiles", () => {
  let dir = "";
  afterEach(() => {
    if (dir !== "") rmSync(dir, { recursive: true, force: true });
  });

  it("lists every file below, with / separators, sorted", () => {
    dir = mkdtempSync(join(tmpdir(), "jazda-precache-"));
    mkdirSync(join(dir, "assets"));
    mkdirSync(join(dir, "icons"));
    writeFileSync(join(dir, "index.html"), "");
    writeFileSync(join(dir, "assets", "b.js"), "");
    writeFileSync(join(dir, "icons", "a.png"), "");
    expect(listFiles(dir)).toEqual(["assets/b.js", "icons/a.png", "index.html"]);
  });
});
