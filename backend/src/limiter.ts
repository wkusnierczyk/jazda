import type { Limit } from "./config";

/**
 * Fixed-window counters in a Durable Object's SQLite storage. They count
 * exactly, as one object sees every request for its keys, unlike the Workers
 * rate limiting binding, whose counts are approximate and per location.
 * Callers keep the read and the write in one synchronous stretch, so no other
 * request is let in between.
 */

export type Verdict = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export const RATE_LIMITS_SCHEMA = `CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_end INTEGER NOT NULL,
  count INTEGER NOT NULL
)`;

interface Row extends Record<string, SqlStorageValue> {
  window_end: number;
  count: number;
}

function current(sql: SqlStorage, key: string, now: number): Row | null {
  const row = sql
    .exec<Row>("SELECT window_end, count FROM rate_limits WHERE key = ?", key)
    .toArray()[0];
  return row && row.window_end > now ? row : null;
}

function refusal(row: Row, now: number): Verdict {
  return {
    allowed: false,
    retryAfterSeconds: Math.max(1, Math.ceil((row.window_end - now) / 1000)),
  };
}

/** Whether one more request under `key` would be allowed, without counting it. */
export function peek(sql: SqlStorage, key: string, limit: Limit, now: number): Verdict {
  const row = current(sql, key, now);
  return row && row.count >= limit.requests ? refusal(row, now) : { allowed: true };
}

/** Counts one request under `key` if it is allowed; a refused one is not counted. */
export function hit(sql: SqlStorage, key: string, limit: Limit, now: number): Verdict {
  const row = current(sql, key, now);
  if (!row) {
    sql.exec(
      `INSERT INTO rate_limits (key, window_end, count) VALUES (?, ?, 1)
       ON CONFLICT (key) DO UPDATE SET window_end = excluded.window_end, count = 1`,
      key,
      now + limit.windowMs,
    );
    return { allowed: true };
  }
  if (row.count >= limit.requests) return refusal(row, now);
  sql.exec("UPDATE rate_limits SET count = count + 1 WHERE key = ?", key);
  return { allowed: true };
}

/** Deletes the counters whose window has ended. */
export function purge(sql: SqlStorage, now: number): void {
  sql.exec("DELETE FROM rate_limits WHERE window_end <= ?", now);
}
