import { exports } from "cloudflare:workers";
import { expect } from "vitest";

// Requests to the Worker as the watch app and the web app send them. Every
// value is a sample: the addresses are from the documentation ranges
// (RFC 5737), the labels invented.

export const base = "https://jazda.test";

let nextAddress = 1;

/** A client address no other test uses, so per-address limits never cross tests. */
export function freshAddress(): string {
  const n = nextAddress++;
  return `198.51.${String(100 + Math.floor(n / 250))}.${String(n % 250)}`;
}

export function call(
  path: string,
  init: { method?: string; body?: unknown; token?: string; address?: string } = {},
): Promise<Response> {
  const headers = new Headers({ "cf-connecting-ip": init.address ?? freshAddress() });
  if (init.token !== undefined) headers.set("authorization", `Bearer ${init.token}`);
  let body: string | undefined;
  if (init.body !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.body);
  }
  return exports.default.fetch(`${base}${path}`, {
    method: init.method ?? (body === undefined ? "GET" : "POST"),
    headers,
    ...(body === undefined ? {} : { body }),
  });
}

/** A POST with the body as given, not encoded. */
export function postRaw(path: string, body: string, address: string): Promise<Response> {
  return exports.default.fetch(`${base}${path}`, {
    method: "POST",
    headers: { "cf-connecting-ip": address, "content-type": "application/json" },
    body,
  });
}

export interface NewPairing {
  code: string;
  claimSecret: string;
  expiresAt: string;
  pollSeconds: number;
}

export interface DeviceBody {
  id: string;
  kind: string;
  label: string;
  createdAt: string;
  lastSeenAt: string | null;
  current?: boolean;
}

export interface Claimed {
  status: "paired";
  device: DeviceBody;
  token: string;
  pairedWith: string;
}

export interface Redeemed {
  watch: { id: string; kind: string; label: string };
  device?: DeviceBody;
  token?: string;
}

/** The watch asks for a code. */
export async function createPairing(address?: string): Promise<NewPairing> {
  const response = await call("/api/pairings", {
    body: { kind: "watch-app", label: "Sample watch" },
    ...(address === undefined ? {} : { address }),
  });
  expect(response.status).toBe(201);
  return response.json();
}

/** The companion submits the code, with its token when it has one. */
export async function redeem(code: string, token?: string): Promise<Response> {
  return call("/api/pairings/redeem", {
    body: { code, label: "Sample laptop" },
    ...(token === undefined ? {} : { token }),
  });
}

export async function claim(claimSecret: string): Promise<Response> {
  return call("/api/pairings/claim", { body: { claimSecret } });
}

/** A whole pairing from a new user: the companion's and the watch's tokens. */
export async function pairNewUser(): Promise<{
  companion: { id: string; token: string };
  watch: { id: string; token: string };
}> {
  const pairing = await createPairing();
  const redeemed = await redeem(pairing.code);
  expect(redeemed.status).toBe(201);
  const companion: Redeemed = await redeemed.json();
  const claimed = await claim(pairing.claimSecret);
  expect(claimed.status).toBe(200);
  const watch: Claimed = await claimed.json();
  if (companion.device === undefined || companion.token === undefined) {
    throw new Error("no companion token");
  }
  return {
    companion: { id: companion.device.id, token: companion.token },
    watch: { id: watch.device.id, token: watch.token },
  };
}

export async function listDevices(token: string): Promise<DeviceBody[]> {
  const response = await call("/api/devices", { token });
  expect(response.status).toBe(200);
  const body: { devices: DeviceBody[] } = await response.json();
  return body.devices;
}
