import { env } from "cloudflare:workers";
import { reset, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { budget } from "../src/budget";
import { OJP_BUDGET } from "../src/config";
import { call, pairNewUser } from "./helpers";
import { answerOjp, sent, xmlResponse } from "./ojp";

// The backend-wide budget of calls to OJP (docs/architecture.md, *The caching rule*, 3).

const NOW = Date.parse("2037-03-12T06:31:00Z");
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await reset();
});

function share(kind: keyof typeof OJP_BUDGET.share, per: "perMinute" | "perDay"): number {
  return Math.floor(OJP_BUDGET[per] * OJP_BUDGET.share[kind]);
}

describe("Budget", () => {
  it("keeps the key's minute for planning: refreshes stop at their share", async () => {
    const stub = budget(env);
    for (let i = 0; i < share("routine", "perMinute"); i++) {
      expect(await stub.take("routine")).toEqual({ allowed: true });
    }
    expect((await stub.take("routine")).allowed).toBe(false);
    for (let i = share("routine", "perMinute"); i < share("urgent", "perMinute"); i++) {
      expect((await stub.take("urgent")).allowed).toBe(true);
    }
    expect((await stub.take("urgent")).allowed).toBe(false);
    for (let i = share("urgent", "perMinute"); i < OJP_BUDGET.perMinute; i++) {
      expect((await stub.take("plan")).allowed).toBe(true);
    }
    expect(await stub.take("plan")).toEqual({ allowed: false, retryAfterSeconds: 60 });
  });

  it("counts over a rolling minute", async () => {
    const stub = budget(env);
    for (let i = 0; i < OJP_BUDGET.perMinute; i++) {
      vi.setSystemTime(NOW + i * 1000);
      await stub.take("plan");
    }
    // The first call leaves the minute at NOW + 60 s, the second a second later.
    vi.setSystemTime(NOW + 59_500);
    expect(await stub.take("plan")).toEqual({ allowed: false, retryAfterSeconds: 1 });
    vi.setSystemTime(NOW + MINUTE);
    expect((await stub.take("plan")).allowed).toBe(true);
    expect((await stub.take("plan")).allowed).toBe(false);
  });

  it("counts over a rolling 24 hours, and never laxer", async () => {
    const stub = budget(env);
    const minute = Math.floor(NOW / MINUTE);
    // A day's calls made 23 hours and 59 minutes ago, less one.
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO daily (minute, count) VALUES (?, ?)",
        minute - 1439,
        OJP_BUDGET.perDay - 1,
      );
    });
    expect((await stub.take("routine")).allowed).toBe(false);
    expect((await stub.take("plan")).allowed).toBe(true);
    const refused = await stub.take("plan");
    expect(refused).toEqual({ allowed: false, retryAfterSeconds: 2 * 60 });
    vi.setSystemTime((minute + 2) * MINUTE);
    expect((await stub.take("plan")).allowed).toBe(true);
  });

  it("refuses a search with 503 when planning has spent the key's minute", async () => {
    const { companion } = await pairNewUser();
    for (let i = 0; i < OJP_BUDGET.perMinute; i++) await budget(env).take("plan");
    answerOjp(() => xmlResponse("<OJP/>"));
    for (const [path, body] of [
      ["/api/stops/search", { query: "Lindenau" }],
      ["/api/trips/search", { from: "sample:1101", to: "sample:1105" }],
    ] as const) {
      const response = await call(path, { token: companion.token, body });
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("60");
    }
    expect(sent).toHaveLength(0);
  });
});
