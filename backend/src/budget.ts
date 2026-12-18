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
 */
export type CallKind = keyof typeof OJP_BUDGET.share;

export type BudgetVerdict = { allowed: true } | { allowed: false; retryAfterSeconds: number };

const MINUTE = 60_000;
const DAY_BUCKETS = 24 * 60 + 1;

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS recent (at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS recent_at ON recent (at)",
  "CREATE TABLE IF NOT EXISTS daily (minute INTEGER PRIMARY KEY, count INTEGER NOT NULL)",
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
    this.sql.exec("DELETE FROM daily WHERE minute <= ?", minute - DAY_BUCKETS);
    const inMinute = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM recent").one().n;
    if (inMinute >= perMinute) {
      // The call that frees the minute is the oldest one in it that takes the count below.
      const freeing = this.sql
        .exec<{ at: number }>(
          "SELECT at FROM recent ORDER BY at LIMIT 1 OFFSET ?",
          inMinute - perMinute,
        )
        .one().at;
      return refuse(freeing + MINUTE - now);
    }
    const inDay = this.sql
      .exec<{ n: number | null }>("SELECT sum(count) AS n FROM daily")
      .one().n ?? 0;
    if (inDay >= perDay) {
      const oldest = this.sql
        .exec<{ minute: number }>("SELECT min(minute) AS minute FROM daily")
        .one().minute;
      return refuse((oldest + DAY_BUCKETS) * MINUTE - now);
    }
    this.sql.exec("INSERT INTO recent (at) VALUES (?)", now);
    this.sql.exec(
      `INSERT INTO daily (minute, count) VALUES (?, 1)
       ON CONFLICT (minute) DO UPDATE SET count = count + 1`,
      minute,
    );
    return { allowed: true };
  }
}

function refuse(waitMs: number): BudgetVerdict {
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
}

/** The one `Budget` object. */
export function budget(env: Env): DurableObjectStub<Budget> {
  return env.BUDGET.get(env.BUDGET.idFromName("ojp"));
}
