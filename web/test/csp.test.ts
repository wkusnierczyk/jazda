import { describe, expect, it } from "vitest";
import { contentSecurityPolicy } from "../build/csp";

describe("the production build's Content-Security-Policy", () => {
  it("allows the page's own files and its own origin's API, and nothing inline", () => {
    const policy = contentSecurityPolicy("");
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("style-src 'self'");
    expect(policy).toContain("connect-src 'self';");
    expect(policy).toContain("worker-src 'self'");
    expect(policy).toContain("manifest-src 'self'");
    expect(policy).not.toContain("unsafe");
  });

  it("allows a backend on another origin when the build names one", () => {
    expect(contentSecurityPolicy("https://backend.example")).toContain("connect-src 'self' https://backend.example;");
  });
});
