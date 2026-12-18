import { describe, expect, it } from "vitest";
import { fixtures } from "./fixtures";

// The fixtures are checked against the schema by tools/check-contract.mjs.
// That the backend's compaction writes each of them from its recorded OJP
// answer is checked in compact.test.ts.
describe("contract fixtures", () => {
  it("are found", () => {
    expect(fixtures.size).toBeGreaterThan(0);
  });

  it.each([...fixtures])("%s is a JSON object", (_name, timeline) => {
    expect(timeline).toBeTypeOf("object");
    expect(timeline).not.toBeNull();
    expect(Array.isArray(timeline)).toBe(false);
  });
});
