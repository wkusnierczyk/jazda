/**
 * A fake of the backend's API (`docs/api.md`), in memory, with sample data only: the contract's
 * fixtures (`contract/fixtures/`), invented stops and times. It answers Fetch API requests, so the
 * unit tests hand it to `createApi` as its `fetch`, and the end-to-end runs serve it over HTTP
 * (`e2e/fake-server.ts`). It checks what the real backend checks where a screen depends on it
 * (tokens, codes, the trip limit) and no more; `failNext` makes the next call to a path fail.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Connection, Device, Leg, StopMatch, Timeline, TripSummary } from "../src/model";

const FIXTURES = join(import.meta.dirname, "..", "..", "contract", "fixtures");

export function fixture(name: "direct" | "transfer" | "no-live-data"): Timeline {
  return JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")) as Timeline;
}

/** The code the fake's watch shows, and the one it shows next (for a second watch). */
export const SAMPLE_CODE = "K7M3QX";
export const SECOND_CODE = "P4R8TW";

/** Sample stops: the fixtures' names, with invented references. */
export const STOPS: StopMatch[] = [
  { ref: "sample:1101", name: "Lindenau" },
  { ref: "sample:1102", name: "Lindenau Bahnhof" },
  { ref: "sample:1105", name: "Oberwil" },
  { ref: "sample:1106", name: "Oberwil Dorf" },
  { ref: "sample:2101", name: "Seewil" },
  { ref: "sample:3101", name: "Seeburg" },
];

/** Moves every time of the legs by `seconds`. */
export function shift(legs: readonly Leg[], seconds: number): Leg[] {
  const move = (pair: readonly [number, number]) => [pair[0] + seconds, pair[1] + seconds] as const;
  return legs.map((leg) =>
    leg.kind === "ride"
      ? {
          ...leg,
          stops: leg.stops.map((stop) => ({
            ...stop,
            ...(stop.arr === undefined ? {} : { arr: move(stop.arr) }),
            ...(stop.dep === undefined ? {} : { dep: move(stop.dep) }),
          })),
        }
      : leg,
  );
}

/** Three connections from the transfer fixture: as it is, 30 minutes later with a tight change, and an hour later. */
export function sampleConnections(): Connection[] {
  // A search has no history: heldPct is absent (docs/api.md, Trip search).
  const legs = fixture("transfer").legs.map((leg) => {
    if (leg.kind !== "transfer") return leg;
    const copy = { ...leg };
    delete copy.heldPct;
    return copy;
  });
  const tight = shift(legs, 1800).map((leg) => (leg.kind === "transfer" ? { ...leg, marginMin: 1 } : leg));
  return [
    { ref: "conn-0", legs },
    { ref: "conn-30", legs: tight },
    { ref: "conn-60", legs: shift(legs, 3600) },
  ];
}

interface FakeDevice extends Device {
  token: string;
}

interface StoredTrip {
  summary: TripSummary;
  timeline: Timeline;
}

export interface Call {
  method: string;
  path: string;
  body: unknown;
  token: string | undefined;
}

export interface FakeOptions {
  /** The clock, in ms. */
  now?: () => number;
  /** What a stored trip's timeline is, by connection ref: the connection's legs by default. */
  timelineFor?: (ref: string, legs: readonly Leg[]) => Leg[];
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** A device as the API lists it: without its token. */
function publicOf(device: FakeDevice): Device {
  const copy: Partial<FakeDevice> = { ...device };
  delete copy.token;
  return copy as Device;
}

const error = (status: number, message: string, headers: Record<string, string> = {}) =>
  json({ error: message }, status, headers);

export class FakeBackend {
  readonly calls: Call[] = [];
  readonly devices: FakeDevice[] = [];
  readonly trips: StoredTrip[] = [];
  /** Codes a watch shows now, with the watch's label. */
  readonly codes = new Map<string, string>([
    [SAMPLE_CODE, "Sample watch"],
    [SECOND_CODE, "Second watch"],
  ]);
  connections: Connection[] = sampleConnections();
  /** When the active trip's next read is due, Unix seconds; `now` plus 60 s by default. */
  refreshAt: number | undefined;
  private failures = new Map<string, { status: number; retryAfter?: number }>();
  private holds = new Map<string, Promise<void>>();
  private nextId = 1;
  private readonly now: () => number;
  private readonly timelineFor: (ref: string, legs: readonly Leg[]) => Leg[];

