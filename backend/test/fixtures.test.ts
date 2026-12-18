import { describe, expect, it } from "vitest";
import { fixtures } from "./fixtures";

// Skipped until #10 commits `contract/fixtures/`. What the backend checks
// against them (its output equal to each committed timeline) comes with #20.
describe.skipIf(fixtures.size === 0)("contract fixtures", () => {
  it.each([...fixtures])("%s is a JSON object", (_name, timeline) => {
    expect(timeline).toBeTypeOf("object");
    expect(timeline).not.toBeNull();
    expect(Array.isArray(timeline)).toBe(false);
  });
});
