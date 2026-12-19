import { describe, expect, it } from "vitest";
import { ago, clock, day, delayMinutes, delayText, duration, fromSwissInput, toSwissInput } from "../src/format";

// Sample instants: 2026-03-12T06:42:00Z is 07:42 in Swiss winter time.
const MORNING = 1773297720;

describe("times in Swiss time", () => {
  it("shows a clock time in Swiss time, whatever the test machine's zone", () => {
    expect(clock(MORNING)).toBe("07:42");
    // Summer time: 2026-07-01T06:42:00Z is 08:42.
    expect(clock(Date.parse("2026-07-01T06:42:00Z") / 1000)).toBe("08:42");
  });

  it("names the day: today, tomorrow, or the date", () => {
    const now = MORNING * 1000;
    expect(day(MORNING + 3600, now)).toBe("Today");
    expect(day(MORNING + 86_400, now)).toBe("Tomorrow");
    expect(day(MORNING + 3 * 86_400, now)).toBe("Sun 15 Mar");
  });

  it("counts tomorrow by the calendar across a change of the clocks", () => {
    // 23:30 Swiss time the night before the clocks go forward, and the night before they go back.
    const spring = Date.parse("2026-03-28T22:30:00Z");
    expect(day(Date.parse("2026-03-29T10:00:00Z") / 1000, spring)).toBe("Tomorrow");
    expect(day(Date.parse("2026-03-30T06:00:00Z") / 1000, spring)).toBe("Mon 30 Mar");
    const autumn = Date.parse("2026-10-24T21:30:00Z");
    expect(day(Date.parse("2026-10-25T22:30:00Z") / 1000, autumn)).toBe("Tomorrow");
    expect(day(Date.parse("2026-10-25T23:30:00Z") / 1000, autumn)).toBe("Mon 26 Oct");
  });

  it("counts the day at Swiss midnight, not UTC's", () => {
    // 23:30Z on the 12th is 00:30 on the 13th in Switzerland.
    const lateUtc = Date.parse("2026-03-12T23:30:00Z") / 1000;
    expect(day(lateUtc, MORNING * 1000)).toBe("Tomorrow");
  });

  it("writes durations in hours and minutes", () => {
    expect(duration(45)).toBe("45 min");
    expect(duration(60)).toBe("1 h");
    expect(duration(99)).toBe("1 h 39 min");
  });

  it("measures and writes a delay", () => {
    expect(delayMinutes(MORNING, MORNING + 120)).toBe(2);
    expect(delayMinutes(MORNING, MORNING - 60)).toBe(-1);
    expect(delayText(3)).toBe("+3 min");
    expect(delayText(-2)).toBe("−2 min");
    expect(delayText(0)).toBe("");
  });

  it("writes an age", () => {
    expect(ago(30)).toBe("just now");
    expect(ago(5 * 60 + 10)).toBe("5 min ago");
    expect(ago(3 * 3600)).toBe("3 h ago");
    expect(ago(5 * 86_400)).toBe("5 days ago");
  });
});

describe("a time entered in Swiss time", () => {
  it("shows an instant as the input's value, to the minute", () => {
    expect(toSwissInput(MORNING * 1000 + 30_000)).toBe("2026-03-12T07:42");
  });

  it("reads the input's value back as the instant, in winter and in summer", () => {
    expect(fromSwissInput("2026-03-12T07:42")).toBe("2026-03-12T06:42:00.000Z");
    expect(fromSwissInput("2026-07-01T08:42")).toBe("2026-07-01T06:42:00.000Z");
  });

  it("reads a time the clocks skip in spring as the hour after", () => {
    // 2026-03-29: 02:00 becomes 03:00; 02:30 does not exist and reads as 03:30 CEST.
    expect(fromSwissInput("2026-03-29T02:30")).toBe("2026-03-29T01:30:00.000Z");
  });

  it("reads a time the clocks repeat in autumn as its first occurrence", () => {
    // 2026-10-25: 03:00 becomes 02:00; 02:30 happens twice, first at 00:30Z.
    expect(fromSwissInput("2026-10-25T02:30")).toBe("2026-10-25T00:30:00.000Z");
  });

  it("refuses what is not a date and a time", () => {
    expect(fromSwissInput("")).toBeUndefined();
    expect(fromSwissInput("2026-02-30T10:00")).toBeUndefined();
    expect(fromSwissInput("tomorrow")).toBeUndefined();
  });
});
