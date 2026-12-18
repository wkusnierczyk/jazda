import { DurableObject } from "cloudflare:workers";
import { LAST_SEEN_RESOLUTION_MS, type Limit, MAX_TRIPS, TOKEN_LIMIT } from "./config";
import type { Device, DeviceKind } from "./devices";
import { hit, peek, RATE_LIMITS_SCHEMA } from "./limiter";

/**
 * One user: the devices paired together, each with the hash of its token,
 * and the watches enrolled by a redeemed code but not yet claimed. There are
 * no accounts; a user is created by the first pairing that names none and
 * deleted, storage and all, when its last device is revoked.
 *
 * The tables are created with the first device, never on a lookup or a
 * claim, so a token naming a user that does not exist leaves nothing behind,
 * and a deleted user cannot come back.
 *
 * The user's trips are listed here, with which one is active; each trip's
 * timeline and its monitor are a `Trip` object of their own (trip.ts).
 */
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER
  )`,
  // A table of its own, so a device could hold more than one token (#61)
  // without moving the hashes; today each device has exactly one.
  `CREATE TABLE IF NOT EXISTS tokens (
    hash TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS tokens_by_device ON tokens (device_id)",
  // A watch whose code a companion of this user redeemed; it becomes a device
  // when the watch claims its token, within the claim window.
  `CREATE TABLE IF NOT EXISTS enrollments (
    device_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  RATE_LIMITS_SCHEMA,
];

/**
 * The trips stored for the user, at most `MAX_TRIPS`, and at most one of them
 * active; and the activation generation, raised by each change of the active
 * trip, which orders the changes the trips' monitors are told of. Statements
 * of their own, run on every object that has devices, so an object created
 * before trips existed gains the tables.
 */
const TRIPS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS trips (
    id TEXT PRIMARY KEY,
    from_name TEXT NOT NULL,
    to_name TEXT NOT NULL,
    departs_at INTEGER NOT NULL,
    arrives_at INTEGER NOT NULL,
    keep_until INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    active INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS activation (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    gen INTEGER NOT NULL
  )`,
];

interface TripRow extends Record<string, SqlStorageValue> {
  id: string;
  from_name: string;
  to_name: string;
  departs_at: number;
  arrives_at: number;
  active: number;
}

/** A stored trip as the API lists it: where it goes and when, planned; times are ISO 8601. */
export interface TripSummary {
  id: string;
  from: string;
  to: string;
  departsAt: string;
  arrivesAt: string;
  active: boolean;
}

/** A trip as it is first listed. Times in Unix seconds, as the timeline has them. */
export interface NewTrip {
  id: string;
  from: string;
  to: string;
  departsAt: number;
  arrivesAt: number;
  /** When the listing may be dropped even if the trip's own object has not said it ended, ms. */
  keepUntil: number;
}

function toSummary(row: TripRow): TripSummary {
  return {
    id: row.id,
    from: row.from_name,
    to: row.to_name,
    departsAt: new Date(row.departs_at * 1000).toISOString(),
    arrivesAt: new Date(row.arrives_at * 1000).toISOString(),
    active: row.active === 1,
  };
}

const TRIP_COLUMNS = "id, from_name, to_name, departs_at, arrives_at, active";

export type AddTrip =
  | { status: "added"; trip: TripSummary; previousActive: string | null; gen: number }
  | { status: "full" }
  | { status: "gone" };

export type ActivateTrip =
  | { status: "ok"; trip: TripSummary | null; previousActive: string | null; gen: number }
  | { status: "not-found" };

interface DeviceRow extends Record<string, SqlStorageValue> {
  id: string;
  kind: string;
  label: string;
  created_at: number;
  last_seen_at: number | null;
}

function toDevice(row: DeviceRow): Device {
  return {
    id: row.id,
    kind: row.kind as DeviceKind,
    label: row.label,
    createdAt: new Date(row.created_at).toISOString(),
    lastSeenAt: row.last_seen_at === null ? null : new Date(row.last_seen_at).toISOString(),
  };
}

/** A device as it is first stored. */
export interface NewDevice {
  deviceId: string;
  kind: DeviceKind;
  label: string;
}

/** A watch to enroll, until `expiresAt`. */
export interface Enrollment extends NewDevice {
  expiresAt: number;
}

/** A companion that starts a new user, with its token's hash. */
export interface NewCompanion extends NewDevice {
  tokenHash: string;
}

/**
 * A limit of one kind of request across all of the user's devices, checked
 * with the token's own: `name` keys its counter. Only devices of `kinds` make
 * such requests; another's is left uncounted, for its caller to refuse.
 */
