import { env } from "cloudflare:workers";
import { reset, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import type { Limit } from "../src/config";
import { hit, peek, purge } from "../src/limiter";

// The counters run in a Durable Object's SQLite; any object with the table
// will do, so these use a `Pairings` of their own.
function withSql(test: (sql: SqlStorage) => void): Promise<void> {
  const stub = env.PAIRINGS.get(env.PAIRINGS.idFromName("limiter-test"));
  return runInDurableObject(stub, (_instance, state) => {
    test(state.storage.sql);
  });
}

afterEach(async () => {
  await reset();
});

const limit: Limit = { requests: 3, windowMs: 10_000 };
const t0 = 1_000_000;

describe("hit", () => {
  it("allows up to the limit in a window, then refuses with the time left", () =>
    withSql((sql) => {
      for (let i = 0; i < 3; i++) expect(hit(sql, "a", limit, t0 + i)).toEqual({ allowed: true });
      expect(hit(sql, "a", limit, t0 + 2500)).toEqual({ allowed: false, retryAfterSeconds: 8 });
      expect(hit(sql, "a", limit, t0 + 9999)).toEqual({ allowed: false, retryAfterSeconds: 1 });
    }));

  it("starts a new window when the last one ends", () =>
    withSql((sql) => {
      for (let i = 0; i < 3; i++) hit(sql, "a", limit, t0);
      expect(hit(sql, "a", limit, t0 + 10_000)).toEqual({ allowed: true });
      expect(hit(sql, "a", limit, t0 + 10_001)).toEqual({ allowed: true });
      expect(hit(sql, "a", limit, t0 + 10_002)).toEqual({ allowed: true });
      expect(hit(sql, "a", limit, t0 + 10_003).allowed).toBe(false);
    }));

  it("does not count refused requests", () =>
    withSql((sql) => {
      for (let i = 0; i < 10; i++) hit(sql, "a", limit, t0);
      const row = sql
        .exec<{ count: number }>("SELECT count FROM rate_limits WHERE key = 'a'")
        .one();
      expect(row.count).toBe(3);
    }));

  it("keeps keys apart", () =>
    withSql((sql) => {
      for (let i = 0; i < 3; i++) hit(sql, "a", limit, t0);
      expect(hit(sql, "b", limit, t0)).toEqual({ allowed: true });
    }));
});

describe("peek", () => {
  it("tells without counting", () =>
    withSql((sql) => {
      for (let i = 0; i < 5; i++) expect(peek(sql, "a", limit, t0)).toEqual({ allowed: true });
      for (let i = 0; i < 3; i++) hit(sql, "a", limit, t0);
      expect(peek(sql, "a", limit, t0)).toEqual({ allowed: false, retryAfterSeconds: 10 });
      expect(peek(sql, "a", limit, t0 + 10_000)).toEqual({ allowed: true });
    }));
});

describe("purge", () => {
  it("deletes the counters whose window has ended", () =>
    withSql((sql) => {
      hit(sql, "old", limit, t0);
      hit(sql, "new", limit, t0 + 5000);
      purge(sql, t0 + 10_000);
      const keys = sql.exec<{ key: string }>("SELECT key FROM rate_limits").toArray();
      expect(keys).toEqual([{ key: "new" }]);
    }));
});