  constructor(options: FakeOptions = {}) {
    this.now = options.now ?? Date.now;
    this.timelineFor = options.timelineFor ?? ((_ref, legs) => [...legs]);
  }

  /** Pairs a first browser and a watch, and returns the browser's token. */
  seedPaired(label = "Sample phone"): string {
    const browser = this.addDevice("web-app", label, undefined);
    this.addDevice("watch-app", "Sample watch", browser.token.split(".")[1]);
    return browser.token;
  }

  /** Stores a trip for the user of `token` from legs, optionally active. */
  seedTrip(legs: readonly Leg[], active: boolean, fetchedAt?: number): string {
    return this.store("seed", legs, active, fetchedAt).summary.id;
  }

  /** Makes the next call to `METHOD /path` fail with `status`. */
  failNext(method: string, path: string, status: number, retryAfter?: number): void {
    this.failures.set(`${method} ${path}`, retryAfter === undefined ? { status } : { status, retryAfter });
  }

  /**
   * Holds back the answer to the next call to `METHOD /path`, worked out when the call comes, until
   * the function returned is called: an answer that arrives late.
   */
  hold(method: string, path: string): () => void {
    let release: (() => void) | undefined;
    this.holds.set(
      `${method} ${path}`,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    return () => {
      release?.();
    };
  }

  /** A `fetch` for `createApi`. */
  readonly fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    return this.handle(new Request(new URL(url, "http://fake.invalid"), init));
  };

  async handle(request: Request): Promise<Response> {
    const key = `${request.method} ${new URL(request.url).pathname}`;
    const held = this.holds.get(key);
    this.holds.delete(key);
    const answer = await this.answer(request);
    if (held !== undefined) await held;
    return answer;
  }