export interface UserLimit {
  name: string;
  limit: Limit;
  kinds: readonly DeviceKind[];
}

export type Authorization =
  | { status: "ok"; device: Device; activeTripId: string | null; activeGen: number }
  | { status: "unauthorized" }
  | { status: "rate-limited"; retryAfterSeconds: number };

export class User extends DurableObject<Env> {
  private schemaReady = false;

  private get sql(): SqlStorage {
    return this.ctx.storage.sql;
  }

  private hasSchema(): boolean {
    if (!this.schemaReady) {
      this.schemaReady =
        this.sql
          .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'devices'")
          .toArray().length > 0;
      if (this.schemaReady) for (const statement of TRIPS_SCHEMA) this.sql.exec(statement);
    }
    return this.schemaReady;
  }

  /**
   * Starts a new user: the companion that redeemed a code as its first
   * device, with its token, and the watch the code was for, enrolled.
   */
  start(companion: NewCompanion, watch: Enrollment): Device {
    const now = Date.now();
    if (!this.hasSchema()) {
      for (const statement of [...SCHEMA, ...TRIPS_SCHEMA]) this.sql.exec(statement);
      this.schemaReady = true;
    }
    return this.ctx.storage.transactionSync(() => {
      this.insertDevice(companion, now);
      this.insertToken(companion.deviceId, companion.tokenHash, now);
      this.insertEnrollment(watch, now);
      const row = this.findDevice(companion.deviceId);
      if (!row) throw new Error("device not stored");
      return toDevice(row);
    });
  }

  /**
   * Enrolls a watch whose code a companion of this user redeemed, if the
   * companion's token still stands. False when it does not: the companion,
   * or the whole user, was revoked since the request was authenticated.
   */
  enroll(watch: Enrollment, companionTokenHash: string): boolean {
    if (!this.hasSchema()) return false;
    const now = Date.now();
    return this.ctx.storage.transactionSync(() => {
      const standing = this.sql
        .exec("SELECT 1 FROM tokens WHERE hash = ?", companionTokenHash)
        .toArray().length;
      if (standing === 0) return false;
      this.insertEnrollment(watch, now);
      return true;
    });
  }

  /**
   * Gives an enrolled watch its token. The first claim turns the enrollment
   * into a device; a repeated one gives the device a new token and retires
   * the one before. `null` when the watch is neither enrolled nor a device:
   * never enrolled, its enrollment expired, or it was revoked.
   */
  claim(deviceId: string, tokenHash: string): Device | null {
    if (!this.hasSchema()) return null;
    const now = Date.now();
    return this.ctx.storage.transactionSync(() => {
      if (!this.findDevice(deviceId)) {
        const enrollment = this.sql
          .exec<{ kind: string; label: string }>(
            "SELECT kind, label FROM enrollments WHERE device_id = ? AND expires_at > ?",
            deviceId,
            now,
          )
          .toArray()[0];
        if (!enrollment) return null;
        this.insertDevice(
          { deviceId, kind: enrollment.kind as DeviceKind, label: enrollment.label },
          now,
        );
        this.sql.exec("DELETE FROM enrollments WHERE device_id = ?", deviceId);
      }
      this.deleteTokens(deviceId);
      this.insertToken(deviceId, tokenHash, now);
      const row = this.findDevice(deviceId);
      if (!row) throw new Error("device not stored");
      return toDevice(row);
    });
  }

  /**
   * The device a token belongs to, counted against its rate limit, and
   * against `extra` when given, with its `lastSeenAt` brought up to date. Both
   * limits are checked before either counts, so a request either refuses
   * costs nothing.
   */
  authorize(tokenHash: string, extra?: UserLimit): Authorization {
    if (!this.hasSchema()) return { status: "unauthorized" };
    const now = Date.now();
    const row = this.sql
      .exec<DeviceRow>(
        `SELECT d.id, d.kind, d.label, d.created_at, d.last_seen_at
         FROM tokens t JOIN devices d ON d.id = t.device_id WHERE t.hash = ?`,
        tokenHash,
      )
      .toArray()[0];
    if (!row) return { status: "unauthorized" };
    const limits: [string, Limit][] = [[`token:${tokenHash}`, TOKEN_LIMIT]];
    if (extra?.kinds.includes(row.kind as DeviceKind)) {
      limits.push([`user:${extra.name}`, extra.limit]);
    }
    for (const [key, limit] of limits) {
      const verdict = peek(this.sql, key, limit, now);
      if (!verdict.allowed) {
        return { status: "rate-limited", retryAfterSeconds: verdict.retryAfterSeconds };
      }
    }
    for (const [key, limit] of limits) hit(this.sql, key, limit, now);
    if (row.last_seen_at === null || now - row.last_seen_at >= LAST_SEEN_RESOLUTION_MS) {
      this.sql.exec("UPDATE devices SET last_seen_at = ? WHERE id = ?", now, row.id);
      row.last_seen_at = now;
    }
    const active = this.sql
      .exec<{ id: string }>("SELECT id FROM trips WHERE active = 1 AND keep_until > ?", now)
      .toArray()[0];
    return {
      status: "ok",
      device: toDevice(row),
      activeTripId: active?.id ?? null,
      activeGen: this.currentGen(),
    };
  }

