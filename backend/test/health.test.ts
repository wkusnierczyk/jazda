import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker, { type Health } from "../src/index";
import { version } from "../package.json";

const base = "https://jazda.test";

describe("GET /api/health", () => {
  it("answers ok with the package version, uncached", async () => {
    const response = await exports.default.fetch(`${base}/api/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body: Health = await response.json();
    expect(body).toEqual({ status: "ok", version });
  });

  it("carries only the status and the version", async () => {
    const response = await exports.default.fetch(`${base}/api/health`);
    expect(Object.keys(await response.json()).sort()).toEqual(["status", "version"]);
  });

  it("answers HEAD", async () => {
    const response = await exports.default.fetch(`${base}/api/health`, { method: "HEAD" });
    expect(response.status).toBe(200);
  });

  it("refuses other methods", async () => {
    const response = await exports.default.fetch(`${base}/api/health`, { method: "POST" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD");
  });
});

describe("other paths", () => {
  it("are not found", () => {
    const response = worker.fetch(new Request(`${base}/api/nothing`));
    expect(response.status).toBe(404);
  });
});
