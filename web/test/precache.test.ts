import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inject, listFiles, PLACEHOLDER, precached, precacheFor } from "../build/precache";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("precacheFor", () => {
  const files = [
    { path: "index.html", content: bytes("<html>") },
    { path: "sw.js", content: bytes("worker") },
    { path: "assets/index-abc.js", content: bytes("app") },
    { path: "assets/index-abc.js.map", content: bytes("map") },
  ];

  it("lists every built file but the worker and source maps, sorted", () => {
    expect(precacheFor(files).files).toEqual(["assets/index-abc.js", "index.html"]);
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
