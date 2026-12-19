import { describe, expect, it } from "vitest";
import { createApi } from "../src/api";
import { createBackend } from "../src/backend";
import { FakeBackend, SAMPLE_CODE, SECOND_CODE } from "./fake-backend";

// Each call as docs/api.md has it: method, path, body, and the token in the header.

function setUp(token?: string) {
  const fake = new FakeBackend();
  const current = { token };
  const backend = createBackend(createApi({ baseUrl: "", fetch: fake.fetch, token: () => current.token }));
  return { fake, backend, current };
}

describe("the backend's calls", () => {
  it("redeems a code without a token, sending the label, and gets a token of its own", async () => {
    const { fake, backend } = setUp();
    const answer = await backend.redeem(SAMPLE_CODE, "Sample phone");
    expect(fake.calls[0]).toEqual({
      method: "POST",
      path: "/api/pairings/redeem",
      body: { code: SAMPLE_CODE, label: "Sample phone" },
      token: undefined,
    });
    expect(answer.token).toMatch(/^jz1\./);
    expect(answer.watch.label).toBe("Sample watch");
    expect(answer.device?.label).toBe("Sample phone");
  });

  it("leaves the label out when there is none, and with a token joins the watch to the user", async () => {
    const { fake, backend, current } = setUp();
    current.token = (await backend.redeem(SAMPLE_CODE, undefined)).token;
    expect(fake.calls[0]?.body).toEqual({ code: SAMPLE_CODE });
    const joined = await backend.redeem(SECOND_CODE, undefined);
    expect(joined.token).toBeUndefined();
    expect(fake.calls[1]?.token).toBe(current.token);
    expect((await backend.devices()).map((d) => d.label)).toEqual(["Web app", "Sample watch", "Second watch"]);
  });

  it("lists and revokes devices", async () => {
    const { fake, backend, current } = setUp();
    current.token = fake.seedPaired();
    const devices = await backend.devices();
    expect(devices.map((d) => [d.kind, d.current])).toEqual([
      ["web-app", true],
      ["watch-app", false],
    ]);
    const watch = devices[1];
    if (watch === undefined) throw new Error("no watch");
    await expect(backend.revoke(watch.id)).resolves.toBeUndefined();
    expect(fake.calls.at(-1)).toMatchObject({ method: "DELETE", path: `/api/devices/${watch.id}` });
  });

  it("searches stops and connections, and stores one as the active trip", async () => {
    const { fake, backend, current } = setUp();
    current.token = fake.seedPaired();
    expect((await backend.searchStops("Linden")).map((s) => s.name)).toEqual(["Lindenau", "Lindenau Bahnhof"]);
    expect(fake.calls.at(-1)).toMatchObject({ method: "POST", path: "/api/stops/search", body: { query: "Linden" } });

    const connections = await backend.searchTrips({
      from: "sample:1101",
      to: "sample:1105",
      at: "2026-03-12T06:40:00.000Z",
      arriveBy: false,
    });
    expect(fake.calls.at(-1)).toMatchObject({
      path: "/api/trips/search",
      body: { from: "sample:1101", to: "sample:1105", at: "2026-03-12T06:40:00.000Z", arriveBy: false },
    });
    const ref = connections[0]?.ref ?? "";

    const stored = await backend.follow(ref);
    expect(fake.calls.at(-1)).toMatchObject({ method: "POST", path: "/api/trips", body: { ref, active: true } });
    expect(stored.trip.active).toBe(true);
    expect(stored.timeline.v).toBe(1);

    const active = await backend.activeTrip();
    expect(active.timeline?.tripId).toBe(stored.trip.id);
    expect(typeof active.refreshAt).toBe("number");
  });

  it("lists trips, changes the active one, and deletes one", async () => {
    const { fake, backend, current } = setUp();
    current.token = fake.seedPaired();
    const connections = await backend.searchTrips({ from: "a", to: "b", arriveBy: false });
    const first = await backend.follow(connections[0]?.ref ?? "");
    const second = await backend.follow(connections[1]?.ref ?? "");
    expect((await backend.trips()).map((t) => t.active)).toEqual([false, true]);

    await backend.setActive(first.trip.id);
    expect(fake.calls.at(-1)).toMatchObject({ method: "PUT", path: "/api/trips/active", body: { id: first.trip.id } });
    await backend.setActive(null);
    expect(fake.calls.at(-1)?.body).toEqual({ id: null });
    expect((await backend.activeTrip()).timeline).toBeNull();

    await backend.deleteTrip(second.trip.id);
    expect(fake.calls.at(-1)).toMatchObject({ method: "DELETE", path: `/api/trips/${second.trip.id}` });
    expect(await backend.trips()).toHaveLength(1);
  });

  it("escapes ids in paths", async () => {
    const { fake, backend, current } = setUp();
    current.token = fake.seedPaired();
    await expect(backend.deleteTrip("a/b")).rejects.toMatchObject({ status: 404 });
    expect(fake.calls.at(-1)?.path).toBe("/api/trips/a%2Fb");
  });
});
