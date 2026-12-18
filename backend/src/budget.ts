import { DurableObject } from "cloudflare:workers";
import { OJP_BUDGET } from "./config";

/**
 * The backend-wide budget of calls to OJP (docs/architecture.md, *The caching rule*, 3): one
 * object for the whole backend, asked before every call, which counts the calls made over a
 * rolling minute and a rolling 24 hours. A kind of call is allowed while both counts are below
 * its share of the key's limits (`OJP_BUDGET`), so planning keeps room that refreshes cannot take.
 *
 * The minute counts each call; the day counts them by the minute, 1,441 buckets, so a call is
 * dropped from the day's count only once it is more than 24 hours old: never laxer than the day.
 * The day's total is kept beside the buckets, so a call reads a few rows, not 1,441: rows read
 * are billed, and Free allows 5 million a day.
 */
export type CallKind = keyof typeof OJP_BUDGET.share;

export type BudgetVerdict = { allowed: true } | { allowed: false; retryAfterSeconds: number };

const MINUTE = 60_000;
const DAY_BUCKETS = 24 * 60 + 1;

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS recent (at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS recent_at ON recent (at)",
  "CREATE TABLE IF NOT EXISTS daily (minute INTEGER PRIMARY KEY, count INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS total (id INTEGER PRIMARY KEY CHECK (id = 1), day INTEGER NOT NULL)",
  "INSERT OR IGNORE INTO total (id, day) VALUES (1, 0)",
];

export class Budget extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    for (const statement of SCHEMA) this.ctx.storage.sql.exec(statement);
  }

  private get sql(): SqlStorage {
    return this.ctx.storage.sql;
  }

  /** Counts one call of `kind` if the budget allows it; a refused call is not counted. */
  take(kind: CallKind): BudgetVerdict {
    const now = Date.now();
    const minute = Math.floor(now / MINUTE);
    const share = OJP_BUDGET.share[kind];
    const perMinute = Math.floor(OJP_BUDGET.perMinute * share);
    const perDay = Math.floor(OJP_BUDGET.perDay * share);
    this.sql.exec("DELETE FROM recent WHERE at <= ?", now - MINUTE);
    const expired = this.sql
      .exec<{ n: number | null }>(
        "SELECT sum(count) AS n FROM daily WHERE minute <= ?",
        minute - DAY_BUCKETS,
      )
      .one().n;
    if (expired !== null) {
      this.sql.exec("DELETE FROM daily WHERE minute <= ?", minute - DAY_BUCKETS);
      this.sql.exec("UPDATE total SET day = day - ? WHERE id = 1", expired);
    }
    const wait = Math.max(this.minuteWait(perMinute, now), this.dayWait(perDay, now));
    if (wait > 0) return refuse(wait);
    this.sql.exec("INSERT INTO recent (at) VALUES (?)", now);
    this.sql.exec(
      `INSERT INTO daily (minute, count) VALUES (?, 1)
       ON CONFLICT (minute) DO UPDATE SET count = count + 1`,
      minute,
    );
    this.sql.exec("UPDATE total SET day = day + 1 WHERE id = 1");
    return { allowed: true };
  }

  /** How long until the minute has room for one more call under `perMinute`; 0 when it has. */
  private minuteWait(perMinute: number, now: number): number {
    const inMinute = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM recent").one().n;
    if (inMinute < perMinute) return 0;
    // The call that frees the minute is the oldest one whose leaving takes the count below.
    const freeing = this.sql
      .exec<{ at: number }>("SELECT at FROM recent ORDER BY at LIMIT 1 OFFSET ?", inMinute - perMinute)
      .one().at;
    return freeing + MINUTE - now;
  }

  /**
   * How long until the day has room for one more call under `perDay`; 0 when it has. The oldest
   * minutes leave first, as many as it takes to bring the count below.
   */
  private dayWait(perDay: number, now: number): number {
    const day = this.sql.exec<{ day: number }>("SELECT day FROM total WHERE id = 1").one().day;
    let excess = day - perDay + 1;
    if (excess <= 0) return 0;
    // Only when the day is full: read the buckets, oldest first, until enough have left.
    const buckets = this.sql
      .exec<{ minute: number; count: number }>("SELECT minute, count FROM daily ORDER BY minute")
      .toArray();
    for (const bucket of buckets) {
      excess -= bucket.count;
      if (excess <= 0) return (bucket.minute + DAY_BUCKETS) * MINUTE - now;
    }
    // The newest bucket leaves last; it is never reached while `perDay` is above 0.
    return DAY_BUCKETS * MINUTE;
  }
}

function refuse(waitMs: number): BudgetVerdict {
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
}

/** The one `Budget` object. */
export function budget(env: Env): DurableObjectStub<Budget> {
  return env.BUDGET.get(env.BUDGET.idFromName("ojp"));
}
