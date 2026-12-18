import { DurableObject } from "cloudflare:workers";
import { LAST_SEEN_RESOLUTION_MS, type Limit, TOKEN_LIMIT } from "./config";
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
  | { status: "ok"; device: Device }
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
      for (const statement of SCHEMA) this.sql.exec(statement);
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
    return { status: "ok", device: toDevice(row) };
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
   * deleted. False when there is no such device.
   */
  async revokeDevice(deviceId: string): Promise<boolean> {
    if (!this.hasSchema()) return false;
    const remaining = this.ctx.storage.transactionSync(() => {
      if (!this.findDevice(deviceId)) return null;
      this.deleteTokens(deviceId);
      this.sql.exec("DELETE FROM devices WHERE id = ?", deviceId);
      const left = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM devices").one().n;
      // The last device: no watch enrolled by it may still be claimed.
      if (left === 0) this.sql.exec("DELETE FROM enrollments");
      return left;
    });
    if (remaining === null) return false;
    if (remaining === 0) {
      this.schemaReady = false;
      await this.ctx.storage.deleteAll();
    }
    return true;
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
