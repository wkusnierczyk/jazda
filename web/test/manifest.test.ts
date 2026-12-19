import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// What makes the web app installable (on Android, and on an iPhone's home screen, where web push
// needs it from 0.2.0), and what keeps its address out of the build: every URL is relative to the
// origin that serves it (src/config.ts).

// The test environment is a browser's, whose import.meta.url is not a file: the directory instead.
const web = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(web, path), "utf8");

interface Icon {
  src: string;
  sizes: string;
  type: string;
  purpose: string;
}

interface Manifest {
  id: string;
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  theme_color: string;
  background_color: string;
  icons: Icon[];
}

const manifest = JSON.parse(read("public/manifest.webmanifest")) as Manifest;

/** A PNG's width and height, from its IHDR chunk. */
function pngSize(path: string): [number, number] {
  const png = readFileSync(join(web, path));
  expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

describe("the web app manifest", () => {
  it("names the app and opens it standalone at the root of its origin", () => {
    expect(manifest.name).toBe("Jazda");
    expect(manifest.short_name).toBe("Jazda");
    expect(manifest.display).toBe("standalone");
    expect(manifest.id).toBe("/");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
  });

  it("writes no host anywhere", () => {
    expect(read("public/manifest.webmanifest")).not.toMatch(/https?:/);
  });

  it("has PNG icons of 192 and 512 px, and a maskable one, of the sizes they say", () => {
    const pngs = manifest.icons.filter((icon) => icon.type === "image/png");
    const sizes = pngs.map((icon) => `${icon.sizes} ${icon.purpose}`);
    expect(sizes).toEqual(expect.arrayContaining(["192x192 any", "512x512 any", "512x512 maskable"]));
    for (const icon of pngs) {
      const [w, h] = pngSize(`public${icon.src}`);
      expect(`${String(w)}x${String(h)}`).toBe(icon.sizes);
    }
  });

  it("points only at files that exist", () => {
    for (const icon of manifest.icons) expect(existsSync(join(web, "public", icon.src))).toBe(true);
  });
});

describe("index.html", () => {
  const html = read("index.html");

  it("links the manifest and the icons, and fits a phone", () => {
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"');
    expect(html).toContain(`name="theme-color" content="${manifest.theme_color}"`);
    expect(pngSize("public/icons/apple-touch-icon.png")).toEqual([180, 180]);
    expect(html).toContain('href="/icons/apple-touch-icon.png"');
  });
});
