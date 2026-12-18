import { describe, expect, it } from "vitest";
import { CODE_ALPHABET, CODE_LENGTH } from "../src/config";
import {
  generateCode,
  isClaimSecret,
  newToken,
  normalizeCode,
  randomId,
  sha256,
  tokenUserId,
} from "../src/secrets";

describe("the code alphabet", () => {
  it("has 30 distinct characters and none that reads as another", () => {
    expect(CODE_ALPHABET).toHaveLength(30);
    expect(new Set(CODE_ALPHABET).size).toBe(30);
    for (const ambiguous of "01ILOU") expect(CODE_ALPHABET).not.toContain(ambiguous);
  });
});

describe("generateCode", () => {
  it("draws six characters from the alphabet", () => {
    for (let i = 0; i < 200; i++) {
      const code = generateCode();
      expect(code).toHaveLength(CODE_LENGTH);
      for (const character of code) expect(CODE_ALPHABET).toContain(character);
    }
  });

  it("drops bytes past the last whole multiple of the alphabet, so no character is favoured", () => {
    // 240 to 255 would wrap onto the first 16 characters; each such byte is skipped.
    const bytes = [255, 240, 0, 241, 29, 30, 59, 239, 1, 2];
    let offset = 0;
    const code = generateCode((buffer) => {
      for (let i = 0; i < buffer.length; i++) buffer[i] = bytes[offset++ % bytes.length] ?? 0;
      return buffer;
    });
    // 0 -> "2", 29 -> "Z", 30 -> "2", 59 -> "Z", 239 -> 239 % 30 = 29 -> "Z", 1 -> "3"
    expect(code).toBe("2Z2ZZ3");
  });

  it("asks for more bytes when one draw is not enough", () => {
    let draws = 0;
    const code = generateCode((buffer) => {
      draws++;
      buffer.fill(draws === 1 ? 250 : 7);
      return buffer;
    });
    expect(draws).toBe(2);
    expect(code).toBe("999999");
  });

  it("spreads over the whole alphabet", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 2000; i++) {
      for (const character of generateCode())
        counts.set(character, (counts.get(character) ?? 0) + 1);
    }
    expect(counts.size).toBe(30);
    // 12,000 characters, 400 expected each; a fair draw stays well inside this band.
    for (const count of counts.values()) {
      expect(count).toBeGreaterThan(250);
      expect(count).toBeLessThan(550);
    }
  });
});

describe("normalizeCode", () => {
  it("accepts lower case, spaces and hyphens", () => {
    expect(normalizeCode("k7m-3qx")).toBe("K7M3QX");
    expect(normalizeCode(" K7M 3QX ")).toBe("K7M3QX");
  });

  it("refuses what cannot be a code", () => {
    expect(normalizeCode("K7M3Q")).toBeNull();
    expect(normalizeCode("K7M3QXX")).toBeNull();
    expect(normalizeCode("K7M3QO")).toBeNull();
    expect(normalizeCode("K7M3Q1")).toBeNull();
    expect(normalizeCode("")).toBeNull();
  });
});

describe("tokens", () => {
  it("name their user and carry 32 random bytes", () => {
    const userId = randomId(16);
    const token = newToken(userId);
    expect(token).toMatch(/^jz1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    expect(tokenUserId(token)).toBe(userId);
  });

  it("differ each time", () => {
    const userId = randomId(16);
    expect(newToken(userId)).not.toBe(newToken(userId));
  });

  it("are refused when malformed", () => {
    const userId = randomId(16);
    expect(tokenUserId(`jz2.${userId}.${randomId(32)}`)).toBeNull();
    expect(tokenUserId(`jz1.${userId}`)).toBeNull();
    expect(tokenUserId(`jz1.${userId}.${randomId(32)}x`)).toBeNull();
  });

  it("are stored as a SHA-256", async () => {
    expect(await sha256("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("claim secrets", () => {
  it("are 43 base64url characters", () => {
    expect(isClaimSecret(randomId(32))).toBe(true);
    expect(isClaimSecret(randomId(31))).toBe(false);
  });
});
