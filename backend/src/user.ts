import { DurableObject } from "cloudflare:workers";
import { LAST_SEEN_RESOLUTION_MS, TOKEN_LIMIT } from "./config";
import type { Device, DeviceKind } from "./devices";
import { hit, RATE_LIMITS_SCHEMA } from "./limiter";

/**
 * One user: the devices paired together, each with the hash of its token.
 * There are no accounts; a user is created by the first pairing that names
 * none and deleted, storage and all, when its last device is revoked.
 *
 * The tables are created on the first device, never on a lookup, so a token
 * naming a user that does not exist leaves nothing behind.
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

export interface NewToken {
  deviceId: string;
  kind: DeviceKind;
  label: string;
  tokenHash: string;
  now: number;
  /** Whether the device may be created; when false, only an existing device's token is replaced. */
  mayCreate: boolean;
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
   * Gives the device a new token, replacing any it had. Creates the device
   * first when `mayCreate`; otherwise answers `null` for a device not here.
   */
  issueToken(input: NewToken): Device | null {
    if (!this.hasSchema()) {
      if (!input.mayCreate) return null;
      for (const statement of SCHEMA) this.sql.exec(statement);
      this.schemaReady = true;
    }
    return this.ctx.storage.transactionSync(() => {
      let row = this.findDevice(input.deviceId);
      if (!row) {
        if (!input.mayCreate) return null;
        this.sql.exec(
          "INSERT INTO devices (id, kind, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, NULL)",
          input.deviceId,
          input.kind,
          input.label,
          input.now,
        );
        row = this.findDevice(input.deviceId);
        if (!row) throw new Error("device not stored");
      }
      this.deleteTokens(input.deviceId);
      this.sql.exec(
        "INSERT INTO tokens (hash, device_id, created_at) VALUES (?, ?, ?)",
        input.tokenHash,
        input.deviceId,
        input.now,
      );
      return toDevice(row);
    });
  }

  /**
   * The device a token belongs to, counted against its rate limit, with its
   * `lastSeenAt` brought up to date.
   */
  authorize(tokenHash: string, now: number): Authorization {
    if (!this.hasSchema()) return { status: "unauthorized" };
    const row = this.sql
      .exec<DeviceRow>(
        `SELECT d.id, d.kind, d.label, d.created_at, d.last_seen_at
         FROM tokens t JOIN devices d ON d.id = t.device_id WHERE t.hash = ?`,
        tokenHash,
      )
      .toArray()[0];
    if (!row) return { status: "unauthorized" };
    const verdict = hit(this.sql, `token:${tokenHash}`, TOKEN_LIMIT, now);
    if (!verdict.allowed) {
      return { status: "rate-limited", retryAfterSeconds: verdict.retryAfterSeconds };
    }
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
   * Deletes the device and its token. The last device takes the user with it:
   * every row of this object is deleted. False when there is no such device.
   */
  async revokeDevice(deviceId: string): Promise<boolean> {
    if (!this.hasSchema()) return false;
    const remaining = this.ctx.storage.transactionSync(() => {
      if (!this.findDevice(deviceId)) return null;
      this.deleteTokens(deviceId);
      this.sql.exec("DELETE FROM devices WHERE id = ?", deviceId);
      return this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM devices").one().n;
    });
    if (remaining === null) return false;
    if (remaining === 0) {
      await this.ctx.storage.deleteAll();
      this.schemaReady = false;
    }
    return true;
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
