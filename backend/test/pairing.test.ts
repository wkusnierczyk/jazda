import { env, exports } from "cloudflare:workers";
import { reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLAIM_WINDOW_MS,
  CODE_TTL_MS,
  MAX_LIVE_PAIRINGS,
  PAIRING_CREATE_LIMIT,
  PAIRING_REDEEM_FAILURE_LIMIT,
  PAIRING_REDEEM_LIMIT,
} from "../src/config";
import type { Pairings } from "../src/pairings";
import { User } from "../src/user";
import { randomId, sha256 } from "../src/secrets";
import {
  base,
  call,
  claim,
  postRaw,
  type Claimed,
  createPairing,
  freshAddress,
  listDevices,
  type NewPairing,
  pairNewUser,
  redeem,
  type Redeemed,
} from "./helpers";

const start = new Date("2026-03-02T07:30:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
});

afterEach(async () => {
  vi.useRealTimers();
  await reset();
});

function pairingsObject(): DurableObjectStub<Pairings> {
  return env.PAIRINGS.get(env.PAIRINGS.idFromName("pairings"));
}

describe("POST /api/pairings", () => {
  it("gives the watch a code, a claim secret and the code's expiry", async () => {
    const pairing = await createPairing();
    expect(pairing.code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/);
    expect(pairing.claimSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pairing.expiresAt).toBe(new Date(start.getTime() + CODE_TTL_MS).toISOString());
    expect(pairing.pollSeconds).toBe(5);
  });

  it("gives a different code each time", async () => {
    const address = freshAddress();
    const codes = new Set<string>();
    for (let i = 0; i < PAIRING_CREATE_LIMIT.requests; i++) {
      codes.add((await createPairing(address)).code);
    }
    expect(codes.size).toBe(PAIRING_CREATE_LIMIT.requests);
  });

  it("pairs only the watch app", async () => {
    for (const body of [{}, { kind: "web-app" }, { kind: "watch-face" }]) {
      const response = await call("/api/pairings", { body });
      expect(response.status).toBe(400);
    }
  });

  it("refuses a label that is empty, too long or not printable", async () => {
    for (const label of [
      "Sample\u2028watch",
      "Sample\ud800watch",
      "Sample\ue000watch",
      "  ",
      "x".repeat(41),
      "Sample\nwatch",
      "Sample\u202ewatch",
      "Sample\u200bwatch",
      7,
    ]) {
      const response = await call("/api/pairings", { body: { kind: "watch-app", label } });
      expect(response.status).toBe(400);
    }
  });

  it("refuses a body that is not a JSON object, or too large", async () => {
    const address = freshAddress();
    const notJson = await postRaw("/api/pairings", "not json", address);
    expect(notJson.status).toBe(400);
    const array = await postRaw("/api/pairings", "[]", address);
    expect(array.status).toBe(400);
    const large = await postRaw(
      "/api/pairings",
      JSON.stringify({ kind: "watch-app", label: "x".repeat(2000) }),
      address,
    );
    expect(large.status).toBe(413);
  });

  it("stops reading a streamed body without a length as soon as it is too large", async () => {
    let pulled = 0;
    const chunk = new TextEncoder().encode(" ".repeat(512));
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        // Endless unless the reader gives up.
        controller.enqueue(chunk);
      },
    });
    const response = await exports.default.fetch(`${base}/api/pairings`, {
      method: "POST",
      headers: { "cf-connecting-ip": freshAddress() },
      body,
    });
    expect(response.status).toBe(413);
    expect(pulled).toBeLessThan(10);
  });

  it("takes the time when the request is acted on, not when it arrived", async () => {
    let finish: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"kind": "watch-app"'));
        finish = () => {
          controller.enqueue(new TextEncoder().encode("}"));
          controller.close();
        };
      },
    });
    const response = exports.default.fetch(`${base}/api/pairings`, {
      method: "POST",
      headers: { "cf-connecting-ip": freshAddress() },
      body,
    });
    const later = start.getTime() + 20 * 60_000;
    vi.setSystemTime(later);
    finish();
    const created: NewPairing = await (await response).json();
    expect(created.expiresAt).toBe(new Date(later + CODE_TTL_MS).toISOString());
  });

  it("is rate-limited per address", async () => {
    const address = freshAddress();
    for (let i = 0; i < PAIRING_CREATE_LIMIT.requests; i++) await createPairing(address);
    const refused = await call("/api/pairings", { body: { kind: "watch-app" }, address });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBe(PAIRING_CREATE_LIMIT.windowMs / 1000);
    // Another address is not held up.
    await createPairing();
    // The window ends.
    vi.setSystemTime(start.getTime() + PAIRING_CREATE_LIMIT.windowMs);
    await createPairing(address);
  });

  it("counts the addresses of one IPv6 /64 together", async () => {
    for (let i = 0; i < PAIRING_CREATE_LIMIT.requests; i++) {
      await createPairing(`2001:db8:5:6::${String(i + 1)}`);
    }
    const refused = await call("/api/pairings", {
      body: { kind: "watch-app" },
      address: "2001:db8:5:6:ffff::1",
    });
    expect(refused.status).toBe(429);
    await createPairing("2001:db8:5:7::1");
  });

  it("refuses a code while too many are in flight, without using up the address's allowance", async () => {
    await runInDurableObject(pairingsObject(), async (instance) => {
      for (let i = 0; i < MAX_LIVE_PAIRINGS; i++) {
        const created = await instance.create({
          claimHash: String(i),
          deviceId: randomId(16),
          kind: "watch-app",
          label: "Sample watch",
          ip: `203.0.113.${String(i % 250)}/${String(i)}`,
        });
        expect(created.status).toBe("created");
      }
    });
    const address = freshAddress();
    for (let i = 0; i < PAIRING_CREATE_LIMIT.requests + 2; i++) {
      const busy = await call("/api/pairings", { body: { kind: "watch-app" }, address });
      expect(busy.status).toBe(503);
      expect(busy.headers.get("retry-after")).toBe("60");
    }
    vi.setSystemTime(start.getTime() + CODE_TTL_MS);
    await createPairing(address);
  });

  it("answers only POST", async () => {
    const response = await call("/api/pairings");
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });
});

