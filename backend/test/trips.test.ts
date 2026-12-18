import { env } from "cloudflare:workers";
import { reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { budget } from "../src/budget";
import {
  IDLE_INTERVAL_MS,
  MAX_TRIPS,
  OJP_BUDGET,
  TRIP_GRACE_MS,
  TRIP_KEEP_MAX_MS,
} from "../src/config";
import type { Timeline } from "../src/timeline";
import { trips } from "../src/trip";
import type { TripSummary } from "../src/user";
import { call, pairNewUser } from "./helpers";
import {
  answerOjp,
  fixtureLegs,
  recording,
  sent,
  serviceRequest,
  shifted,
  textAt,
  transferQuery,
  xmlResponse,
} from "./ojp";

// The trip store's endpoints (docs/api.md, *Trips*), with every call to OJP answered here from
// the recorded answers, moved to 2037 (test/ojp.ts).

interface Created {
  trip: TripSummary;
  timeline: Timeline;
}

const NOW = "2037-03-12T06:31:00Z";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await reset();
});

/** The `ref` of the first connection a search of `transfer.xml` lists. */
async function transferRef(token: string, index = 0): Promise<string> {
  answerOjp(() => xmlResponse(recording("transfer")));
  const response = await call("/api/trips/search", { token, body: transferQuery });
  expect(response.status).toBe(200);
  const { connections } = await response.json<{ connections: { ref: string }[] }>();
  const ref = connections[index]?.ref;
  if (ref === undefined) throw new Error("no connection");
  return ref;
}

async function createTrip(token: string, ref: string, active = true): Promise<Created> {
  answerOjp(() => xmlResponse(recording("transfer")));
  const response = await call("/api/trips", { token, body: { ref, active } });
  expect(response.status).toBe(201);
  return response.json();
}

/** A paired user with the transfer trip stored, and active. */
async function userWithTrip(active = true): Promise<{
  companion: string;
  watch: string;
  created: Created;
}> {
  const { companion, watch } = await pairNewUser();
  const ref = await transferRef(companion.token);
  const created = await createTrip(companion.token, ref, active);
  return { companion: companion.token, watch: watch.token, created };
}

/**
 * The watch's read answers that no trip is active: a 200, not an error status, with the next
 * fetch the idle interval from now, rounded up to the second.
 */
async function expectNoTrip(token: string): Promise<void> {
  const response = await call("/api/trips/active", { token });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    timeline: null,
    refreshAt: Math.ceil((Date.now() + IDLE_INTERVAL_MS) / 1000),
  });
}

async function alarmOf(tripId: string): Promise<number | null> {
  return runInDurableObject(trips(env, tripId), (_instance, state) => state.storage.getAlarm());
}

