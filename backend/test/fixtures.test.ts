import { describe, expect, it } from "vitest";
import { fixtures } from "./fixtures";

// The fixtures are checked against the schema by tools/check-contract.mjs.
// What the backend checks against them (its output equal to each committed
// timeline) comes with #20.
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
