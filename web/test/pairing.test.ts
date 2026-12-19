import { describe, expect, it } from "vitest";
import { ApiError } from "../src/api";
import { explain, wait } from "../src/errors";
import { checkLabel, guessLabel, normalizeCode } from "../src/pairing";

describe("normalizeCode", () => {
  it("takes the code in either case, with spaces or hyphens", () => {
    expect(normalizeCode("K7M3QX")).toBe("K7M3QX");
    expect(normalizeCode("k7m-3qx")).toBe("K7M3QX");
    expect(normalizeCode(" k7m 3qx ")).toBe("K7M3QX");
  });

  it("refuses what cannot be a code, before it costs an attempt", () => {
    expect(normalizeCode("K7M3Q")).toBeUndefined();
    expect(normalizeCode("K7M3QXX")).toBeUndefined();
    // 0, 1, I, L, O and U are not in the alphabet.
    for (const bad of ["K7M3Q0", "K7M3Q1", "K7M3QI", "K7M3QL", "K7M3QO", "K7M3QU"]) {
      expect(normalizeCode(bad)).toBeUndefined();
    }
  });
});

describe("the browser's name", () => {
  it("is guessed from the user agent", () => {
    expect(guessLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("iPhone");
    expect(guessLabel("Mozilla/5.0 (Linux; Android 15; Pixel) Mobile Safari/537.36")).toBe("Android phone");
    expect(guessLabel("Mozilla/5.0 (Linux; Android 15; Tab) Safari/537.36")).toBe("Android tablet");
    expect(guessLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)")).toBe("Mac");
    expect(guessLabel("Mozilla/5.0 (X11; Linux x86_64)")).toBe("Linux computer");
    expect(guessLabel("Something else")).toBe("Web app");
  });

  it("is trimmed, left out when empty, and refused when too long or holding a control character", () => {
    expect(checkLabel("  Sample phone ")).toBe("Sample phone");
    expect(checkLabel("   ")).toBeUndefined();
    expect(() => checkLabel("x".repeat(41))).toThrow("at most 40");
    expect(() => checkLabel("Sample\nphone")).toThrow("characters that show");
    // What the backend refuses besides: a zero-width joiner, a line separator, a private-use character.
    expect(() => checkLabel("Sample\u200dphone")).toThrow("characters that show");
    expect(() => checkLabel("Sample\u2028phone")).toThrow("characters that show");
    expect(() => checkLabel("Sample\ue000")).toThrow("characters that show");
    expect(checkLabel("Caf\u00e9 phone")).toBe("Caf\u00e9 phone");
  });
});

describe("explain", () => {
  it("says what a status means for the call that got it", () => {
    expect(explain(new ApiError(404, ""), "redeem")).toContain("not valid");
    expect(explain(new ApiError(400, ""), "redeem")).toContain("this browser's name");
    expect(explain(new ApiError(404, ""), "follow")).toContain("no longer offered");
    expect(explain(new ApiError(409, ""), "follow")).toContain("10 trips");
    expect(explain(new ApiError(404, ""), "trips")).toContain("does not know one of the stops");
    expect(explain(new ApiError(400, ""), "trips")).toContain("timetable does not cover");
  });

  it("says when to try again after a 429 or a 503", () => {
    expect(explain(new ApiError(429, "", 120), "stops")).toBe("Too many requests. Try again in 2 min.");
    expect(explain(new ApiError(503, "", 30), "trips")).toBe("The service is busy. Try again in 30 s.");
    expect(explain(new ApiError(503, "", 5), "redeem")).toContain("same code again in 5 s");
  });

  it("covers no answer, a server failure, and an error that is not the backend's", () => {
    expect(explain(new ApiError(0, "Failed to fetch"), "read")).toContain("No answer");
    expect(explain(new ApiError(502, ""), "trips")).toContain("timetable service");
    expect(explain(new ApiError(500, ""), "devices")).toContain("server failed");
    expect(explain(new TypeError("x"), "read")).toContain("Reload");
  });

  it("writes a wait in seconds, or in minutes past 90 s", () => {
    expect(wait(undefined)).toBe("a moment");
    expect(wait(90)).toBe("90 s");
    expect(wait(91)).toBe("2 min");
  });
});
