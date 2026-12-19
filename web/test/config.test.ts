import { describe, expect, it } from "vitest";
import { parseBackendUrl } from "../src/config";

describe("parseBackendUrl", () => {
  it("is the web app's own origin when unset or empty", () => {
    expect(parseBackendUrl(undefined)).toBe("");
    expect(parseBackendUrl("")).toBe("");
    expect(parseBackendUrl("  ")).toBe("");
  });

  it("takes http(s)://host[:port]", () => {
    expect(parseBackendUrl("https://backend.example")).toBe("https://backend.example");
    expect(parseBackendUrl("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    expect(parseBackendUrl("https://Backend.Example:443")).toBe("https://backend.example");
  });

  it.each([
    "backend.example",
    "ftp://backend.example",
    "https://backend.example/",
    "https://backend.example/api",
    "https://backend.example?x=1",
    "https://user@backend.example",
    "https://backend.example:99999",
  ])("refuses %s", (value) => {
    expect(() => parseBackendUrl(value)).toThrow("BACKEND_URL");
  });
});