describe("the claim flow", () => {
  it("is pending until the companion redeems the code", async () => {
    const pairing = await createPairing();
    const response = await claim(pairing.claimSecret);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "pending",
      expiresAt: pairing.expiresAt,
      pollSeconds: 5,
    });
  });

  it("gives the companion its own token and the watch another, each only to its holder", async () => {
    const pairing = await createPairing();
    const redeemed = await redeem(pairing.code);
    expect(redeemed.status).toBe(201);
    const companion: Redeemed = await redeemed.json();
    expect(companion.watch).toMatchObject({ kind: "watch-app", label: "Sample watch" });
    expect(companion.watch.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(companion.device).toMatchObject({ kind: "web-app", label: "Sample laptop" });
    expect(companion.token).toMatch(/^jz1\./);

    vi.setSystemTime(start.getTime() + 5000);
    const claimed = await claim(pairing.claimSecret);
    expect(claimed.status).toBe(200);
    const watch: Claimed = await claimed.json();
    expect(watch.status).toBe("paired");
    expect(watch.device).toMatchObject({ id: companion.watch.id, kind: "watch-app" });
    expect(watch.pairedWith).toBe("Sample laptop");
    expect(watch.token).not.toBe(companion.token);
    // Both tokens name the same user, and nothing the companion got is the watch's token.
    expect(watch.token.split(".")[1]).toBe(companion.token?.split(".")[1]);
    expect(JSON.stringify(companion)).not.toContain(watch.token.split(".")[2]);

    const fromWatch = await listDevices(watch.token);
    expect(fromWatch.map((device) => [device.kind, device.current])).toEqual([
      ["web-app", false],
      ["watch-app", true],
    ]);
  });

  it("does not let a code seen over the shoulder take the watch's token", async () => {
    const pairing = await createPairing();
    // Someone who saw the code redeems it first. They get a companion token
    // of their own, and nothing that lets them act as the watch.
    const onlooker: Redeemed = await (await redeem(pairing.code)).json();
    expect(onlooker.token).toBeDefined();
    // The code cannot be turned into a claim: the claim wants the secret,
    // which only the watch has.
    const asSecret = await claim(pairing.code);
    expect(asSecret.status).toBe(400);
    const guessed = await claim("A".repeat(43));
    expect(guessed.status).toBe(404);
    // The owner's own redemption fails, which tells them something is wrong.
    const owner = await redeem(pairing.code);
    expect(owner.status).toBe(404);
    // That failure is the owner's signal: the label the watch shows is the
    // onlooker's to choose, so it proves nothing.
    const watch: Claimed = await (await claim(pairing.claimSecret)).json();
    expect(watch.status).toBe("paired");
  });

  it("accepts a code typed in lower case with a hyphen", async () => {
    const pairing = await createPairing();
    const typed = `${pairing.code.slice(0, 3)}-${pairing.code.slice(3)}`.toLowerCase();
    expect((await redeem(typed)).status).toBe(201);
  });

  it("refuses a malformed code without looking it up", async () => {
    const response = await redeem("K7M3Q0");
    expect(response.status).toBe(400);
  });

  it("uses a code once", async () => {
    const pairing = await createPairing();
    expect((await redeem(pairing.code)).status).toBe(201);
    const again = await redeem(pairing.code);
    expect(again.status).toBe(404);
  });

  it("refuses a code after its expiry", async () => {
    const pairing = await createPairing();
    vi.setSystemTime(start.getTime() + CODE_TTL_MS - 1);
    const live = await createPairing();
    vi.setSystemTime(start.getTime() + CODE_TTL_MS);
    expect((await redeem(pairing.code)).status).toBe(404);
    expect((await claim(pairing.claimSecret)).status).toBe(404);
    expect((await redeem(live.code)).status).toBe(201);
  });

  it("lets the watch claim within the window after redemption, not after", async () => {
    const early = await createPairing();
    const late = await createPairing();
    vi.setSystemTime(start.getTime() + CODE_TTL_MS - 1000);
    await redeem(early.code);
    await redeem(late.code);
    // Past the code's own expiry, inside the claim window.
    vi.setSystemTime(start.getTime() + CODE_TTL_MS + 1000);
    expect((await claim(early.claimSecret)).status).toBe(200);
    vi.setSystemTime(start.getTime() + CODE_TTL_MS - 1000 + CLAIM_WINDOW_MS);
    expect((await claim(late.claimSecret)).status).toBe(404);
  });

  it("answers a repeated claim with a new token and retires the one before", async () => {
    const pairing = await createPairing();
    await redeem(pairing.code);
    const first: Claimed = await (await claim(pairing.claimSecret)).json();
    // The first answer is lost on the way to the watch; it asks again.
    const second: Claimed = await (await claim(pairing.claimSecret)).json();
    expect(second.device.id).toBe(first.device.id);
    expect(second.token).not.toBe(first.token);
    expect((await call("/api/devices", { token: first.token })).status).toBe(401);
    const devices = await listDevices(second.token);
    expect(devices.filter((device) => device.kind === "watch-app")).toHaveLength(1);
  });

  it("does not bring back a watch revoked before its repeated claim", async () => {
    const pairing = await createPairing();
    const companion: Redeemed = await (await redeem(pairing.code)).json();
    const watch: Claimed = await (await claim(pairing.claimSecret)).json();
    const revoked = await call(`/api/devices/${watch.device.id}`, {
      method: "DELETE",
      token: companion.token ?? "",
    });
    expect(revoked.status).toBe(204);
    expect((await claim(pairing.claimSecret)).status).toBe(404);
  });

  it("does not bring back a user whose last device was revoked before the watch claimed", async () => {
    const pairing = await createPairing();
    const companion: Redeemed = await (await redeem(pairing.code)).json();
    const token = companion.token ?? "";
    const revoked = await call(`/api/devices/${companion.device?.id ?? ""}`, {
      method: "DELETE",
      token,
    });
    expect(revoked.status).toBe(204);
    expect((await claim(pairing.claimSecret)).status).toBe(404);
    const stub = env.USERS.get(env.USERS.idFromName(token.split(".")[1] ?? ""));
    const tables = await runInDurableObject(
      stub,
      (_instance, state) =>
        state.storage.sql
          .exec<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'")
          .one().n,
    );
    expect(tables).toBe(0);
  });

  it("lets a claim cut short after the pairing lookup be repeated", async () => {
    const pairing = await createPairing();
    await redeem(pairing.code);
    // The first claim stops after `Pairings` answered and before the user's
    // object issued the token: nothing it did there may block a retry.
    const lookedUp = await pairingsObject().claim(
      await sha256(pairing.claimSecret),
      freshAddress(),
    );
    expect(lookedUp.status).toBe("redeemed");
    const retried = await claim(pairing.claimSecret);
    expect(retried.status).toBe(200);
    const watch: Claimed = await retried.json();
    expect(watch.status).toBe("paired");
  });

  it("reads as pending, not gone, while a redemption is between its steps", async () => {
    const pairing = await createPairing();
    // `Pairings` has reserved the code, the user's object has not enrolled the watch yet.
    const reserved = await pairingsObject().redeem(
      pairing.code,
      randomId(16),
      "Sample laptop",
      freshAddress(),
    );
    expect(reserved.status).toBe("redeemed");
    const polled = await claim(pairing.claimSecret);
    expect(polled.status).toBe(200);
    expect(await polled.json()).toMatchObject({ status: "pending" });
    // A redemption that never finishes ends with the claim window.
    vi.setSystemTime(start.getTime() + CLAIM_WINDOW_MS);
    expect((await claim(pairing.claimSecret)).status).toBe(404);
  });

  it("does not let a companion revoked while its request body was held back enroll a watch", async () => {
    const { companion, watch } = await pairNewUser();
    const pairing = await createPairing();
    let send: (chunk: string) => void = () => undefined;
    let finish: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        send = (chunk) => {
          controller.enqueue(new TextEncoder().encode(chunk));
        };
        finish = () => {
          controller.close();
        };
      },
    });
    const pending = exports.default.fetch(`${base}/api/pairings/redeem`, {
      method: "POST",
      headers: {
        "cf-connecting-ip": freshAddress(),
        authorization: `Bearer ${companion.token}`,
      },
      body,
    });
    send(`{"code": "${pairing.code}"`);
    // The companion is revoked by the user's watch while the body is held back.
    const revoked = await call(`/api/devices/${companion.id}`, {
      method: "DELETE",
      token: watch.token,
    });
    expect(revoked.status).toBe(204);
    send("}");
    finish();
    expect((await pending).status).toBe(401);
    // The code was never used: the owner can still redeem it.
    expect((await redeem(pairing.code)).status).toBe(201);
  });

  it("gives the code back when the enrollment is refused after it was reserved", async () => {
    const { companion } = await pairNewUser();
    const userId = companion.token.split(".")[1] ?? "";
    const pairing = await createPairing();
    // The handler's steps, with the companion revoked between the first two.
    const reserved = await pairingsObject().redeem(
      pairing.code,
      userId,
      "Sample laptop",
      freshAddress(),
    );
    if (reserved.status !== "redeemed") throw new Error(reserved.status);
    const stub = env.USERS.get(env.USERS.idFromName(userId));
    const enrolled = await stub.enroll(
      {
        deviceId: reserved.deviceId,
        kind: reserved.kind,
        label: reserved.label,
        expiresAt: reserved.expiresAt,
      },
      await sha256(`${companion.token}x`),
    );
    expect(enrolled).toBe(false);
    await pairingsObject().release(pairing.code);
    const polled = await claim(pairing.claimSecret);
    expect(await polled.json()).toMatchObject({ status: "pending" });
    // The owner's own companion can still redeem it.
    expect((await redeem(pairing.code)).status).toBe(201);
    expect((await claim(pairing.claimSecret)).status).toBe(200);
  });

  it("gives the code back, and answers in JSON, when the enrollment fails", async () => {
    const start_ = vi.spyOn(User.prototype, "start").mockImplementation(() => {
      throw new Error("sample storage failure");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const pairing = await createPairing();
    const failed = await redeem(pairing.code);
    expect(failed.status).toBe(503);
    expect(failed.headers.get("cache-control")).toBe("no-store");
    expect(await failed.json()).toEqual({ error: "pairing failed; try the code again" });
    expect(start_).toHaveBeenCalled();
    start_.mockRestore();
    logged.mockRestore();
    expect((await redeem(pairing.code)).status).toBe(201);
    expect((await claim(pairing.claimSecret)).status).toBe(200);
  });

  it("refuses to enroll for a companion token that no longer stands", async () => {
    const { companion } = await pairNewUser();
    const stub = env.USERS.get(env.USERS.idFromName(companion.token.split(".")[1] ?? ""));
    const enrolled = await stub.enroll(
      {
        deviceId: randomId(16),
        kind: "watch-app",
        label: "Sample watch",
        expiresAt: start.getTime() + CLAIM_WINDOW_MS,
      },
      await sha256(`${companion.token}x`),
    );
    expect(enrolled).toBe(false);
  });

  it("adds the watch to the user of a companion that has a token", async () => {
    const { companion } = await pairNewUser();
    const pairing = await createPairing();
    const redeemed = await redeem(pairing.code, companion.token);
    expect(redeemed.status).toBe(200);
    const body: Redeemed = await redeemed.json();
    expect(body.token).toBeUndefined();
    expect(body.device).toBeUndefined();
    const watch: Claimed = await (await claim(pairing.claimSecret)).json();
    expect(watch.token.split(".")[1]).toBe(companion.token.split(".")[1]);
    const devices = await listDevices(companion.token);
    expect(devices.map((device) => device.kind).sort()).toEqual([
      "watch-app",
      "watch-app",
      "web-app",
    ]);
  });

  it("refuses a redemption with a bad token rather than start a new user", async () => {
    const pairing = await createPairing();
    const response = await redeem(pairing.code, "jz1.not-a-token");
    expect(response.status).toBe(401);
    expect((await redeem(pairing.code)).status).toBe(201);
  });

  it("refuses a redemption by a watch", async () => {
    const { watch } = await pairNewUser();
    const pairing = await createPairing();
    expect((await redeem(pairing.code, watch.token)).status).toBe(403);
  });

  it("refuses a malformed claim secret", async () => {
    expect((await claim("short")).status).toBe(400);
    expect((await call("/api/pairings/claim", { body: {} })).status).toBe(400);
  });
});

