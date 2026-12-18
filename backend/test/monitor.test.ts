import { env } from "cloudflare:workers";
import { reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Budget, budget } from "../src/budget";
import {
  IDLE_INTERVAL_MS,
  OJP_BUDGET,
  REFRESH,
  REFRESH_BACKOFF,
  TRIP_GRACE_MS,
} from "../src/config";
import type { Ride, Timeline } from "../src/timeline";
import { Trip, trips } from "../src/trip";
import { type TripSummary, User } from "../src/user";
import { call, pairNewUser } from "./helpers";
import {
  answerOjp,
  recording,
  sent,
  serviceRequest,
  shifted,
  textAt,
  transferQuery,
  xmlResponse,
} from "./ojp";

// The trip monitor: the active trip's alarm refreshes it from OJP on the adaptive interval, and
// every trip's alarm deletes it after its arrival (docs/architecture.md, *The refresh interval*;
// docs/api.md, *Trips*). Each test runs the alarm itself at a time it sets.

const MINUTE = 60_000;

/** A time of the transfer trip's day, in 2037, ms: `at("06:32")`. */
function at(clock: string): number {
  return shifted(`2026-03-12T${clock}:00Z`);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at("06:31"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await reset();
});

interface Stored {
  companion: string;
  watch: string;
  trip: TripSummary;
  timeline: Timeline;
}

/** A user with the transfer trip stored at 06:31 (when the search answered), active. */
async function storedTrip(active = true): Promise<Stored> {
  const { companion, watch } = await pairNewUser();
  answerOjp(() => xmlResponse(recording("transfer")));
  const search = await call("/api/trips/search", { token: companion.token, body: transferQuery });
  const { connections } = await search.json<{ connections: { ref: string }[] }>();
  const created = await call("/api/trips", {
    token: companion.token,
    body: { ref: connections[0]?.ref, active },
  });
  expect(created.status).toBe(201);
  const body = await created.json<{ trip: TripSummary; timeline: Timeline }>();
  return { companion: companion.token, watch: watch.token, ...body };
}

/** The calls the budget has counted today. */
async function budgetDay(): Promise<number> {
  return runInDurableObject(budget(env), (_instance, state) =>
    state.storage.sql.exec<{ day: number }>("SELECT day FROM total").one().day,
  );
}

async function alarmOf(tripId: string): Promise<number | null> {
  return runInDurableObject(trips(env, tripId), (_instance, state) => state.storage.getAlarm());
}

/** Runs the trip's alarm at `clock`, with OJP answering `answer`. */
async function runAlarm(tripId: string, clock: string, answer: () => Response): Promise<void> {
  vi.setSystemTime(at(clock));
  answerOjp(answer);
  expect(await runDurableObjectAlarm(trips(env, tripId))).toBe(true);
}

interface Read {
  timeline: Timeline;
  refreshAt: number;
}

/** The watch's read of the active trip. */
async function read(token: string): Promise<Read> {
  const response = await call("/api/trips/active", { token });
  expect(response.status).toBe(200);
  return response.json();
}

async function active(token: string): Promise<Timeline> {
  return (await read(token)).timeline;
}

/** The refine answer with the first ride's live times `minutes` later than recorded. */
function refineLater(minutes: number): string {
  return recording("refine/transfer").replace(
    /<EstimatedTime>2037-03-12T0([67]):(\d\d):00Z<\/EstimatedTime>/g,
    (whole, hour: string, minute: string) => {
      const time = new Date(Date.UTC(2037, 2, 12, Number(hour), Number(minute) + minutes));
      // Only the first ride, which ends at 07:50: the second's times stay.
      if (Number(hour) === 7 && Number(minute) > 50) return whole;
      return `<EstimatedTime>${time.toISOString().replace(".000", "")}</EstimatedTime>`;
    },
  );
}

