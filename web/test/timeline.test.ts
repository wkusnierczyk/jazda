import { describe, expect, it } from "vitest";
import type { Leg, RideLeg, Timeline } from "../src/model";
import { age, nextReadMs, phase, retryMs, summarize, transferState } from "../src/timeline";
import { fixture } from "./fake-backend";

// The contract's fixtures (contract/fixtures/), as the backend writes them. transfer.json: walk 9
// min to Lindenau; IC 41 Lindenau 07:42 (+2) to Bergdorf 08:48 (+2); change, 6 min to spare, held
// on 94 %; RE 17 Bergdorf 08:58 to Oberwil 09:21 (Swiss time, 2026-03-12).
const transfer = fixture("transfer");
const direct = fixture("direct");
const noLive = fixture("no-live-data");

const DEPARTS = 1773297840; // the IC 41's expected departure
const ARRIVES = 1773303660; // the RE 17's expected arrival

function withLegs(timeline: Timeline, change: (legs: Leg[]) => Leg[]): Leg[] {
  return change(timeline.legs.map((leg) => ({ ...leg })));
}

describe("summarize", () => {
  it("sums up a connection with a change", () => {
    const summary = summarize(transfer.legs);
    expect(summary.departs).toEqual([1773297720, 1773297840]);
    expect(summary.arrives).toEqual([1773303660, 1773303660]);
    expect(summary.minutes).toBe(99);
    expect(summary.changes).toBe(1);
    expect(summary.via).toEqual(["IC 41 to Bergdorf", "RE 17 to Oberwil"]);
    expect(summary.walkBefore).toBe(9);
    expect(summary.transfers).toEqual([{ at: "Bergdorf", marginMin: 6, state: "ok" }]);
    expect(summary.noLiveData).toEqual([]);
    expect(summary.broken).toBe(false);
  });

  it("names the lines without live data, and has no walk before when the trip starts with a ride", () => {
    const summary = summarize(noLive.legs);
    expect(summary.noLiveData).toEqual(["Bus 512"]);
    expect(summary.walkBefore).toBeUndefined();
    expect(summary.changes).toBe(1);
  });

  it("marks a connection with a missed change or a cancelled ride as broken", () => {
    const missed = withLegs(transfer, (legs) =>
      legs.map((leg) => (leg.kind === "transfer" ? { ...leg, marginMin: -3 } : leg)),
    );
    expect(summarize(missed).broken).toBe(true);
    const cancelled = withLegs(direct, (legs) =>
      legs.map((leg) => (leg.kind === "ride" ? { ...leg, cancelled: true as const } : leg)),
    );
    expect(summarize(cancelled).broken).toBe(true);
  });
});

describe("transferState", () => {
  it("is ok from 2 minutes to spare, tight at 0 or 1, missed below", () => {
    const at = (marginMin: number) => transferState({ kind: "transfer", at: "Bergdorf", marginMin });
    expect(at(6)).toBe("ok");
    expect(at(2)).toBe("ok");
    expect(at(1)).toBe("tight");
    expect(at(0)).toBe("tight");
    expect(at(-1)).toBe("missed");
  });
});

describe("phase", () => {
  it("follows the trip through before, riding, the transfer and arrival", () => {
    expect(phase(transfer.legs, DEPARTS - 60)).toBe("before");
    expect(phase(transfer.legs, DEPARTS + 60)).toBe("riding");
    expect(phase(transfer.legs, 1773301800 + 60)).toBe("transfer");
    expect(phase(transfer.legs, 1773302280 + 60)).toBe("riding");
    expect(phase(transfer.legs, ARRIVES)).toBe("arrived");
  });

  it("is disrupted by a missed change, a cancelled ride or an unserved boarding stop, but not after arrival", () => {
    const missed = withLegs(transfer, (legs) =>
      legs.map((leg) => (leg.kind === "transfer" ? { ...leg, marginMin: -1 } : leg)),
    );
    expect(phase(missed, DEPARTS - 600)).toBe("disrupted");
    expect(phase(missed, ARRIVES + 60)).toBe("arrived");
    const unserved = withLegs(direct, (legs) =>
      legs.map((leg) => {
        if (leg.kind !== "ride") return leg;
        const [first, ...rest] = leg.stops;
        return { ...leg, stops: [{ ...first, cancelled: true as const }, ...rest] } as RideLeg;
      }),
    );
    expect(phase(unserved, 1773295000)).toBe("disrupted");
  });
});

describe("age", () => {
  const since = 0;

  it("is plain before the monitored span, however old", () => {
    const now = DEPARTS - 2 * 3600;
    expect(age({ ...transfer, fetchedAt: now - 5 * 3600 }, now, since)).toEqual({ seconds: 5 * 3600, tone: "plain" });
  });

  it("turns old past 12 minutes early in the span, and past 5 from 15 minutes before departure", () => {
    const early = DEPARTS - 30 * 60;
    expect(age({ ...transfer, fetchedAt: early - 11 * 60 }, early, since).tone).toBe("live");
    expect(age({ ...transfer, fetchedAt: early - 13 * 60 }, early, since).tone).toBe("old");
    const late = DEPARTS - 5 * 60;
    expect(age({ ...transfer, fetchedAt: late - 4 * 60 }, late, since).tone).toBe("live");
    expect(age({ ...transfer, fetchedAt: late - 6 * 60 }, late, since).tone).toBe("old");
  });

  it("counts from the start of the late window and from when the page began reading, not only fetchedAt", () => {
    const now = DEPARTS - 13 * 60; // 2 minutes into the late window
    expect(age({ ...transfer, fetchedAt: now - 11 * 60 }, now, since).tone).toBe("live");
    expect(age({ ...transfer, fetchedAt: now - 30 * 60 }, now, now - 60).tone).toBe("live");
  });

  it("is plain once arrived", () => {
    expect(age(transfer, ARRIVES + 60, since).tone).toBe("plain");
  });
});

describe("read timing", () => {
  const now = 1_800_000_000_000;

  it("reads at refreshAt plus 15 s, within 30 s and 5 minutes", () => {
    expect(nextReadMs(now / 1000 + 60, now)).toBe(75_000);
    expect(nextReadMs(now / 1000, now)).toBe(30_000);
    expect(nextReadMs(now / 1000 + 3600, now)).toBe(300_000);
  });

  it("reads 5 minutes later without a usable refreshAt", () => {
    expect(nextReadMs(undefined, now)).toBe(300_000);
    expect(nextReadMs(0, now)).toBe(300_000);
  });

  it("backs off after failures: 30 s doubled up to 5 minutes, a 429 from 60 s", () => {
    expect([1, 2, 3, 4, 5, 6].map((n) => retryMs(n, 502))).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
    expect(retryMs(1, 429)).toBe(60_000);
  });
});