describe("redemption limits", () => {
  it("count every attempt per address", async () => {
    const pairing = await createPairing();
    const address = freshAddress();
    for (let i = 0; i < PAIRING_REDEEM_LIMIT.requests; i++) {
      const wrong = await call("/api/pairings/redeem", { body: { code: "222222" }, address });
      expect(wrong.status).toBe(404);
    }
    const refused = await call("/api/pairings/redeem", { body: { code: pairing.code }, address });
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe(String(PAIRING_REDEEM_LIMIT.windowMs / 1000));
    // The right code from elsewhere still works.
    expect((await redeem(pairing.code)).status).toBe(201);
  });

  it("stop every redemption once wrong codes from all addresses reach the global limit", async () => {
    const pairing = await createPairing();
    const now = start.getTime();
    await runInDurableObject(pairingsObject(), async (instance) => {
      for (let i = 0; i < PAIRING_REDEEM_FAILURE_LIMIT.requests; i++) {
        const result = await instance.redeem("222222", "sample-user", "", freshAddress());
        expect(result.status).toBe("not-found");
      }
    });
    const refused = await redeem(pairing.code);
    expect(refused.status).toBe(429);
    vi.setSystemTime(now + PAIRING_REDEEM_FAILURE_LIMIT.windowMs);
    // The code itself expired meanwhile; a new one goes through.
    const next = await createPairing();
    expect((await redeem(next.code)).status).toBe(201);
  });
});

