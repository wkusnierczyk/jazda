// @vitest-environment node
// Node.js, not happy-dom: the worker has no page, and happy-dom's Request drops the cache mode.
import { describe, expect, it } from "vitest";
import { activate, install, type Precache, type RequestLike, respond, route } from "../src/sw/logic";

const scope = "https://app.example/";
const precache: Precache = {
  cache: "jazda-0123456789abcdef",
  files: ["./", "assets/index-abc123.js", "manifest.webmanifest", "icons/icon-192.png"],
};

/** An in-memory CacheStorage, keyed by URL, enough for the worker's use of it. */
class FakeCaches {
  readonly stores = new Map<string, Map<string, Response>>();
  added: string[] = [];
  /** The `cache` mode of every request added, which must skip the HTTP cache. */
  addedModes: RequestCache[] = [];
  /** The options of every match, which must ignore Vary (logic.ts, MATCH). */
  matchOptions: (CacheQueryOptions | undefined)[] = [];

  open(name: string): Promise<Cache> {
    let store = this.stores.get(name);
    if (store === undefined) {
      store = new Map();
      this.stores.set(name, store);
    }
    const entries = store;
    const cache = {
      addAll: (requests: Request[]) => {
        for (const request of requests) {
          this.added.push(request.url);
          this.addedModes.push(request.cache);
          entries.set(request.url, new Response(`cached ${request.url}`));
        }
        return Promise.resolve();
      },
      match: (request: RequestInfo | URL, options?: CacheQueryOptions) => {
        this.matchOptions.push(options);
        const url = request instanceof Request ? request.url : String(request);
        return Promise.resolve(entries.get(url)?.clone());
      },
    };
    return Promise.resolve(cache as unknown as Cache);
  }

  keys(): Promise<string[]> {
    return Promise.resolve([...this.stores.keys()]);
  }

  delete(name: string): Promise<boolean> {
    return Promise.resolve(this.stores.delete(name));
  }

  asStorage(): CacheStorage {
    return this as unknown as CacheStorage;
  }
}

function get(url: string, mode: RequestMode = "cors"): RequestLike {
  return { method: "GET", url, mode };
}

describe("route", () => {
  it("leaves the backend to the network", () => {
    expect(route(get(`${scope}api/health`), precache, scope)).toBe("network");
    expect(route(get(`${scope}api/trips/active`, "navigate"), precache, scope)).toBe("network");
  });

  it("leaves anything but a GET to the network", () => {
    expect(route({ method: "POST", url: `${scope}index.html`, mode: "cors" }, precache, scope)).toBe("network");
  });

  it("leaves another origin to the network", () => {
    expect(route(get("https://backend.example/api/health"), precache, scope)).toBe("network");
    expect(route(get("https://other.example/index.html"), precache, scope)).toBe("network");
  });

  it("sends a page load to the network first", () => {
    expect(route(get(scope, "navigate"), precache, scope)).toBe("page");
    expect(route(get(`${scope}trip/sample`, "navigate"), precache, scope)).toBe("page");
  });

  it("serves the page, precached as the root, from the cache when it is not a page load", () => {
    expect(route(get(scope), precache, scope)).toBe("precached");
  });

  it("serves a precached file from the cache", () => {
    expect(route(get(`${scope}assets/index-abc123.js`), precache, scope)).toBe("precached");
    expect(route(get(`${scope}icons/icon-192.png`, "no-cors"), precache, scope)).toBe("precached");
  });

  it("leaves a file not in the build, or one asked with a query, to the network", () => {
    expect(route(get(`${scope}assets/index-old.js`), precache, scope)).toBe("network");
    expect(route(get(`${scope}index.html`), precache, scope)).toBe("network");
    expect(route(get(`${scope}manifest.webmanifest?v=2`), precache, scope)).toBe("network");
  });
});

