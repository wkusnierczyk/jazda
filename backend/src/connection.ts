import { failedEmpty, OjpError, type OjpCall, postOjp, tripRequest } from "./ojp";
import { stopRefPattern } from "./stops";
import { base64url, sha256 } from "./secrets";
import type { Leg } from "./timeline";
import { compactLegs, type OjpTrip, OjpFormatError, readTripDelivery } from "./trips";

// A connection a search listed, named so that the trip store can find it again (docs/api.md,
// *Trips*). The `ref` holds the search's two stops, when to search from, and a key of the
// vehicles: each ride's operating day, journey and planned times of boarding and alighting,
// which neither a delay nor a platform change alters. It is opaque to the companion, not a
// secret, and not trusted: a forged one can only name some other connection, or none.

export interface ConnectionRef {
  from: string;
  to: string;
  /** When to search from, Unix seconds: the trip's planned start, its first walk included. */
  at: number;
  /** The key of its rides (`connectionKey`). */
  key: string;
}

const REF_VERSION = 1;

/** The contract's first and last time (contract/timeline.schema.json, `time`), Unix seconds. */
const TIME_MIN = 1577836800;
const TIME_MAX = 2147483647;

/** The rides of a trip as a key: what finds the same vehicles in a later answer. */
export async function connectionKey(trip: OjpTrip): Promise<string> {
  const rides = trip.legs.flatMap((leg) => {
    if (leg.kind !== "ride") return [];
    const board = leg.calls[0];
    const alight = leg.calls[leg.calls.length - 1];
    return [
      [leg.operatingDay ?? "", leg.journeyRef ?? "", board?.dep?.planned ?? 0, alight?.arr?.planned ?? 0],
    ];
  });
  return (await sha256(JSON.stringify(rides))).slice(0, 32);
}

/**
 * When to search to find the trip again: its first ride's planned departure less the walks
 * before it, to the minute below.
 */
export function searchFrom(trip: OjpTrip): number {
  let walk = 0;
  for (const leg of trip.legs) {
    if (leg.kind === "walk") {
      walk += leg.seconds;
      continue;
    }
    const dep = leg.calls[0]?.dep?.planned;
    if (dep === undefined) break;
    return Math.floor((dep - walk) / 60) * 60;
  }
  throw new OjpFormatError("a trip without a ride's departure");
}

export async function encodeRef(trip: OjpTrip, from: string, to: string): Promise<string> {
  const payload = { v: REF_VERSION, from, to, at: searchFrom(trip), key: await connectionKey(trip) };
  return base64url(new TextEncoder().encode(JSON.stringify(payload)));
}

/** The connection a `ref` names; `null` when it is not one. */
export function decodeRef(ref: string): ConnectionRef | null {
  if (!/^[A-Za-z0-9_-]{1,700}$/.test(ref)) return null;
  let value: unknown;
  try {
    const binary = atob(ref.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { v, from, to, at, key } = value as Record<string, unknown>;
  if (
    v !== REF_VERSION ||
    typeof from !== "string" ||
    typeof to !== "string" ||
    !stopRefPattern.test(from) ||
    !stopRefPattern.test(to) ||
    typeof at !== "number" ||
    !Number.isSafeInteger(at) ||
    at < TIME_MIN ||
    at > TIME_MAX ||
    typeof key !== "string" ||
    !/^[0-9a-f]{32}$/.test(key)
  ) {
    return null;
  }
  return { from, to, at, key };
}

/** A connection found again: its trip, its legs, and when OJP answered (Unix seconds). */
export interface Found {
  trip: OjpTrip;
  legs: Leg[];
  respondedAt: number;
}

/**
 * Searches again for the connection `ref` names, with live data: one `TripRequest` from its
 * start, which lists it first or among the first. `null` when the answer does not have it. A
 * failure of OJP is an `OjpError` or an `OjpFormatError`, as for a search.
 */
export async function findConnection(call: OjpCall, ref: ConnectionRef): Promise<Found | null> {
  const root = await postOjp(
    call,
    tripRequest(call, { from: ref.from, to: ref.to, at: new Date(ref.at * 1000), arriveBy: false }),
  );
  const delivery = readTripDelivery(root);
  for (const trip of delivery.trips) {
    if ((await connectionKey(trip)) !== ref.key) continue;
    return { trip, legs: compactLegs(trip), respondedAt: delivery.respondedAt };
  }
  if (delivery.trips.length === 0) {
    if (delivery.skipped.length > 0) {
      throw new OjpError("unavailable", `no trip the timeline can carry: ${delivery.skipped.join("; ")}`);
    }
    // No trips at all: nothing found, unless OJP reports a failure.
    failedEmpty(root);
  }
  return null;
}