  private async answer(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const text = method === "GET" || method === "DELETE" ? "" : await request.text();
    const body: unknown = text === "" ? {} : JSON.parse(text);
    const auth = request.headers.get("authorization");
    const token = auth?.startsWith("Bearer ") === true ? auth.slice(7) : undefined;
    this.calls.push({ method, path, body, token });

    const failure = this.failures.get(`${method} ${path}`);
    if (failure !== undefined) {
      this.failures.delete(`${method} ${path}`);
      return error(
        failure.status,
        "made to fail",
        failure.retryAfter === undefined ? {} : { "retry-after": String(failure.retryAfter) },
      );
    }

    if (method === "GET" && path === "/api/health") return json({ status: "ok", version: "0.0.0" });
    if (method === "POST" && path === "/api/pairings/redeem") return this.redeem(body as Record<string, unknown>, token);

    const device = this.devices.find((d) => d.token === token);
    if (device === undefined) return error(401, "no valid token", { "www-authenticate": 'Bearer realm="jazda"' });
    device.lastSeenAt = new Date(this.now()).toISOString();
    const user = this.userOf(device);
    const mine = this.devices.filter((d) => this.userOf(d) === user);

    if (method === "GET" && path === "/api/devices") {
      return json({ devices: mine.map((d) => ({ ...publicOf(d), current: d.id === device.id })) });
    }
    const revoke = /^\/api\/devices\/([^/]+)$/.exec(path);
    if (method === "DELETE" && revoke !== null) {
      const index = this.devices.findIndex((d) => d.id === revoke[1] && this.userOf(d) === user);
      if (index < 0) return error(404, "no such device");
      this.devices.splice(index, 1);
      if (!this.devices.some((d) => this.userOf(d) === user)) this.trips.length = 0;
      return new Response(null, { status: 204 });
    }
    if (device.kind !== "web-app") return error(403, "a companion only");
    if (method === "POST" && path === "/api/stops/search") {
      const query = str((body as { query?: unknown }).query).trim().toLowerCase();
      if (query.length < 2) return error(400, "query too short");
      return json({ stops: STOPS.filter((stop) => stop.name.toLowerCase().includes(query)) });
    }
    if (method === "POST" && path === "/api/trips/search") return json({ connections: this.connections });
    if (method === "POST" && path === "/api/trips") {
      const ref = str((body as { ref?: unknown }).ref);
      const connection = this.connections.find((c) => c.ref === ref);
      if (connection === undefined) return error(404, "connection no longer offered");
      if (this.trips.length >= 10) return error(409, "10 trips kept");
      const stored = this.store(ref, this.timelineFor(ref, connection.legs), (body as { active?: unknown }).active === true);
      return json({ trip: stored.summary, timeline: stored.timeline }, 201);
    }
    if (method === "GET" && path === "/api/trips") {
      return json({
        trips: this.trips.map((t) => t.summary).sort((a, b) => a.departsAt.localeCompare(b.departsAt)),
      });
    }
    if (method === "GET" && path === "/api/trips/active") {
      const active = this.trips.find((t) => t.summary.active);
      return json({ timeline: active?.timeline ?? null, refreshAt: this.refreshAt ?? Math.floor(this.now() / 1000) + 60 });
    }
    if (method === "PUT" && path === "/api/trips/active") {
      const id = (body as { id?: unknown }).id;
      if (id === null) {
        for (const t of this.trips) t.summary.active = false;
        return new Response(null, { status: 204 });
      }
      const trip = this.trips.find((t) => t.summary.id === id);
      if (trip === undefined) return error(404, "no such trip");
      for (const t of this.trips) t.summary.active = t === trip;
      return json({ trip: trip.summary });
    }
    const one = /^\/api\/trips\/([^/]+)$/.exec(path);
    if (method === "DELETE" && one !== null) {
      const index = this.trips.findIndex((t) => t.summary.id === one[1]);
      if (index < 0) return error(404, "no such trip");
      this.trips.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    return error(404, "not found");
  }

  private userOf(device: FakeDevice): string {
    return device.token.split(".")[1] ?? "";
  }

  private addDevice(kind: string, label: string, user: string | undefined): FakeDevice {
    const n = this.nextId++;
    const id = `device${String(n).padStart(16, "0")}`;
    const device: FakeDevice = {
      id,
      kind,
      label,
      createdAt: new Date(this.now() - 86_400_000).toISOString(),
      lastSeenAt: new Date(this.now() - 300_000).toISOString(),
      token: `jz1.${user ?? `user${String(n)}`}.secret${String(n)}`,
    };
    this.devices.push(device);
    return device;
  }

  private redeem(body: Record<string, unknown>, token: string | undefined): Response {
    const code = str(body["code"])
      .toUpperCase()
      .replace(/[\s-]/g, "");
    if (!/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/.test(code)) return error(400, "not a code");
    let companion: FakeDevice | undefined;
    if (token !== undefined) {
      companion = this.devices.find((d) => d.token === token);
      if (companion === undefined) return error(401, "no valid token");
      if (companion.kind !== "web-app") return error(403, "a watch cannot redeem");
    }
    const watchLabel = this.codes.get(code);
    if (watchLabel === undefined) return error(404, "unknown, expired or used code");
    this.codes.delete(code);
    if (companion === undefined) {
      const given = body["label"];
      const label = typeof given === "string" ? given.trim() : "Web app";
      // As the backend's labelField: 1 to 40 characters that show.
      if (label === "" || label.length > 40 || /[\p{C}\p{Zl}\p{Zp}]/u.test(label)) return error(400, "bad label");
      const created = this.addDevice("web-app", label, undefined);
      created.lastSeenAt = null;
      const watch = this.addDevice("watch-app", watchLabel, this.userOf(created));
      return json(
        { watch: { id: watch.id, kind: watch.kind, label: watch.label }, device: publicOf(created), token: created.token },
        201,
      );
    }
    const watch = this.addDevice("watch-app", watchLabel, this.userOf(companion));
    return json({ watch: { id: watch.id, kind: watch.kind, label: watch.label } });
  }

  private store(ref: string, legs: readonly Leg[], active: boolean, fetchedAt?: number): StoredTrip {
    const id = `trip${String(this.nextId++).padStart(18, "0")}`;
    const rides = legs.filter((leg) => leg.kind === "ride");
    const first = rides[0];
    const last = rides[rides.length - 1];
    if (first === undefined || last === undefined) throw new Error(`${ref}: no ride`);
    const on = first.stops[0];
    const off = last.stops[last.stops.length - 1];
    if (on?.dep === undefined || off?.arr === undefined) throw new Error(`${ref}: no times`);
    if (active) for (const t of this.trips) t.summary.active = false;
    const trip: StoredTrip = {
      summary: {
        id,
        from: on.n,
        to: off.n,
        departsAt: new Date(on.dep[0] * 1000).toISOString(),
        arrivesAt: new Date(off.arr[0] * 1000).toISOString(),
        active,
      },
      timeline: { v: 1, tripId: id, rev: 1, fetchedAt: fetchedAt ?? Math.floor(this.now() / 1000), legs },
    };
    this.trips.push(trip);
    return trip;
  }
}