describe("POST /api/trips", () => {
  it("finds the connection again and stores it as a trip", async () => {
    const { companion } = await pairNewUser();
    const ref = await transferRef(companion.token);
    answerOjp(() => xmlResponse(recording("transfer")));
    const response = await call("/api/trips", { token: companion.token, body: { ref, active: true } });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { trip, timeline } = await response.json<Created>();
    expect(trip).toEqual({
      id: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/) as unknown,
      from: "Lindenau",
      to: "Oberwil",
      departsAt: "2037-03-12T06:42:00.000Z",
      arrivesAt: "2037-03-12T08:21:00.000Z",
      active: true,
    });
    expect(timeline).toEqual({
      v: 1,
      tripId: trip.id,
      rev: 1,
      fetchedAt: shifted("2026-03-12T06:31:00Z") / 1000,
      legs: fixtureLegs("transfer"),
    });
    // One TripRequest, from the trip's start: its first departure less the walk to it.
    expect(sent).toHaveLength(1);
    const request = serviceRequest(sent[0], "OJPTripRequest");
    expect(textAt(request, "Origin", "PlaceRef", "StopPlaceRef")).toBe("sample:1101");
    expect(textAt(request, "Origin", "DepArrTime")).toBe("2037-03-12T06:33:00.000Z");
    expect(textAt(request, "Destination", "PlaceRef", "StopPlaceRef")).toBe("sample:1105");
  });

  it("finds the second connection by its rides, not its place in the list", async () => {
    const { companion } = await pairNewUser();
    const ref = await transferRef(companion.token, 1);
    const { trip } = await createTrip(companion.token, ref);
    expect(trip.departsAt).toBe("2037-03-12T07:42:00.000Z");
  });

  it("stores a trip that is not active", async () => {
    const { companion, created } = await userWithTrip(false);
    expect(created.trip.active).toBe(false);
    await expectNoTrip(companion);
  });

  it("answers 404 when the connection is no longer offered", async () => {
    const { companion } = await pairNewUser();
    const ref = await transferRef(companion.token);
    answerOjp(() => xmlResponse(recording("direct")));
    const response = await call("/api/trips", { token: companion.token, body: { ref } });
    expect(response.status).toBe(404);
    expect((await call("/api/trips", { token: companion.token })).status).toBe(200);
  });

  it("answers 404 for a connection that has ended", async () => {
    const { companion } = await pairNewUser();
    const ref = await transferRef(companion.token);
    vi.setSystemTime(shifted("2026-03-12T08:21:00Z") + TRIP_GRACE_MS);
    answerOjp(() => xmlResponse(recording("transfer")));
    const response = await call("/api/trips", { token: companion.token, body: { ref } });
    expect(response.status).toBe(404);
  });

  it("answers 502 when OJP fails", async () => {
    const { companion } = await pairNewUser();
    const ref = await transferRef(companion.token);
    answerOjp(() => new Response("down", { status: 500 }));
    const response = await call("/api/trips", { token: companion.token, body: { ref } });
    expect(response.status).toBe(502);
  });

  it("refuses what is not a connection's ref", async () => {
    const { companion } = await pairNewUser();
    answerOjp(() => xmlResponse(recording("transfer")));
    // A ref of the right shape whose time no request can carry.
    const farOff = btoa(
      JSON.stringify({
        v: 1,
        from: "sample:1101",
        to: "sample:1105",
        at: Number.MAX_SAFE_INTEGER,
        key: "0".repeat(32),
      }),
    ).replace(/=+$/, "");
    for (const ref of [undefined, 7, "", "not a ref", btoa('{"v":1}'), "a".repeat(800), farOff]) {
      const response = await call("/api/trips", { token: companion.token, body: { ref } });
      expect(response.status).toBe(400);
    }
    const ref = await transferRef(companion.token);
    answerOjp(() => xmlResponse(recording("transfer")));
    const response = await call("/api/trips", {
      token: companion.token,
      body: { ref, active: "yes" },
    });
    expect(response.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("lets only a companion store a trip", async () => {
    const { companion, watch } = await pairNewUser();
    const ref = await transferRef(companion.token);
    answerOjp(() => xmlResponse(recording("transfer")));
    expect((await call("/api/trips", { token: watch.token, body: { ref } })).status).toBe(403);
    expect((await call("/api/trips", { body: { ref } })).status).toBe(401);
    expect(sent).toHaveLength(0);
  });

  it(`keeps at most ${String(MAX_TRIPS)} trips a user`, async () => {
    const { companion } = await pairNewUser();
    const ref = await transferRef(companion.token);
    // Past the trip search limit's window, which the search and each trip count against.
    vi.setSystemTime(Date.parse(NOW) + 11 * 60_000);
    for (let i = 0; i < MAX_TRIPS; i++) await createTrip(companion.token, ref, false);
    vi.setSystemTime(Date.parse(NOW) + 22 * 60_000);
    answerOjp(() => xmlResponse(recording("transfer")));
    const response = await call("/api/trips", { token: companion.token, body: { ref } });
    expect(response.status).toBe(409);
    // Refused before open data is asked.
    expect(sent).toHaveLength(0);
    const listed = await call("/api/trips", { token: companion.token });
    expect((await listed.json<{ trips: unknown[] }>()).trips).toHaveLength(MAX_TRIPS);
  });

  it("answers 503 when the budget for open data is spent", async () => {
    const { companion } = await pairNewUser();
    const ref = await transferRef(companion.token);
    for (let i = 1; i < OJP_BUDGET.perMinute; i++) await budget(env).take("plan");
    answerOjp(() => xmlResponse(recording("transfer")));
    const response = await call("/api/trips", { token: companion.token, body: { ref } });
    expect(response.status).toBe(503);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(sent).toHaveLength(0);
  });
});

describe("GET /api/trips/active", () => {
  it("serves the stored timeline and the next refresh, without calling open data", async () => {
    const { watch, created } = await userWithTrip();
    answerOjp(() => xmlResponse(recording("transfer")));
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(Date.parse(NOW) + i * 20_000);
      const response = await call("/api/trips/active", { token: watch });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(response.headers.get("cache-control")).toBe("no-store");
      // The next refresh, a minute after the search as the first ride runs late; reads never
      // move it.
      expect(await response.json()).toEqual({
        timeline: created.timeline,
        refreshAt: shifted("2026-03-12T06:32:00Z") / 1000,
      });
    }
    expect(sent).toHaveLength(0);
  });

  it("answers 200 with no trip when none is active, and the next fetch at the idle interval", async () => {
    const { watch } = await pairNewUser();
    vi.setSystemTime(Date.parse(NOW) + 500);
    const response = await call("/api/trips/active", { token: watch.token });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      timeline: null,
      refreshAt: Date.parse("2037-03-12T06:36:01Z") / 1000,
    });
    await expectNoTrip(watch.token);
  });

  it("answers 200 with no trip once the active trip has ended", async () => {
    const { watch, companion } = await userWithTrip();
    vi.setSystemTime(shifted("2026-03-12T08:21:00Z") + TRIP_GRACE_MS);
    await expectNoTrip(watch);
    const listed = await call("/api/trips", { token: companion });
    expect(await listed.json()).toEqual({ trips: [] });
  });

  it("answers 401 without a token", async () => {
    expect((await call("/api/trips/active")).status).toBe(401);
  });
});

