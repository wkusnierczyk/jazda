import { describe, expect, it } from "vitest";
import { alertChange, planRefresh } from "../src/interval";
import type { Leg, Ride, Timeline } from "../src/timeline";
import { fixtures } from "./fixtures";

// The refresh interval as a pure function (docs/architecture.md, *The refresh interval*), on the
// transfer fixture: the first ride leaves Lindenau at 06:42, 2 minutes late, and reaches Bergdorf
// at 07:50, 2 minutes late; the second leaves at 07:58 and reaches Oberwil at 08:21, on time.

const legs = (fixtures.get("transfer.json") as Timeline).legs;

function at(clock: string): number {
  return Date.parse(`2026-03-12T${clock}:00Z`);
}

/** The plan at `clock`, the last attempt at `last` (the same time by default). */
function plan(clock: string, last = clock, pending = false): [string, boolean] | null {
  const result = planRefresh(legs, at(last), pending, at(clock));
  if (!result) return null;
  return [new Date(result.at).toISOString().slice(11, 16), result.urgent];
}

describe("planRefresh", () => {
  it("waits until 60 minutes before the first departure", () => {
    expect(plan("04:00")).toEqual(["05:44", false]);
  });

  it("refreshes every 5 minutes until 15 minutes before it", () => {
    expect(plan("05:44")).toEqual(["05:49", false]);
    expect(plan("06:00", "05:58")).toEqual(["06:03", false]);
    // The 2-minute interval starts at 06:29, not at the end of the 5 minutes.
    expect(plan("06:27")).toEqual(["06:29", false]);
  });

  it("refreshes every minute while the next departure is 2 minutes late", () => {
    expect(plan("06:29")).toEqual(["06:30", true]);
    expect(plan("07:10")).toEqual(["07:11", true]);
  });

  it("refreshes every minute in a decision window", () => {
    // From 10 minutes before the arrival at the transfer to the departure from it.
    expect(plan("07:55")).toEqual(["07:56", true]);
    // And the 10 minutes before the alighting.
    expect(plan("08:15")).toEqual(["08:16", true]);
  });

  it("refreshes every 2 minutes at other times, and starts a window on time", () => {
    expect(plan("08:00")).toEqual(["08:02", false]);
    expect(plan("08:10")).toEqual(["08:11", false]);
  });

  it("refreshes within a minute after a change an alert would act on, at any time", () => {
    expect(plan("08:00", "08:00", true)).toEqual(["08:01", true]);
    expect(plan("05:00", "05:00", true)).toEqual(["05:01", true]);
  });

  it("never refreshes sooner than a minute after the last attempt", () => {
    expect(plan("08:00", "07:59")).toEqual(["08:01", false]);
    expect(planRefresh(legs, at("08:15") - 10_000, false, at("08:15"))?.at).toBe(
      at("08:15") + 50_000,
    );
  });

  it("says when a refresh is overdue", () => {
    expect(plan("08:15", "08:05")).toEqual(["08:06", true]);
  });

  it("stops at the last arrival", () => {
    expect(plan("08:21")).toBeNull();
    expect(plan("09:00")).toBeNull();
  });

  it("costs about 42 calls for a direct ride of 30 minutes on time", () => {
    const dep = at("12:00") / 1000;
    const direct: Leg[] = [
      {
        kind: "ride",
        line: "S 1",
        dir: "Sample",
        realtime: true,
        stops: [
          { n: "A", dep: [dep, dep] },
          { n: "B", arr: [dep + 1800, dep + 1800] },
        ],
      },
    ];
    let now = at("10:00");
    let last = 0;
    let calls = 0;
    for (;;) {
      const next = planRefresh(direct, last, false, now);
      if (!next) break;
      if (next.at > now) {
        // Wait for it, then ask again: the interval may have changed meanwhile.
        now = next.at;
        continue;
      }
      calls++;
      last = now;
    }
    // 9 at 5 minutes, 3 at 2, 10 in the window before the departure, 10 at 2 on the ride,
    // 10 in the window before the alighting.
    expect(calls).toBe(42);
  });
});

describe("alertChange", () => {
  it("sees a platform change, a cancellation and a missed transfer", () => {
    const platform = structuredClone(legs);
    ((platform[1] as Ride).stops[0] ?? { pl: "" }).pl = "9";
    expect(alertChange(legs, platform)).toBe(true);
    const cancelled = structuredClone(legs);
    (cancelled[3] as Ride).cancelled = true;
    expect(alertChange(legs, cancelled)).toBe(true);
    const stop = structuredClone(legs);
    const ried = (stop[3] as Ride).stops[1];
    if (ried) ried.cancelled = true;
    expect(alertChange(legs, stop)).toBe(true);
    const missed = structuredClone(legs);
    const transfer = missed[2];
    if (transfer?.kind === "transfer") transfer.marginMin = -2;
    expect(alertChange(legs, missed)).toBe(true);
  });

  it("does not see a delay that leaves the transfer", () => {
    const later = structuredClone(legs);
    const first = (later[1] as Ride).stops[0];
    if (first?.dep) first.dep = [first.dep[0], first.dep[1] + 60];
    expect(alertChange(legs, later)).toBe(false);
  });
});
