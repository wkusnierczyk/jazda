import { describe, expect, it } from "vitest";
import { ApiError, createApi } from "../src/api";

interface Call {
  url: string;
  init: RequestInit;
}

/** A fetch that records each call and answers with `answer`. */
function fakeFetch(answer: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    calls.push({ url: input instanceof Request ? input.url : String(input), init: init ?? {} });
    return Promise.resolve(answer());
  };
  return { calls, fetch };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function headersOf(call: Call | undefined): Headers {
  return new Headers(call?.init.headers);
}

describe("createApi", () => {
  it("calls the web app's own origin when the base is empty", async () => {
    const { calls, fetch } = fakeFetch(() => json({ status: "ok", version: "0.0.0" }));
    const health = await createApi({ baseUrl: "", fetch }).health();
    expect(health).toEqual({ status: "ok", version: "0.0.0" });
    expect(calls[0]?.url).toBe("/api/health");
    expect(calls[0]?.init.method).toBe("GET");
  });

  it("calls a configured backend", async () => {
    const { calls, fetch } = fakeFetch(() => json({ status: "ok", version: "0.0.0" }));
    await createApi({ baseUrl: "https://backend.example", fetch }).health();
    expect(calls[0]?.url).toBe("https://backend.example/api/health");
  });

  it("sends the token in the Authorization header, never in the URL", async () => {
    const { calls, fetch } = fakeFetch(() => json({ devices: [] }));
    await createApi({ baseUrl: "", fetch, token: () => "sample-token" }).request("GET", "/api/devices");
    expect(headersOf(calls[0]).get("authorization")).toBe("Bearer sample-token");
    expect(calls[0]?.url).not.toContain("sample-token");
  });

  it("sends no Authorization header before pairing", async () => {
    const { calls, fetch } = fakeFetch(() => json({}));
    await createApi({ baseUrl: "", fetch, token: () => undefined }).request("POST", "/api/pairings/redeem", {
      code: "ABC123",
    });
    expect(headersOf(calls[0]).has("authorization")).toBe(false);
  });

  it("sends a body as JSON, without cookies or the HTTP cache", async () => {
    const { calls, fetch } = fakeFetch(() => json({ stops: [] }));
    await createApi({ baseUrl: "", fetch }).request("POST", "/api/stops/search", { query: "Sample" });
    const call = calls[0];
    expect(call?.init.body).toBe(JSON.stringify({ query: "Sample" }));
    expect(headersOf(call).get("content-type")).toBe("application/json");
    expect(headersOf(call).get("accept")).toBe("application/json");
    expect(call?.init.credentials).toBe("omit");
    expect(call?.init.cache).toBe("no-store");
  });

  it("resolves a 204 to undefined", async () => {
    const { fetch } = fakeFetch(() => new Response(null, { status: 204 }));
    await expect(createApi({ baseUrl: "", fetch }).request("DELETE", "/api/devices/d1")).resolves.toBeUndefined();
  });

  it("refuses a path outside /api/", async () => {
    const { calls, fetch } = fakeFetch(() => json({}));
    await expect(createApi({ baseUrl: "", fetch }).request("GET", "/elsewhere")).rejects.toThrow("/api/");
    expect(calls).toHaveLength(0);
  });

  it("turns an error answer into an ApiError with its status and message", async () => {
    const { fetch } = fakeFetch(() => json({ error: "unknown or expired code" }, 404));
    const error: unknown = await createApi({ baseUrl: "", fetch })
      .request("POST", "/api/pairings/redeem", { code: "ABC123" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 404, message: "unknown or expired code", retryAfter: undefined });
  });

  it("reads retry-after from a 429", async () => {
    const { fetch } = fakeFetch(() => json({ error: "too many requests" }, 429, { "retry-after": "30" }));
    await expect(createApi({ baseUrl: "", fetch }).health()).rejects.toMatchObject({ status: 429, retryAfter: 30 });
  });

  it("names the status when the error body is not JSON", async () => {
    const { fetch } = fakeFetch(() => new Response("Bad gateway", { status: 502 }));
    await expect(createApi({ baseUrl: "", fetch }).health()).rejects.toMatchObject({
      status: 502,
      message: "HTTP 502",
    });
  });

  it("turns a success whose body is not JSON, a captive portal's page, into status 0", async () => {
    const { fetch } = fakeFetch(() => new Response("<html>", { status: 200 }));
    const error: unknown = await createApi({ baseUrl: "", fetch })
      .health()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0 });
  });

  it("turns a body cut off midway into status 0", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"status":'));
        controller.error(new TypeError("network error"));
      },
    });
    const { fetch } = fakeFetch(() => new Response(body, { status: 200 }));
    const error: unknown = await createApi({ baseUrl: "", fetch })
      .health()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0 });
    expect((error as ApiError).message).toMatch(/^unreadable answer \(HTTP 200\): /);
  });

  it("gives up on a call that does not answer in time, as status 0", async () => {
    const fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason as Error);
        });
      })) as typeof globalThis.fetch;
    await expect(createApi({ baseUrl: "", fetch, timeoutMs: 10 }).health()).rejects.toMatchObject({
      status: 0,
      message: "no answer within 0.01 s",
    });
  });

  it("reports no answer as status 0", async () => {
    const fetch = (() => Promise.reject(new TypeError("Failed to fetch"))) as typeof globalThis.fetch;
    await expect(createApi({ baseUrl: "", fetch }).health()).rejects.toMatchObject({
      status: 0,
      message: "Failed to fetch",
    });
  });
});