describe("the monitor's refresh", () => {
  it("sets the first refresh by the interval: delayed, so a minute after the search", async () => {
    const { trip } = await storedTrip();
    // 06:31 is within 15 minutes of the first departure, which is 2 minutes late.
    expect(await alarmOf(trip.id)).toBe(at("06:32"));
  });

  it("refreshes with one TripRefineRequest that sends the trip back", async () => {
    const { trip, watch, timeline } = await storedTrip();
    await runAlarm(trip.id, "06:32", () => xmlResponse(recording("refine/transfer")));
    expect(sent).toHaveLength(1);
    const refine = serviceRequest(sent[0], "OJPTripRefineRequest");
    expect(textAt(refine, "TripResult", "Id")).toBe("ID-SAMPLE-TRANSFER-1");
    expect(textAt(refine, "RefineParams", "UseRealtimeData")).toBe("full");
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer test-key-not-a-real-one");
    // The same live times: the same legs and `rev`, positions kept from the search; a new
    // `fetchedAt`, OJP's answer time.
    const refreshed = await active(watch);
    expect(refreshed).toEqual({ ...timeline, fetchedAt: at("06:33") / 1000 });
    expect(await alarmOf(trip.id)).toBe(at("06:33"));
  });

  it("raises rev when the times change", async () => {
    const { trip, watch, timeline } = await storedTrip();
    await runAlarm(trip.id, "06:32", () => xmlResponse(refineLater(3)));
    const refreshed = await active(watch);
    expect(refreshed.rev).toBe(timeline.rev + 1);
    const ride = refreshed.legs[1] as Ride;
    expect(ride.stops[0]?.dep).toEqual([at("06:42") / 1000, at("06:47") / 1000]);
    const transfer = refreshed.legs[2];
    expect(transfer).toMatchObject({ kind: "transfer", marginMin: 3 });
  });

  it("refreshes again within a minute after a change an alert would act on", async () => {
    const { trip, watch } = await storedTrip();
    // 08:00: on the second ride, on time, outside any window: a routine refresh in 2 minutes.
    await runAlarm(trip.id, "08:00", () => xmlResponse(recording("refine/transfer")));
    expect(await alarmOf(trip.id)).toBe(at("08:02"));
    const platform = recording("refine/transfer").replace(
      "<EstimatedQuay>\n                    <Text xml:lang=\"de\">2</Text>",
      "<EstimatedQuay>\n                    <Text xml:lang=\"de\">3</Text>",
    );
    expect(platform).not.toBe(recording("refine/transfer"));
    await runAlarm(trip.id, "08:02", () => xmlResponse(platform));
    expect(await alarmOf(trip.id)).toBe(at("08:03"));
    const ride = (await active(watch)).legs[3] as Ride;
    expect(ride.stops[ride.stops.length - 1]?.pl).toBe("3");
    // The next refresh confirms it, with nothing new: back to routine.
    await runAlarm(trip.id, "08:03", () => xmlResponse(platform));
    expect(await alarmOf(trip.id)).toBe(at("08:05"));
  });

  it("tells the watch when the next refresh is due, as the alarm is set", async () => {
    vi.setSystemTime(at("03:00"));
    const { trip, watch } = await storedTrip();
    // Before the monitored span: the idle interval from now, while that comes before the span.
    expect(IDLE_INTERVAL_MS).toBe(5 * MINUTE);
    expect((await read(watch)).refreshAt).toBe(at("03:05") / 1000);
    // Then the span's start, an hour before the first departure.
    vi.setSystemTime(at("05:42"));
    expect((await read(watch)).refreshAt).toBe(at("05:44") / 1000);
    // Inside the span: the alarm, the span's start.
    vi.setSystemTime(at("05:44"));
    expect((await read(watch)).refreshAt).toBe(at("05:44") / 1000);
    // In the span, the alarm: stretched by a backoff, even past the idle interval.
    await runAlarm(trip.id, "06:32", () => new Response("down", { status: 503 }));
    expect((await read(watch)).refreshAt).toBe((at("06:32") + REFRESH_BACKOFF.base) / 1000);
    await runAlarm(trip.id, "06:33", () => new Response("down", { status: 503 }));
    await runAlarm(trip.id, "06:35", () => new Response("down", { status: 503 }));
    await runAlarm(trip.id, "06:39", () => new Response("down", { status: 503 }));
    expect((await read(watch)).refreshAt).toBe(at("06:47") / 1000);
    // Once the trip has arrived, no refresh is to come: the idle interval from now.
    await runAlarm(trip.id, "08:21", () => xmlResponse(recording("refine/transfer")));
    expect((await read(watch)).refreshAt).toBe(at("08:26") / 1000);
  });

  it("carries a cancelled trip into its rides, and acts on it within a minute", async () => {
    const { trip, watch, timeline } = await storedTrip();
    await runAlarm(trip.id, "08:00", () => xmlResponse(recording("refine/transfer")));
    const cancelled = recording("refine/transfer").replace(
      "</Trip>",
      "  <Cancelled>true</Cancelled>\n          </Trip>",
    );
    await runAlarm(trip.id, "08:02", () => xmlResponse(cancelled));
    const refreshed = await active(watch);
    expect(refreshed.rev).toBe(timeline.rev + 1);
    expect(refreshed.legs.filter((leg) => leg.kind === "ride").map((ride) => ride.cancelled)).toEqual(
      [true, true],
    );
    expect(await alarmOf(trip.id)).toBe(at("08:03"));
  });

  it("acts within a minute on a trip OJP marks infeasible, which the timeline cannot carry", async () => {
    const { trip, watch, timeline } = await storedTrip();
    await runAlarm(trip.id, "08:00", () => xmlResponse(recording("refine/transfer")));
    const infeasible = recording("refine/transfer").replace(
      "</Trip>",
      "  <Infeasible>true</Infeasible>\n          </Trip>",
    );
    await runAlarm(trip.id, "08:02", () => xmlResponse(infeasible));
    expect((await active(watch)).rev).toBe(timeline.rev);
    expect(await alarmOf(trip.id)).toBe(at("08:03"));
    // Still infeasible: nothing new, back to routine.
    await runAlarm(trip.id, "08:03", () => xmlResponse(infeasible));
    expect(await alarmOf(trip.id)).toBe(at("08:05"));
  });

  it("counts the minute between calls from the call, after a slow budget", async () => {
    const { trip } = await storedTrip();
    const spy = vi.spyOn(Budget.prototype, "take");
    spy.mockImplementation(function (this: Budget, kind) {
      // The budget answers 10 seconds late.
      vi.setSystemTime(Date.now() + 10_000);
      spy.mockRestore();
      return this.take(kind);
    });
    await runAlarm(trip.id, "06:32", () => xmlResponse(recording("refine/transfer")));
    expect(sent).toHaveLength(1);
    expect(await alarmOf(trip.id)).toBe(at("06:33") + 10_000);
  });

  it("tells the watch a refresh is under way while the alarm awaits OJP", async () => {
    const { trip, watch } = await storedTrip();
    let during: Read | undefined;
    vi.setSystemTime(at("06:32"));
    answerOjp(async () => {
      during = await read(watch);
      return xmlResponse(recording("refine/transfer"));
    });
    expect(await runDurableObjectAlarm(trips(env, trip.id))).toBe(true);
    expect(sent).toHaveLength(1);
    expect(during?.refreshAt).toBe(at("06:32") / 1000);
  });

  it("paces the watch by the idle interval once the trip has arrived, before its alarm has run", async () => {
    const { watch } = await storedTrip();
    vi.setSystemTime(at("08:22") + 500);
    const after = await read(watch);
    expect(after.timeline.tripId).toBeDefined();
    // Rounded up to the second.
    expect(after.refreshAt).toBe(at("08:27") / 1000 + 1);
  });

  it("calls nothing when a slow budget answers past the arrival", async () => {
    const { trip } = await storedTrip();
    await runAlarm(trip.id, "08:15", () => xmlResponse(recording("refine/transfer")));
    const spy = vi.spyOn(Budget.prototype, "take");
    spy.mockImplementation(function (this: Budget, kind) {
      vi.setSystemTime(at("08:22"));
      spy.mockRestore();
      return this.take(kind);
    });
    await runAlarm(trip.id, "08:20", () => xmlResponse(recording("refine/transfer")));
    expect(sent).toHaveLength(0);
  });

  it("keeps trying to drop the listing when the user cannot be reached", async () => {
    const { trip, companion } = await storedTrip(false);
    const end = at("08:21") + TRIP_GRACE_MS;
    const spy = vi.spyOn(User.prototype, "forgetTrip");
    spy.mockRejectedValue(new Error("sample: user unreachable"));
    vi.setSystemTime(end);
    expect(await runDurableObjectAlarm(trips(env, trip.id))).toBe(true);
    // Kept, though no longer served, and tried again in a minute.
    expect(await alarmOf(trip.id)).toBe(end + REFRESH_BACKOFF.base);
    spy.mockRestore();
    vi.setSystemTime(end + REFRESH_BACKOFF.base);
    expect(await runDurableObjectAlarm(trips(env, trip.id))).toBe(true);
    expect(await alarmOf(trip.id)).toBeNull();
    expect(await (await call("/api/trips", { token: companion })).json()).toEqual({ trips: [] });
  });

  it("keeps rev when a refine leaves out a cancelled stop's position", async () => {
    const { trip, watch, timeline } = await storedTrip();
    const skipped = recording("refine/transfer").replace(
      "<Order>8</Order>",
      "<Order>8</Order>\n                  <NotServicedStop>true</NotServicedStop>",
    );
    await runAlarm(trip.id, "08:00", () => xmlResponse(skipped));
    expect((await active(watch)).rev).toBe(timeline.rev + 1);
    await runAlarm(trip.id, "08:02", () => xmlResponse(skipped));
    const again = await active(watch);
    expect(again.rev).toBe(timeline.rev + 1);
    const ried = (again.legs[3] as Ride).stops[1];
    expect(Object.keys(ried ?? {})).toEqual(["n", "arr", "dep", "lat", "lon", "cancelled"]);
  });

  it("stops a monitor the user no longer lists as active, before spending anything", async () => {
    const { trip, companion } = await storedTrip();
    // The listing changed, and the trip was never told.
    const userId = companion.split(".")[1] ?? "";
    await env.USERS.get(env.USERS.idFromName(userId)).setActive(null);
    const spent = await budgetDay();
    await runAlarm(trip.id, "06:32", () => xmlResponse(recording("refine/transfer")));
    expect(sent).toHaveLength(0);
    expect(await budgetDay()).toBe(spent);
    expect(await alarmOf(trip.id)).toBe(at("08:21") + TRIP_GRACE_MS);
  });

  it("keeps a monitor that a newer activation started while the listing was asked", async () => {
    const { trip, companion } = await storedTrip();
    const userId = companion.split(".")[1] ?? "";
    const spy = vi.spyOn(User.prototype, "activeTrip");
    // Asynchronous where the method is not: over RPC the caller awaits it either way.
    const slow = async (): Promise<{ id: string; gen: number }> => {
      spy.mockRestore();
      // The user switched to another trip and back while this refresh asked.
      await trips(env, trip.id).setActive(userId, false, 100);
      await trips(env, trip.id).setActive(userId, true, 101);
      return { id: "another-trip", gen: 100 };
    };
    spy.mockImplementation(slow as unknown as () => { id: string; gen: number });
    await runAlarm(trip.id, "06:32", () => xmlResponse(recording("refine/transfer")));
    expect(sent).toHaveLength(0);
    expect(await alarmOf(trip.id)).toBeLessThan(at("08:21") + TRIP_GRACE_MS);
  });

  it("starts, on the watch's read, a monitor whose start was lost", async () => {
    const { trip, companion, watch } = await storedTrip(false);
    // The listing made the trip active; the request was cut short before the trip heard.
    const userId = companion.split(".")[1] ?? "";
    await env.USERS.get(env.USERS.idFromName(userId)).setActive(trip.id);
    expect(await alarmOf(trip.id)).toBe(at("08:21") + TRIP_GRACE_MS);
    const first = await read(watch);
    expect(first.refreshAt).toBe(at("06:32") / 1000);
    expect(await alarmOf(trip.id)).toBe(at("06:32"));
  });

  it("gives the idle interval when the next try falls at or past the arrival", async () => {
    const { trip, watch } = await storedTrip();
    await runAlarm(trip.id, "08:20", () => new Response("down", { status: 503 }));
    expect(await alarmOf(trip.id)).toBe(at("08:21"));
    vi.setSystemTime(at("08:20") + 30_000);
    expect((await read(watch)).refreshAt).toBe((at("08:25") + 30_000) / 1000);
  });

  it("gives the idle interval when a backoff puts the next try past the arrival", async () => {
    const { trip, watch } = await storedTrip();
    await runAlarm(trip.id, "08:19", () => new Response("down", { status: 503 }));
    await runAlarm(trip.id, "08:20", () => new Response("down", { status: 503 }));
    // The second failure in a row waits 2 minutes: past the arrival at 08:21.
    expect(await alarmOf(trip.id)).toBe(at("08:22"));
    vi.setSystemTime(at("08:20") + 30_000);
    expect((await read(watch)).refreshAt).toBe((at("08:25") + 30_000) / 1000);
  });

  it("gives the span's start before the span, not the alarm a minute after the trip was stored", async () => {
    vi.setSystemTime(at("05:43") + 30_000);
    const { trip, watch } = await storedTrip();
    // The monitor waits a minute after the search before its first refresh.
    expect(await alarmOf(trip.id)).toBe(at("05:44") + 30_000);
    expect((await read(watch)).refreshAt).toBe(at("05:44") / 1000);
    // From the span's start, the alarm.
    vi.setSystemTime(at("05:44"));
    expect((await read(watch)).refreshAt).toBe((at("05:44") + 30_000) / 1000);
  });

  it("gives the alarm before the span when a change awaits confirmation there", async () => {
    vi.setSystemTime(at("05:50"));
    const { trip, watch } = await storedTrip();
    // A refresh in the span finds the first ride 20 minutes later than recorded, which misses the
    // transfer: a change to confirm within a minute, while the span now starts at 06:04.
    await runAlarm(trip.id, "05:55", () => xmlResponse(refineLater(20)));
    expect(await alarmOf(trip.id)).toBe(at("05:56"));
    vi.setSystemTime(at("05:55") + 10_000);
    expect((await read(watch)).refreshAt).toBe(at("05:56") / 1000);
  });

  it("sets its next alarm even when the refresh throws", async () => {
    const { trip } = await storedTrip();
    const store = vi.spyOn(Trip.prototype as unknown as { store: () => void }, "store");
    store.mockImplementation(() => {
      throw new TypeError("sample: an unexpected failure");
    });
    vi.setSystemTime(at("06:32"));
    answerOjp(() => xmlResponse(recording("refine/transfer")));
    await expect(runDurableObjectAlarm(trips(env, trip.id))).rejects.toThrow();
    expect(sent).toHaveLength(1);
    expect(await alarmOf(trip.id)).toBe(at("06:33"));
  });

  it("never calls OJP twice within a minute, however often the alarm runs", async () => {
    const { trip } = await storedTrip();
    await runAlarm(trip.id, "06:32", () => xmlResponse(recording("refine/transfer")));
    expect(sent).toHaveLength(1);
    await runAlarm(trip.id, "06:32", () => xmlResponse(recording("refine/transfer")));
    expect(sent).toHaveLength(0);
    expect(await alarmOf(trip.id)).toBe(at("06:33"));
  });

  it("waits for the budget, without calling OJP, when refreshes have used their share", async () => {
    const { trip, watch, timeline } = await storedTrip();
    vi.setSystemTime(at("06:32"));
    const urgentShare = Math.floor(OJP_BUDGET.perMinute * OJP_BUDGET.share.urgent);
    for (let i = 0; i < urgentShare; i++) await budget(env).take("plan");
    await runAlarm(trip.id, "06:32", () => xmlResponse(recording("refine/transfer")));
    expect(sent).toHaveLength(0);
    expect(await alarmOf(trip.id)).toBe(at("06:33"));
    expect(await active(watch)).toEqual(timeline);
    // Planning still has room.
    expect((await budget(env).take("plan")).allowed).toBe(true);
  });

  it("keeps the last good timeline and backs off when OJP fails", async () => {
    const { trip, watch, timeline } = await storedTrip();
    await runAlarm(trip.id, "06:32", () => new Response("busy", { status: 429 }));
    expect(sent).toHaveLength(1);
    expect(await active(watch)).toEqual(timeline);
    expect(await alarmOf(trip.id)).toBe(at("06:32") + REFRESH_BACKOFF.base);
    await runAlarm(trip.id, "06:33", () => new Response("down", { status: 503 }));
    expect(await alarmOf(trip.id)).toBe(at("06:33") + 2 * REFRESH_BACKOFF.base);
    await runAlarm(trip.id, "06:35", () => xmlResponse("<OJP><nonsense/></OJP>"));
    expect(await alarmOf(trip.id)).toBe(at("06:35") + 4 * REFRESH_BACKOFF.base);
    // A good answer ends the backoff.
    await runAlarm(trip.id, "06:39", () => xmlResponse(recording("refine/transfer")));
    expect(await alarmOf(trip.id)).toBe(at("06:40"));
    expect((await active(watch)).fetchedAt).toBe(at("06:33") / 1000);
  });

  it("searches again when OJP cannot refine the trip", async () => {
    const { trip, watch, timeline } = await storedTrip();
    const unknown = `<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri"><OJPResponse><siri:ServiceDelivery>
      <siri:ResponseTimestamp>2037-03-12T06:32:00Z</siri:ResponseTimestamp>
      <OJPTripRefineDelivery><siri:ResponseTimestamp>2037-03-12T06:32:00Z</siri:ResponseTimestamp>
      <ErrorCondition><TripProblemType>REFINE_OBJECTNOTFOUND</TripProblemType></ErrorCondition>
      </OJPTripRefineDelivery></siri:ServiceDelivery></OJPResponse></OJP>`;
    await runAlarm(trip.id, "06:32", () => xmlResponse(unknown));
    expect(await active(watch)).toEqual(timeline);
    expect(await alarmOf(trip.id)).toBe(at("06:33"));
    // From now on, a TripRequest from the trip's start, which finds it by its rides.
    const later = recording("transfer").replace(
      "<EstimatedTime>2037-03-12T06:44:00Z</EstimatedTime>",
      "<EstimatedTime>2037-03-12T06:45:00Z</EstimatedTime>",
    );
    await runAlarm(trip.id, "06:33", () => xmlResponse(later));
    expect(sent).toHaveLength(1);
    const search = serviceRequest(sent[0], "OJPTripRequest");
    expect(textAt(search, "Origin", "DepArrTime")).toBe("2037-03-12T06:33:00.000Z");
    const refreshed = await active(watch);
    expect(refreshed.rev).toBe(timeline.rev + 1);
    expect((refreshed.legs[1] as Ride).stops[0]?.dep).toEqual([at("06:42") / 1000, at("06:45") / 1000]);
  });

  it("does not refresh a trip that is not active", async () => {
    const { trip } = await storedTrip(false);
    await runAlarm(trip.id, "06:44", () => xmlResponse(recording("refine/transfer")));
    expect(sent).toHaveLength(0);
    expect(await alarmOf(trip.id)).toBe(at("08:21") + TRIP_GRACE_MS);
  });

  it("waits for the monitored time of a trip stored long before it", async () => {
    vi.setSystemTime(at("03:00"));
    const { trip } = await storedTrip();
    expect(await alarmOf(trip.id)).toBe(at("06:44") - REFRESH.monitorBefore);
    await runAlarm(trip.id, "04:00", () => xmlResponse(recording("refine/transfer")));
    expect(sent).toHaveLength(0);
    expect(await alarmOf(trip.id)).toBe(at("05:44"));
  });

  it("stops refreshing at the arrival and deletes the trip after the grace", async () => {
    const { trip, watch, companion } = await storedTrip();
    await runAlarm(trip.id, "08:21", () => xmlResponse(recording("refine/transfer")));
    expect(sent).toHaveLength(0);
    expect(await alarmOf(trip.id)).toBe(at("08:21") + TRIP_GRACE_MS);
    vi.setSystemTime(at("08:21") + TRIP_GRACE_MS);
    expect(await runDurableObjectAlarm(trips(env, trip.id))).toBe(true);
    expect(await alarmOf(trip.id)).toBeNull();
    expect(await (await call("/api/trips/active", { token: watch })).json()).toEqual({
      timeline: null,
      refreshAt: (at("09:21") + IDLE_INTERVAL_MS) / 1000,
    });
    expect(await (await call("/api/trips", { token: companion })).json()).toEqual({ trips: [] });
  });

  it("keeps a late trip until its expected arrival and the grace", async () => {
    const { trip, watch } = await storedTrip();
    // The second ride arrives 30 minutes late.
    const late = recording("refine/transfer").replace(
      "<EstimatedTime>2037-03-12T08:21:00Z</EstimatedTime>",
      "<EstimatedTime>2037-03-12T08:51:00Z</EstimatedTime>",
    );
    await runAlarm(trip.id, "08:10", () => xmlResponse(late));
    expect(sent).toHaveLength(1);
    await runAlarm(trip.id, "08:52", () => xmlResponse(late));
    expect(await alarmOf(trip.id)).toBe(at("08:51") + TRIP_GRACE_MS);
    // Past the planned arrival and the grace, the watch still has it.
    vi.setSystemTime(at("08:21") + TRIP_GRACE_MS + MINUTE);
    expect((await active(watch)).tripId).toBe(trip.id);
  });

  it("counts every refresh against the budget, within a minute of each other at most", async () => {
    const { trip } = await storedTrip();
    // From the first refresh to the arrival, run each alarm when it is due.
    const callTimes: number[] = [];
    let alarm = await alarmOf(trip.id);
    answerOjp(() => {
      callTimes.push(Date.now());
      return xmlResponse(recording("refine/transfer"));
    });
    while (alarm !== null && alarm < at("08:21")) {
      vi.setSystemTime(alarm);
      await runDurableObjectAlarm(trips(env, trip.id));
      alarm = await alarmOf(trip.id);
    }
    // The first ride runs 2 minutes late, so every minute from 06:32 to the end of the transfer's
    // window (86, to 07:57); every 2 minutes on the second ride, on time (6, 07:59 to 08:09);
    // every minute in the 10 before the alighting (10, 08:11 to 08:20).
    const calls = 86 + 6 + 10;
    expect(callTimes).toHaveLength(calls);
    for (let i = 1; i < callTimes.length; i++) {
      expect((callTimes[i] ?? 0) - (callTimes[i - 1] ?? 0)).toBeGreaterThanOrEqual(MINUTE);
    }
    // Each counted by the budget, with the search and the trip stored: one minute holds one
    // call, the day all of them.
    expect(await budgetDay()).toBe(2 + calls);
  });
});
