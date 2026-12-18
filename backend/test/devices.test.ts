import { env, exports } from "cloudflare:workers";
import { reset, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LAST_SEEN_RESOLUTION_MS, TOKEN_LIMIT } from "../src/config";
import { newToken, randomId } from "../src/secrets";
import type { User } from "../src/user";
import { base, call, listDevices, pairNewUser } from "./helpers";

const start = new Date("2026-03-02T07:30:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
});

afterEach(async () => {
  vi.useRealTimers();
  await reset();
});

function userObject(token: string): DurableObjectStub<User> {
  const userId = token.split(".")[1] ?? "";
  return env.USERS.get(env.USERS.idFromName(userId));
}

function tableCount(stub: DurableObjectStub<User>): Promise<number> {
  return runInDurableObject(
    stub,
    (_instance, state) =>
      state.storage.sql
        .exec<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'")
        .one().n,
  );
}

describe("authentication", () => {
  it("takes the token from the Authorization header only, never from the URL", async () => {
    const { watch } = await pairNewUser();
    for (const query of ["token", "access_token", "authorization"]) {
      const response = await exports.default.fetch(
        `${base}/api/devices?${query}=${encodeURIComponent(watch.token)}`,
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toMatch(/^Bearer /);
    }
    expect((await call("/api/devices", { token: watch.token })).status).toBe(200);
  });

  it("refuses a missing, malformed or unknown token", async () => {
    const { watch } = await pairNewUser();
    const userId = watch.token.split(".")[1] ?? "";
    for (const header of [
      null,
      watch.token,
      `Basic ${watch.token}`,
      "Bearer",
      `Bearer ${watch.token}x`,
      `Bearer ${newToken(userId)}`,
    ]) {
      const headers = new Headers();
      if (header !== null) headers.set("authorization", header);
      const response = await exports.default.fetch(`${base}/api/devices`, { headers });
      expect(response.status).toBe(401);
    }
  });

  it("accepts the scheme in any case", async () => {
    const { watch } = await pairNewUser();
    const response = await exports.default.fetch(`${base}/api/devices`, {
      headers: { authorization: `bearer ${watch.token}` },
    });
    expect(response.status).toBe(200);
  });

  it("leaves nothing behind for a token naming a user that does not exist", async () => {
    const token = newToken(randomId(16));
    expect((await call("/api/devices", { token })).status).toBe(401);
    expect(await tableCount(userObject(token))).toBe(0);
  });
});

describe("GET /api/devices", () => {
  it("lists the user's devices and marks the caller", async () => {
    const { companion, watch } = await pairNewUser();
    const devices = await listDevices(companion.token);
    expect(devices).toHaveLength(2);
    const byId = new Map(devices.map((device) => [device.id, device]));
    expect(byId.get(companion.id)).toMatchObject({
      kind: "web-app",
      label: "Sample laptop",
      current: true,
    });
    expect(byId.get(watch.id)).toMatchObject({
      kind: "watch-app",
      label: "Sample watch",
      current: false,
    });
    for (const device of devices) {
      expect(Object.keys(device).sort()).toEqual([
        "createdAt",
        "current",
        "id",
        "kind",
        "label",
        "lastSeenAt",
      ]);
    }
  });

  it("does not show another user's devices", async () => {
    const first = await pairNewUser();
    const second = await pairNewUser();
    const ids = (await listDevices(first.companion.token)).map((device) => device.id);
    expect(ids).not.toContain(second.watch.id);
  });

  it("keeps when each device was last seen, to the minute", async () => {
    const { companion, watch } = await pairNewUser();
    await listDevices(watch.token);
    vi.setSystemTime(start.getTime() + LAST_SEEN_RESOLUTION_MS - 1);
    await listDevices(watch.token);
    const seen = (await listDevices(companion.token)).find((device) => device.id === watch.id);
    expect(seen?.lastSeenAt).toBe(start.toISOString());
    vi.setSystemTime(start.getTime() + LAST_SEEN_RESOLUTION_MS);
    await listDevices(watch.token);
    const later = (await listDevices(companion.token)).find((device) => device.id === watch.id);
    expect(later?.lastSeenAt).toBe(
      new Date(start.getTime() + LAST_SEEN_RESOLUTION_MS).toISOString(),
    );
  });

  it("answers only GET", async () => {
    const { watch } = await pairNewUser();
    const response = await call("/api/devices", { method: "POST", token: watch.token });
    expect(response.status).toBe(405);
  });
});

describe("DELETE /api/devices/{id}", () => {
  it("revokes a device: its token stops working at once", async () => {
    const { companion, watch } = await pairNewUser();
    const response = await call(`/api/devices/${watch.id}`, {
      method: "DELETE",
      token: companion.token,
    });
    expect(response.status).toBe(204);
    expect((await call("/api/devices", { token: watch.token })).status).toBe(401);
    expect((await listDevices(companion.token)).map((device) => device.id)).toEqual([companion.id]);
  });

  it("deletes only the revoked device's token hash", async () => {
    const { companion, watch } = await pairNewUser();
    await call(`/api/devices/${watch.id}`, { method: "DELETE", token: companion.token });
    const hashes = await runInDurableObject(userObject(companion.token), (_instance, state) =>
      state.storage.sql.exec<{ device_id: string }>("SELECT device_id FROM tokens").toArray(),
    );
    expect(hashes).toEqual([{ device_id: companion.id }]);
  });

  it("lets a device revoke itself, and the last one takes the user with it", async () => {
    const { companion, watch } = await pairNewUser();
    expect(
      (await call(`/api/devices/${watch.id}`, { method: "DELETE", token: watch.token })).status,
    ).toBe(204);
    expect(
      (await call(`/api/devices/${companion.id}`, { method: "DELETE", token: companion.token }))
        .status,
    ).toBe(204);
    expect((await call("/api/devices", { token: companion.token })).status).toBe(401);
    expect(await tableCount(userObject(companion.token))).toBe(0);
  });

  it("does not reach another user's device", async () => {
    const first = await pairNewUser();
    const second = await pairNewUser();
    const response = await call(`/api/devices/${second.watch.id}`, {
      method: "DELETE",
      token: first.companion.token,
    });
    expect(response.status).toBe(404);
    expect((await call("/api/devices", { token: second.watch.token })).status).toBe(200);
  });

  it("answers 404 for a device that does not exist, and 401 without a token", async () => {
    const { companion } = await pairNewUser();
    const unknown = await call(`/api/devices/${randomId(16)}`, {
      method: "DELETE",
      token: companion.token,
    });
    expect(unknown.status).toBe(404);
    const malformed = await call("/api/devices/nothing", {
      method: "DELETE",
      token: companion.token,
    });
    expect(malformed.status).toBe(404);
    const anonymous = await call(`/api/devices/${companion.id}`, { method: "DELETE" });
    expect(anonymous.status).toBe(401);
  });
});

describe("the per-token rate limit", () => {
  it("refuses a token past its limit until the window ends, and no other token", async () => {
    const { companion, watch } = await pairNewUser();
    for (let i = 0; i < TOKEN_LIMIT.requests; i++) {
      expect((await call("/api/devices", { token: watch.token })).status).toBe(200);
    }
    vi.setSystemTime(start.getTime() + 15_000);
    const refused = await call("/api/devices", { token: watch.token });
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe(String(TOKEN_LIMIT.windowMs / 1000 - 15));
    // The companion's token has its own count.
    expect((await call("/api/devices", { token: companion.token })).status).toBe(200);
    // A refused request is not counted: once the window ends the token is whole again.
    vi.setSystemTime(start.getTime() + TOKEN_LIMIT.windowMs);
    expect((await call("/api/devices", { token: watch.token })).status).toBe(200);
  });

  it("counts a redemption made with a token", async () => {
    const { companion } = await pairNewUser();
    for (let i = 0; i < TOKEN_LIMIT.requests; i++) await listDevices(companion.token);
    const response = await call("/api/pairings/redeem", {
      body: { code: "222222" },
      token: companion.token,
    });
    expect(response.status).toBe(429);
  });
});