describe("install and activate", () => {
  it("caches every file of the build under the build's cache", async () => {
    const caches = new FakeCaches();
    await install(caches.asStorage(), precache, scope);
    expect([...caches.stores.keys()]).toEqual([precache.cache]);
    expect(caches.addedModes).toEqual(precache.files.map(() => "reload"));
    expect(caches.added).toEqual([scope, `${scope}assets/index-abc123.js`, `${scope}manifest.webmanifest`, `${scope}icons/icon-192.png`]);
  });

  it("deletes older builds' caches and nobody else's", async () => {
    const caches = new FakeCaches();
    await caches.open("jazda-old");
    await caches.open("someone-else");
    await caches.open(precache.cache);
    await activate(caches.asStorage(), precache);
    expect([...caches.stores.keys()].sort()).toEqual([precache.cache, "someone-else"]);
  });
});

describe("respond", () => {
  async function installed(): Promise<FakeCaches> {
    const caches = new FakeCaches();
    await install(caches.asStorage(), precache, scope);
    return caches;
  }

  it("loads a page from the network when it can", async () => {
    const caches = await installed();
    const answer = await respond("page", new Request(scope), caches.asStorage(), precache, scope, () =>
      Promise.resolve(new Response("fresh")),
    );
    expect(await answer.text()).toBe("fresh");
  });

  it("falls back to the cached shell offline", async () => {
    const caches = await installed();
    const answer = await respond("page", new Request(`${scope}trip/sample`), caches.asStorage(), precache, scope, () =>
      Promise.reject(new TypeError("offline")),
    );
    // The root, not /index.html, which a host may answer with a redirect (src/sw/shared.ts, SHELL).
    expect(await answer.text()).toBe(`cached ${scope}`);
    expect(caches.matchOptions).toEqual([{ ignoreVary: true }]);
  });

  it("takes the cached shell over a server error", async () => {
    const caches = await installed();
    const answer = await respond("page", new Request(scope), caches.asStorage(), precache, scope, () =>
      Promise.resolve(new Response("bad gateway", { status: 502 })),
    );
    expect(await answer.text()).toBe(`cached ${scope}`);
  });

  it("passes a server error on with nothing cached, and a client error always", async () => {
    const empty = new FakeCaches();
    const fromServer = await respond("page", new Request(scope), empty.asStorage(), precache, scope, () =>
      Promise.resolve(new Response("bad gateway", { status: 502 })),
    );
    expect(fromServer.status).toBe(502);
    const caches = await installed();
    const notFound = await respond("page", new Request(`${scope}nowhere`), caches.asStorage(), precache, scope, () =>
      Promise.resolve(new Response("not found", { status: 404 })),
    );
    expect(notFound.status).toBe(404);
  });

  it("takes the cached shell when the network is slow", async () => {
    const caches = await installed();
    const answer = await respond(
      "page",
      new Request(scope),
      caches.asStorage(),
      precache,
      scope,
      () => new Promise<Response>(() => undefined),
      10,
    );
    expect(await answer.text()).toBe(`cached ${scope}`);
  });

  it("waits on a slow network with nothing cached", async () => {
    const caches = new FakeCaches();
    const answer = await respond(
      "page",
      new Request(scope),
      caches.asStorage(),
      precache,
      scope,
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(new Response("late but fresh"));
          }, 30);
        }),
      10,
    );
    expect(await answer.text()).toBe("late but fresh");
  });

  it("fails a page load offline with nothing cached", async () => {
    const caches = new FakeCaches();
    await expect(
      respond("page", new Request(scope), caches.asStorage(), precache, scope, () =>
        Promise.reject(new TypeError("offline")),
      ),
    ).rejects.toThrow("offline");
  });

  it("serves a precached file without the network", async () => {
    const caches = await installed();
    const url = `${scope}assets/index-abc123.js`;
    const answer = await respond("precached", new Request(url), caches.asStorage(), precache, scope, () =>
      Promise.reject(new Error("the network was asked")),
    );
    expect(await answer.text()).toBe(`cached ${url}`);
    expect(caches.matchOptions).toEqual([{ ignoreVary: true }]);
  });

  it("asks the network for a precached file missing from the cache", async () => {
    const caches = new FakeCaches();
    const answer = await respond(
      "precached",
      new Request(`${scope}icons/icon-192.png`),
      caches.asStorage(),
      precache,
      scope,
      () => Promise.resolve(new Response("from the network")),
    );
    expect(await answer.text()).toBe("from the network");
  });
});