  /**
   * Lists a new trip, made active when `active` is set, unless the user
   * already has `MAX_TRIPS`. `previousActive` is the trip that was active
   * before, whose monitor the caller stops; `gen` the activation generation
   * the caller tells both monitors. `gone` when the user was deleted.
   */
  async addTrip(trip: NewTrip, active: boolean): Promise<AddTrip> {
    if (!this.hasSchema()) return { status: "gone" };
    const now = Date.now();
    const result = this.ctx.storage.transactionSync((): AddTrip => {
      this.pruneTrips(now);
      const count = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM trips").one().n;
      if (count >= MAX_TRIPS) return { status: "full" };
      const previousActive = active ? this.clearActive() : null;
      this.sql.exec(
        `INSERT INTO trips (id, from_name, to_name, departs_at, arrives_at, keep_until, created_at, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        trip.id,
        trip.from,
        trip.to,
        trip.departsAt,
        trip.arrivesAt,
        trip.keepUntil,
        now,
        active ? 1 : 0,
      );
      const row = this.findTrip(trip.id);
      if (!row) throw new Error("trip not stored");
      const gen = active ? this.nextGen() : this.currentGen();
      return { status: "added", trip: toSummary(row), previousActive, gen };
    });
    if (result.status === "added") await this.scheduleExpiry();
    return result;
  }

  /**
   * Drops the listings kept past their trip's latest end, even for a user who
   * makes no request: a listing names stops and times, and is never kept past
   * its trip, whether or not the trip's object could say it ended.
   */
  override async alarm(): Promise<void> {
    if (!this.hasSchema()) return;
    this.pruneTrips(Date.now());
    await this.scheduleExpiry();
  }

  /** Sets the alarm for the listing that expires first, or clears it when none is left. */
  private async scheduleExpiry(): Promise<void> {
    const next = this.sql
      .exec<{ at: number | null }>("SELECT min(keep_until) AS at FROM trips")
      .one().at;
    const current = await this.ctx.storage.getAlarm();
    if (next === null) {
      if (current !== null) await this.ctx.storage.deleteAlarm();
    } else if (current !== next) {
      await this.ctx.storage.setAlarm(next);
    }
  }

  /** The user's trips, by planned departure. */
  listTrips(): TripSummary[] {
    if (!this.hasSchema()) return [];
    this.pruneTrips(Date.now());
    return this.sql
      .exec<TripRow>(`SELECT ${TRIP_COLUMNS} FROM trips ORDER BY departs_at, id`)
      .toArray()
      .map(toSummary);
  }

  /**
   * The active trip's id as listed, `null` for none or a user that no longer exists, and the
   * activation generation of that listing.
   */
  activeTrip(): { id: string | null; gen: number } {
    if (!this.hasSchema()) return { id: null, gen: 0 };
    const row = this.sql
      .exec<{ id: string }>("SELECT id FROM trips WHERE active = 1 AND keep_until > ?", Date.now())
      .toArray()[0];
    return { id: row?.id ?? null, gen: this.currentGen() };
  }

  /** Whether the user may list one more trip; `addTrip` decides, this saves a call to OJP. */
  hasRoomForTrip(): boolean {
    if (!this.hasSchema()) return false;
    this.pruneTrips(Date.now());
    return this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM trips").one().n < MAX_TRIPS;
  }

  /**
   * Makes a trip the active one, or with `null` leaves none active.
   * `previousActive` is the trip that was active before, if another.
   */
  setActive(tripId: string | null): ActivateTrip {
    if (!this.hasSchema()) return { status: "not-found" };
    const now = Date.now();
    return this.ctx.storage.transactionSync(() => {
      this.pruneTrips(now);
      if (tripId !== null && !this.findTrip(tripId)) return { status: "not-found" };
      const before = this.clearActive();
      const gen = this.nextGen();
      if (tripId === null) return { status: "ok", trip: null, previousActive: before, gen };
      this.sql.exec("UPDATE trips SET active = 1 WHERE id = ?", tripId);
      const row = this.findTrip(tripId);
      if (!row) throw new Error("trip not stored");
      return {
        status: "ok",
        trip: toSummary(row),
        previousActive: before === tripId ? null : before,
        gen,
      };
    });
  }

  /** Drops a trip from the list, the active one included. False when it was not listed. */
  forgetTrip(tripId: string): boolean {
    if (!this.hasSchema()) return false;
    const cursor = this.sql.exec("DELETE FROM trips WHERE id = ?", tripId);
    return cursor.rowsWritten > 0;
  }

  /** Every device, oldest first. */
  listDevices(): Device[] {
    if (!this.hasSchema()) return [];
    return this.sql
      .exec<DeviceRow>(
        "SELECT id, kind, label, created_at, last_seen_at FROM devices ORDER BY created_at, id",
      )
      .toArray()
      .map(toDevice);
  }

  /**
   * Deletes the device and its token. The last device takes the user with it,
   * watches enrolled but not claimed included: every row of this object is
   * deleted, and the ids of its trips are returned, for the caller to delete
   * their objects. `null` when there is no such device; an empty list when
   * the user goes on.
   */
  async revokeDevice(deviceId: string): Promise<string[] | null> {
    if (!this.hasSchema()) return null;
    const ended = this.ctx.storage.transactionSync(() => {
      if (!this.findDevice(deviceId)) return null;
      this.deleteTokens(deviceId);
      this.sql.exec("DELETE FROM devices WHERE id = ?", deviceId);
      const left = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM devices").one().n;
      if (left > 0) return false;
      // The last device: no watch enrolled by it may still be claimed.
      this.sql.exec("DELETE FROM enrollments");
      return true;
    });
    if (ended === null) return null;
    if (!ended) return [];
    const trips = this.sql
      .exec<{ id: string }>("SELECT id FROM trips")
      .toArray()
      .map((row) => row.id);
    this.schemaReady = false;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return trips;
  }

  private currentGen(): number {
    return (
      this.sql.exec<{ gen: number }>("SELECT gen FROM activation WHERE id = 1").toArray()[0]?.gen ??
      0
    );
  }

  /** Raises the activation generation, and returns it. */
  private nextGen(): number {
    const gen = this.currentGen() + 1;
    this.sql.exec(
      "INSERT INTO activation (id, gen) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET gen = excluded.gen",
      gen,
    );
    return gen;
  }

  /** Leaves no trip active; the one that was, if any. */
  private clearActive(): string | null {
    const row = this.sql
      .exec<{ id: string }>("SELECT id FROM trips WHERE active = 1")
      .toArray()[0];
    if (row) this.sql.exec("UPDATE trips SET active = 0 WHERE active = 1");
    return row?.id ?? null;
  }

  /** Drops the listings kept past their trip's latest end; their objects end themselves. */
  private pruneTrips(now: number): void {
    this.sql.exec("DELETE FROM trips WHERE keep_until <= ?", now);
  }

  private findTrip(tripId: string): TripRow | undefined {
    return this.sql
      .exec<TripRow>(`SELECT ${TRIP_COLUMNS} FROM trips WHERE id = ?`, tripId)
      .toArray()[0];
  }

  private insertDevice(device: NewDevice, now: number): void {
    this.sql.exec(
      "INSERT INTO devices (id, kind, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, NULL)",
      device.deviceId,
      device.kind,
      device.label,
      now,
    );
  }

  private insertEnrollment(watch: Enrollment, now: number): void {
    this.sql.exec("DELETE FROM enrollments WHERE expires_at <= ?", now);
    this.sql.exec(
      "INSERT INTO enrollments (device_id, kind, label, expires_at) VALUES (?, ?, ?, ?)",
      watch.deviceId,
      watch.kind,
      watch.label,
      watch.expiresAt,
    );
  }

  private insertToken(deviceId: string, tokenHash: string, now: number): void {
    this.sql.exec(
      "INSERT INTO tokens (hash, device_id, created_at) VALUES (?, ?, ?)",
      tokenHash,
      deviceId,
      now,
    );
  }

  private findDevice(deviceId: string): DeviceRow | undefined {
    return this.sql
      .exec<DeviceRow>(
        "SELECT id, kind, label, created_at, last_seen_at FROM devices WHERE id = ?",
        deviceId,
      )
      .toArray()[0];
  }

  private deleteTokens(deviceId: string): void {
    this.sql.exec(
      "DELETE FROM rate_limits WHERE key IN (SELECT 'token:' || hash FROM tokens WHERE device_id = ?)",
      deviceId,
    );
    this.sql.exec("DELETE FROM tokens WHERE device_id = ?", deviceId);
  }
}
