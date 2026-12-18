import { DurableObject } from "cloudflare:workers";
import {
  CLAIM_WINDOW_MS,
  CODE_TTL_MS,
  MAX_LIVE_PAIRINGS,
  PAIRING_CLAIM_LIMIT,
  PAIRING_CREATE_LIMIT,
  PAIRING_REDEEM_FAILURE_LIMIT,
  PAIRING_REDEEM_LIMIT,
} from "./config";
import type { WatchKind } from "./devices";
import { hit, peek, purge, RATE_LIMITS_SCHEMA } from "./limiter";
import { generateCode, randomId, sha256 } from "./secrets";

/**
 * The pairings in flight, in one object so a code is unique, used once and
 * counted exactly (docs/api.md, *Pairing*). A pairing lives `CODE_TTL_MS`
 * until it is redeemed, then `CLAIM_WINDOW_MS` for the watch to claim its
 * token; an alarm deletes it after that. Client addresses are kept only as
 * salted hashes, and only for a rate limit's window.
 */
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS pairings (
    code TEXT PRIMARY KEY,
    claim_hash TEXT NOT NULL UNIQUE,
    device_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    user_id TEXT,
    companion_label TEXT,
    redeemed_at INTEGER,
    enrolled_at INTEGER
  )`,
  "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  RATE_LIMITS_SCHEMA,
];

/** The rate-limit key of all wrong codes, from every address. */
const REDEEM_FAILURES = "redeem-failures";

interface PairingRow extends Record<string, SqlStorageValue> {
  device_id: string;
  kind: string;
  label: string;
  expires_at: number;
  user_id: string | null;
  companion_label: string | null;
  redeemed_at: number | null;
  enrolled_at: number | null;
}

interface RateLimited {
  status: "rate-limited";
  retryAfterSeconds: number;
}

export type CreateResult =
  { status: "created"; code: string; expiresAt: number } | RateLimited | { status: "busy" };

export type RedeemResult =
  | {
      status: "redeemed";
      deviceId: string;
      kind: WatchKind;
      label: string;
      /** The end of the claim window. */
      expiresAt: number;
    }
  | RateLimited
  | { status: "not-found" };

export type ClaimResult =
  | { status: "pending"; expiresAt: number }
  | {
      status: "redeemed";
      userId: string;
      deviceId: string;
      kind: WatchKind;
      label: string;
      /** The label of the companion that redeemed the code, for the watch to show. */
      companionLabel: string;
      /** Whether the user's object has the watch enrolled; until then a claim is pending. */
      enrolled: boolean;
      /** The end of the claim window. */
      expiresAt: number;
    }
  | RateLimited
  | { status: "not-found" };

export interface NewPairing {
  claimHash: string;
  deviceId: string;
  kind: WatchKind;
  label: string;
  ip: string;
}

export class Pairings extends DurableObject<Env> {
  private readonly salt: string;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    for (const statement of SCHEMA) this.sql.exec(statement);
    const stored = this.sql
      .exec<{ value: string }>("SELECT value FROM meta WHERE key = 'salt'")
      .toArray()[0];
    if (stored) {
      this.salt = stored.value;
    } else {
      this.salt = randomId(32);
      this.sql.exec("INSERT INTO meta (key, value) VALUES ('salt', ?)", this.salt);
    }
  }

  private get sql(): SqlStorage {
    return this.ctx.storage.sql;
  }

  /** A new code for a watch, unique among the codes in flight. */
  async create(input: NewPairing): Promise<CreateResult> {
    const address = await this.addressKey(input.ip);
    const now = Date.now();
    const result = this.ctx.storage.transactionSync((): CreateResult => {
      this.deleteExpired(now);
      // Checked before it counts, so a request refused as busy costs nothing.
      const key = `create:${address}`;
      const verdict = peek(this.sql, key, PAIRING_CREATE_LIMIT, now);
      if (!verdict.allowed)
        return { status: "rate-limited", retryAfterSeconds: verdict.retryAfterSeconds };
      const live = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM pairings").one().n;
      if (live >= MAX_LIVE_PAIRINGS) return { status: "busy" };
      hit(this.sql, key, PAIRING_CREATE_LIMIT, now);
      let code = generateCode();
      while (this.sql.exec("SELECT 1 FROM pairings WHERE code = ?", code).toArray().length > 0) {
        code = generateCode();
      }
      const expiresAt = now + CODE_TTL_MS;
      this.sql.exec(
        `INSERT INTO pairings (code, claim_hash, device_id, kind, label, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        code,
        input.claimHash,
        input.deviceId,
        input.kind,
        input.label,
        expiresAt,
      );
      return { status: "created", code, expiresAt };
    });
    await this.scheduleCleanup();
    return result;
  }

  /**
   * Binds a live, unredeemed code to `userId`, once. Every attempt counts
   * against the address's limit, and a wrong code against everyone's.
   */
  async redeem(
    code: string,
    userId: string,
    companionLabel: string,
    ip: string,
  ): Promise<RedeemResult> {
    const address = await this.addressKey(ip);
    const now = Date.now();
    const result = this.ctx.storage.transactionSync((): RedeemResult => {
      // Both limits are checked before either counts, so a refused attempt costs nothing.
      const key = `redeem:${address}`;
      for (const [limitKey, limit] of [
        [key, PAIRING_REDEEM_LIMIT],
        [REDEEM_FAILURES, PAIRING_REDEEM_FAILURE_LIMIT],
      ] as const) {
        const verdict = peek(this.sql, limitKey, limit, now);
        if (!verdict.allowed) {
          return { status: "rate-limited", retryAfterSeconds: verdict.retryAfterSeconds };
        }
      }
      hit(this.sql, key, PAIRING_REDEEM_LIMIT, now);
      const row = this.sql
        .exec<PairingRow>(
          "SELECT * FROM pairings WHERE code = ? AND redeemed_at IS NULL AND expires_at > ?",
          code,
          now,
        )
        .toArray()[0];
      if (!row) {
        hit(this.sql, REDEEM_FAILURES, PAIRING_REDEEM_FAILURE_LIMIT, now);
        return { status: "not-found" };
      }
      const expiresAt = now + CLAIM_WINDOW_MS;
      this.sql.exec(
        `UPDATE pairings SET user_id = ?, companion_label = ?, redeemed_at = ?, expires_at = ?
         WHERE code = ?`,
        userId,
        companionLabel,
        now,
        expiresAt,
        code,
      );
      return {
        status: "redeemed",
        deviceId: row.device_id,
        kind: row.kind as WatchKind,
        label: row.label,
        expiresAt,
      };
    });
    await this.scheduleCleanup();
    return result;
  }

  /**
   * What the watch holding the claim secret gets: still pending, or the user
   * its device joins. Claims may repeat until the pairing ends, so a response
   * lost on the way to the watch can be asked for again.
   */
  async claim(claimHash: string, ip: string): Promise<ClaimResult> {
    const address = await this.addressKey(ip);
    const now = Date.now();
    const result = this.ctx.storage.transactionSync((): ClaimResult => {
      const verdict = hit(this.sql, `claim:${address}`, PAIRING_CLAIM_LIMIT, now);
      if (!verdict.allowed)
        return { status: "rate-limited", retryAfterSeconds: verdict.retryAfterSeconds };
      const row = this.sql
        .exec<PairingRow>(
          "SELECT * FROM pairings WHERE claim_hash = ? AND expires_at > ?",
          claimHash,
          now,
        )
        .toArray()[0];
      if (!row) return { status: "not-found" };
      if (row.redeemed_at === null || row.user_id === null) {
        return { status: "pending", expiresAt: row.expires_at };
      }
      return {
        status: "redeemed",
        userId: row.user_id,
        deviceId: row.device_id,
        kind: row.kind as WatchKind,
        label: row.label,
        companionLabel: row.companion_label ?? "",
        enrolled: row.enrolled_at !== null,
        expiresAt: row.expires_at,
      };
    });
    // A poll leaves a counter behind even when it finds nothing.
    await this.scheduleCleanup();
    return result;
  }

  /** Marks a redeemed code's watch as enrolled in its user's object. */
  confirm(code: string): void {
    this.sql.exec(
      "UPDATE pairings SET enrolled_at = ? WHERE code = ? AND redeemed_at IS NOT NULL",
      Date.now(),
      code,
    );
  }

  /**
   * Gives back a code whose watch could not be enrolled, so it can be redeemed
   * again until the end of the window its redemption opened.
   */
  release(code: string): void {
    this.sql.exec(
      `UPDATE pairings SET user_id = NULL, companion_label = NULL, redeemed_at = NULL
       WHERE code = ? AND enrolled_at IS NULL`,
      code,
    );
  }

  override async alarm(): Promise<void> {
    this.deleteExpired(Date.now());
    await this.scheduleCleanup();
  }

  private deleteExpired(now: number): void {
    this.sql.exec("DELETE FROM pairings WHERE expires_at <= ?", now);
    purge(this.sql, now);
  }

  /**
   * Makes the alarm fire when the next pairing or counter ends, or clears it
   * when nothing is left. An alarm already set earlier is left alone: it
   * reschedules itself when it fires.
   */
  private async scheduleCleanup(): Promise<void> {
    const next = this.sql
      .exec<{ at: number | null }>(
        `SELECT min(at) AS at FROM (
           SELECT min(expires_at) AS at FROM pairings
           UNION ALL SELECT min(window_end) AS at FROM rate_limits)`,
      )
      .one().at;
    const current = await this.ctx.storage.getAlarm();
    if (next === null) {
      if (current !== null) await this.ctx.storage.deleteAlarm();
    } else if (current === null || current > next) {
      await this.ctx.storage.setAlarm(next);
    }
  }

  private addressKey(ip: string): Promise<string> {
    return sha256(`${this.salt}|${ip}`);
  }
}