describe("GET /api/trips and /api/trips/{id}", () => {
  it("lists the user's trips by departure, to every device", async () => {
    const { companion } = await pairNewUser();
    const second = await transferRef(companion.token, 1);
    const first = await transferRef(companion.token, 0);
    const later = await createTrip(companion.token, second, false);
    const sooner = await createTrip(companion.token, first, true);
    const response = await call("/api/trips", { token: companion.token });
    expect(await response.json()).toEqual({ trips: [sooner.trip, later.trip] });
  });

  it("serves one trip's timeline", async () => {
    const { watch, created } = await userWithTrip(false);
    const response = await call(`/api/trips/${created.trip.id}`, { token: watch });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(created.timeline);
  });

  it("answers 404 for an unknown trip, or another user's", async () => {
    const { created } = await userWithTrip();
    const other = await pairNewUser();
    for (const id of [created.trip.id, "AAAAAAAAAAAAAAAAAAAAAA", "nope"]) {
      const response = await call(`/api/trips/${id}`, { token: other.companion.token });
      expect(response.status).toBe(404);
    }
  });

  it("answers 405 with the methods a path takes", async () => {
    const { companion } = await pairNewUser();
    const response = await call("/api/trips/active", { token: companion.token, method: "POST" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, PUT, DELETE");
  });
});

describe("PUT and DELETE /api/trips/active", () => {
  it("moves the monitor to the trip made active", async () => {
    const { companion } = await pairNewUser();
    const firstRef = await transferRef(companion.token, 0);
    const secondRef = await transferRef(companion.token, 1);
    const first = await createTrip(companion.token, firstRef, true);
    const second = await createTrip(companion.token, secondRef, false);
    const firstEnd = shifted("2026-03-12T08:21:00Z") + TRIP_GRACE_MS;
    const secondEnd = shifted("2026-03-12T09:21:00Z") + TRIP_GRACE_MS;
    // The active trip's alarm is its next refresh; the other's is its deletion.
    expect(await alarmOf(first.trip.id)).toBeLessThan(firstEnd);
    expect(await alarmOf(second.trip.id)).toBe(secondEnd);

    const response = await call("/api/trips/active", {
      token: companion.token,
      method: "PUT",
      body: { id: second.trip.id },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ trip: { ...second.trip, active: true } });
    expect(await alarmOf(first.trip.id)).toBe(firstEnd);
    expect(await alarmOf(second.trip.id)).toBeLessThan(secondEnd);
    const active = await call("/api/trips/active", { token: companion.token });
    expect((await active.json<{ timeline: Timeline }>()).timeline.tripId).toBe(second.trip.id);
  });

  it("leaves no trip active", async () => {
    const { companion, watch, created } = await userWithTrip();
    const response = await call("/api/trips/active", { token: companion, method: "DELETE" });
    expect(response.status).toBe(204);
    await expectNoTrip(watch);
    expect(await alarmOf(created.trip.id)).toBe(shifted("2026-03-12T08:21:00Z") + TRIP_GRACE_MS);
    const cleared = await call("/api/trips/active", {
      token: companion,
      method: "PUT",
      body: { id: null },
    });
    expect(cleared.status).toBe(204);
  });

  it("answers 404 for a trip the user does not have, and 400 for no id", async () => {
    const { companion } = await pairNewUser();
    const unknown = await call("/api/trips/active", {
      token: companion.token,
      method: "PUT",
      body: { id: "AAAAAAAAAAAAAAAAAAAAAA" },
    });
    expect(unknown.status).toBe(404);
    const malformed = await call("/api/trips/active", {
      token: companion.token,
      method: "PUT",
      body: {},
    });
    expect(malformed.status).toBe(400);
  });

  it("lets only a companion choose the active trip", async () => {
    const { watch, created } = await userWithTrip(false);
    const put = await call("/api/trips/active", {
      token: watch,
      method: "PUT",
      body: { id: created.trip.id },
    });
    expect(put.status).toBe(403);
    expect((await call("/api/trips/active", { token: watch, method: "DELETE" })).status).toBe(403);
  });
});

describe("the listing", () => {
  it("is dropped by the user's own alarm, even if the trip never says it ended", async () => {
    const { companion, created } = await userWithTrip();
    const userId = companion.split(".")[1] ?? "";
    const user = env.USERS.get(env.USERS.idFromName(userId));
    const keepUntil = shifted("2026-03-12T08:21:00Z") + TRIP_KEEP_MAX_MS;
    expect(await runInDurableObject(user, (_i, state) => state.storage.getAlarm())).toBe(keepUntil);
    // The trip's object is gone without a word to the user.
    await runInDurableObject(trips(env, created.trip.id), async (_i, state) => {
      await state.storage.deleteAlarm();
      await state.storage.deleteAll();
    });
    vi.setSystemTime(keepUntil);
    expect(await runDurableObjectAlarm(user)).toBe(true);
    const left = await runInDurableObject(user, (_i, state) =>
      state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM trips").one().n,
    );
    expect(left).toBe(0);
    expect(await runInDurableObject(user, (_i, state) => state.storage.getAlarm())).toBeNull();
  });
});

describe("activation from requests at once", () => {
  it("ignores a change older than one the trip has seen", async () => {
    const { companion, created } = await userWithTrip();
    const userId = companion.split(".")[1] ?? "";
    const trip = trips(env, created.trip.id);
    const end = shifted("2026-03-12T08:21:00Z") + TRIP_GRACE_MS;
    // A later request stopped the monitor; an earlier one's start arrives after it.
    expect(await trip.setActive(userId, false, 5)).toBe(true);
    expect(await trip.setActive(userId, true, 4)).toBe(true);
    expect(await alarmOf(created.trip.id)).toBe(end);
    expect(await trip.setActive(userId, true, 6)).toBe(true);
    expect(await alarmOf(created.trip.id)).toBeLessThan(end);
  });
});

describe("activation requests at once", () => {
  it("leave one monitor running: the trip the user lists as active", async () => {
    const { companion } = await pairNewUser();
    const firstRef = await transferRef(companion.token, 0);
    const secondRef = await transferRef(companion.token, 1);
    const first = await createTrip(companion.token, firstRef, false);
    const second = await createTrip(companion.token, secondRef, false);
    const ends = new Map([
      [first.trip.id, shifted("2026-03-12T08:21:00Z") + TRIP_GRACE_MS],
      [second.trip.id, shifted("2026-03-12T09:21:00Z") + TRIP_GRACE_MS],
    ]);
    for (let round = 0; round < 3; round++) {
      await Promise.all([
        call("/api/trips/active", { token: companion.token, method: "PUT", body: { id: first.trip.id } }),
        call("/api/trips/active", { token: companion.token, method: "PUT", body: { id: second.trip.id } }),
        call("/api/trips/active", { token: companion.token, method: "DELETE" }),
      ]);
      const listed = await call("/api/trips", { token: companion.token });
      const { trips: summaries } = await listed.json<{ trips: TripSummary[] }>();
      for (const summary of summaries) {
        const alarm = await alarmOf(summary.id);
        // A monitor runs (its alarm comes before the trip's end) exactly when it is listed active.
        expect(alarm !== null && alarm < (ends.get(summary.id) ?? 0)).toBe(summary.active);
      }
    }
  });

  it("change nothing when the trip asked for has ended", async () => {
    const { companion, created } = await userWithTrip(true);
    const secondRef = await transferRef(companion, 1);
    await createTrip(companion, secondRef, false);
    // The first trip ends; the second, stored later, has not.
    vi.setSystemTime(shifted("2026-03-12T08:21:00Z") + TRIP_GRACE_MS);
    const listed = await (await call("/api/trips", { token: companion })).json<{ trips: TripSummary[] }>();
    const second = listed.trips.find((t) => t.id !== created.trip.id);
    await call("/api/trips/active", { token: companion, method: "PUT", body: { id: second?.id } });
    const response = await call("/api/trips/active", {
      token: companion,
      method: "PUT",
      body: { id: created.trip.id },
    });
    expect(response.status).toBe(404);
    const active = await call("/api/trips/active", { token: companion });
    expect((await active.json<{ timeline: Timeline }>()).timeline.tripId).toBe(second?.id);
  });
});

describe("DELETE /api/trips/{id}", () => {
  it("deletes the trip and everything stored for it", async () => {
    const { companion, watch, created } = await userWithTrip();
    const id = created.trip.id;
    expect((await call(`/api/trips/${id}`, { token: watch, method: "DELETE" })).status).toBe(403);
    const response = await call(`/api/trips/${id}`, { token: companion, method: "DELETE" });
    expect(response.status).toBe(204);
    expect((await call(`/api/trips/${id}`, { token: companion })).status).toBe(404);
    await expectNoTrip(watch);
    expect(await (await call("/api/trips", { token: companion })).json()).toEqual({ trips: [] });
    expect(await alarmOf(id)).toBeNull();
    const tables = await runInDurableObject(trips(env, id), (_instance, state) =>
      state.storage.sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .toArray(),
    );
    expect(tables.filter((t) => !t.name.startsWith("_cf"))).toEqual([]);
    expect((await call(`/api/trips/${id}`, { token: companion, method: "DELETE" })).status).toBe(
      404,
    );
  });

  it("deletes the user's trips with its last device", async () => {
    const { companion, created } = await userWithTrip();
    const response = await call("/api/devices", { token: companion });
    const { devices } = await response.json<{ devices: { id: string; current: boolean }[] }>();
    // The companion revokes the watch, then itself, which ends the user.
    for (const device of [...devices].sort((a) => (a.current ? 1 : -1))) {
      const revoked = await call(`/api/devices/${device.id}`, { token: companion, method: "DELETE" });
      expect(revoked.status).toBe(204);
    }
    expect(await alarmOf(created.trip.id)).toBeNull();
    const row = await runInDurableObject(trips(env, created.trip.id), (_instance, state) =>
      state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'trip'")
        .toArray(),
    );
    expect(row).toEqual([]);
  });
});