describe("refused redemptions", () => {
  it("do not use up the address's allowance while the global limit holds", async () => {
    const now = start.getTime();
    await runInDurableObject(pairingsObject(), async (instance) => {
      for (let i = 0; i < PAIRING_REDEEM_FAILURE_LIMIT.requests; i++) {
        await instance.redeem("222222", "sample-user", "", freshAddress());
      }
    });
    const address = freshAddress();
    vi.setSystemTime(now + PAIRING_REDEEM_FAILURE_LIMIT.windowMs - 1000);
    for (let i = 0; i < PAIRING_REDEEM_LIMIT.requests; i++) {
      const refused = await call("/api/pairings/redeem", { body: { code: "222222" }, address });
      expect(refused.status).toBe(429);
    }
    vi.setSystemTime(now + PAIRING_REDEEM_FAILURE_LIMIT.windowMs);
    const pairing = await createPairing();
    const response = await call("/api/pairings/redeem", { body: { code: pairing.code }, address });
    expect(response.status).toBe(201);
  });
});

describe("cleanup", () => {
  it("sets the alarm for a claim poll that found nothing", async () => {
    const stub = pairingsObject();
    expect((await claim("A".repeat(43))).status).toBe(404);
    const alarm = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
    // The runtime's alarm clock is real time, past this test's fake one, so
    // only that an alarm is set can be checked here.
    expect(alarm).not.toBeNull();
  });

  it("deletes ended pairings and counters at the alarm", async () => {
    const stub = pairingsObject();
    const pairing = await createPairing();
    await redeem(pairing.code);
    const count = (): Promise<number[]> =>
      runInDurableObject(stub, (_instance, state) => [
        state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM pairings").one().n,
        state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM rate_limits").one().n,
      ]);
    expect(await count()).toEqual([1, 2]);
    vi.useRealTimers();
    // The alarm reads the real clock; everything above was stamped in 2026's past.
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await count()).toEqual([0, 0]);
  });
});
