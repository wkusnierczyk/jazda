import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { ApiError, createApi } from "../src/api";
import { createBackend } from "../src/backend";
import { Session, type SessionEvent } from "../src/session";
import { memoryStore, openTokenStore, type TokenStore } from "../src/token-store";
import { FakeBackend } from "./fake-backend";

describe("the token store", () => {
  it("keeps the token in IndexedDB across openings, as a page and its worker would share it", async () => {
    const factory = new IDBFactory();
    const first = await openTokenStore(factory);
    expect(first.persistent).toBe(true);
    expect(await first.load()).toBeUndefined();
    await first.save("jz1.sample.token");
    const second = await openTokenStore(factory);
    expect(await second.load()).toBe("jz1.sample.token");
    await second.clear();
    expect(await (await openTokenStore(factory)).load()).toBeUndefined();
  });

  it("clears only the token it is given, so a tab late to learn of its own cannot delete another's", async () => {
    const factory = new IDBFactory();
    const tabA = await Session.open(await openTokenStore(factory));
    const tabB = await Session.open(await openTokenStore(factory));
    await tabA.pair("old");
    await tabB.pair("old");
    // Tab A unpairs and pairs again; tab B, still on the old token, then hears it was refused.
    await tabA.forget("unpaired");
    await tabA.pair("new");
    await tabB.forget("expired");
    expect(await (await openTokenStore(factory)).load()).toBe("new");
    expect(tabA.token).toBe("new");
    // The memory store does the same.
    const memory = memoryStore();
    await memory.save("new");
    await memory.clear("old");
    expect(await memory.load()).toBe("new");
  });

  it("falls back to memory without IndexedDB, or when it refuses to open", async () => {
    expect((await openTokenStore(undefined)).persistent).toBe(false);
    const refusing = {
      open: () => {
        throw new DOMException("refused", "SecurityError");
      },
    } as unknown as IDBFactory;
    const store = await openTokenStore(refusing);
    expect(store.persistent).toBe(false);
    await store.save("t");
    expect(await store.load()).toBe("t");
  });
});

function failingStore(): TokenStore {
  return {
    persistent: true,
    load: () => Promise.reject(new Error("broken")),
    save: () => Promise.reject(new Error("broken")),
    clear: () => Promise.reject(new Error("broken")),
  };
}

describe("Session", () => {
  it("opens with the stored token, keeps a new one and forgets it", async () => {
    const store = memoryStore();
    await store.save("stored");
    const session = await Session.open(store);
    expect(session.token).toBe("stored");
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.pair("new");
    expect(await store.load()).toBe("new");
    await session.forget();
    expect(session.paired).toBe(false);
    expect(await store.load()).toBeUndefined();
    expect(events).toEqual(["paired", "unpaired"]);
  });

  it("forgets only the token it was asked to: a late answer leaves a newer pairing be", async () => {
    const store = memoryStore();
    const session = new Session(store, "old");
    await session.pair("new");
    await session.forget("unpaired", "old");
    expect(session.token).toBe("new");
    expect(await store.load()).toBe("new");
    await session.forget("unpaired", "new");
    expect(session.paired).toBe(false);
  });

  it("works for the page when the store fails, and says the pairing was not kept", async () => {
    const session = await Session.open(failingStore());
    expect(session.paired).toBe(false);
    expect(await session.pair("t")).toBe(false);
    expect(session.token).toBe("t");
  });

  it("forgets the token on a 401 to a request that carried it, and passes the error on", async () => {
    const fake = new FakeBackend();
    const token = fake.seedPaired();
    const session = new Session(memoryStore(), token);
    const backend = createBackend(session.guard(createApi({ baseUrl: "", fetch: fake.fetch, token: () => session.token })));
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    expect(await backend.devices()).toHaveLength(2);
    // Revoked from elsewhere: every device of the user goes.
    fake.devices.length = 0;
    await expect(backend.devices()).rejects.toBeInstanceOf(ApiError);
    expect(session.paired).toBe(false);
    expect(events).toEqual(["expired"]);
  });

  it("takes the token another tab has stored since, rather than asking for a code", async () => {
    const fake = new FakeBackend();
    const factory = new IDBFactory();
    const stale = fake.seedPaired();
    const tab = await Session.open(await openTokenStore(factory));
    await tab.pair(stale);
    // Another tab pairs anew and stores its token; this tab's is revoked.
    const fresh = fake.seedPaired("Other tab");
    await (await openTokenStore(factory)).save(fresh);
    fake.devices.splice(0, 2);
    const events: SessionEvent[] = [];
    tab.subscribe((event) => events.push(event));
    const backend = createBackend(tab.guard(createApi({ baseUrl: "", fetch: fake.fetch, token: () => tab.token })));
    await expect(backend.devices()).rejects.toMatchObject({ status: 401 });
    expect(tab.token).toBe(fresh);
    expect(events).toEqual(["paired"]);
    expect(await backend.devices()).toHaveLength(2);
  });

  it("keeps the token on any other failure", async () => {
    const fake = new FakeBackend();
    const session = new Session(memoryStore(), fake.seedPaired());
    const backend = createBackend(session.guard(createApi({ baseUrl: "", fetch: fake.fetch, token: () => session.token })));
    fake.failNext("GET", "/api/devices", 503, 10);
    await expect(backend.devices()).rejects.toMatchObject({ status: 503, retryAfter: 10 });
    expect(session.paired).toBe(true);
  });
});
