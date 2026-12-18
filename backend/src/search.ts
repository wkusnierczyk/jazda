import { authenticate } from "./api";
import {
  OJP_REQUESTOR_REF,
  STOP_QUERY_MAX_LENGTH,
  STOP_SEARCH_LIMIT,
  TRIP_SEARCH_LIMIT,
} from "./config";
import { COMPANION_KINDS, isWatchKind } from "./devices";
import { error, json, readObject, stringField } from "./http";
import { budget } from "./budget";
import { encodeRef } from "./connection";
import {
  failedEmpty,
  type OjpCall,
  OjpError,
  postOjp,
  problems,
  REQUEST_PROBLEMS,
  stopRequest,
  tripRequest,
  UNKNOWN_PLACE_PROBLEMS,
} from "./ojp";
import type { Leg } from "./timeline";
import { readStops, stopRefPattern } from "./stops";
import { compactLegs, failureCause, type OjpTrip, readTripDelivery, OjpFormatError } from "./trips";

// The companion's search (docs/api.md, *Trip search*): stops by name, then connections between
// two of them, each as the timeline's legs. A connection's `ref` is what the trip store takes
// back to store it as a trip (store.ts).

/** The furthest a search may look back or ahead of now. */
const SEARCH_WINDOW_MS = 366 * 24 * 60 * 60 * 1000;

export function ojpCall(env: Env): OjpCall | null {
  const apiKey = env.OJP_API_KEY;
  if (typeof apiKey !== "string" || apiKey === "") return null;
  return { apiKey, requestorRef: OJP_REQUESTOR_REF, now: new Date() };
}

export function notConfigured(): Response {
  return error(503, "trip search is not available", { "retry-after": "60" });
}

/** The response for a failed call to OJP; the cause goes to the log, never the key. */
export function upstreamFailure(thrown: unknown): Response {
  if (thrown instanceof OjpError && thrown.failure === "rate-limited") {
    console.warn("OJP rate limited");
    return error(503, "open data is busy; try again", { "retry-after": "60" });
  }
  if (thrown instanceof OjpError || thrown instanceof OjpFormatError) {
    console.error("OJP failed:", failureCause(thrown));
    return error(502, "open data unavailable");
  }
  throw thrown;
}

/** Only a companion searches: the watch app never plans a trip (docs/architecture.md). */
export function companionOnly(kind: string): Response | null {
  return isWatchKind(kind) ? error(403, "only a companion searches") : null;
}

/**
 * Asks the backend-wide budget for one planning call to OJP: `null` when it allows it, else the
 * response, `503` with `retry-after`, as for OJP's own rate limit: the service is short, not the
 * user over a limit.
 */
export async function planningBudget(env: Env): Promise<Response | null> {
  const verdict = await budget(env).take("plan");
  if (verdict.allowed) return null;
  console.warn("OJP budget spent for planning");
  return error(503, "open data is busy; try again", {
    "retry-after": String(verdict.retryAfterSeconds),
  });
}

/** `POST /api/stops/search`: stops whose name matches what the user typed. */
export async function searchStops(request: Request, env: Env): Promise<Response> {
  const body = await readObject(request);
  const query = stringField(body, "query").trim();
  if (query.length < 2 || query.length > STOP_QUERY_MAX_LENGTH || /[\p{C}]/u.test(query)) {
    return error(400, `query must be 2 to ${String(STOP_QUERY_MAX_LENGTH)} printable characters`);
  }
  const caller = await authenticate(request, env, {
    name: "stops",
    limit: STOP_SEARCH_LIMIT,
    kinds: COMPANION_KINDS,
  });
  if (caller instanceof Response) return caller;
  const refused = companionOnly(caller.device.kind);
  if (refused) return refused;
  const call = ojpCall(env);
  if (!call) return notConfigured();
  const busy = await planningBudget(env);
  if (busy) return busy;
  try {
    const root = await postOjp(call, stopRequest(call, query));
    const stops = readStops(root);
    if (stops.length === 0) failedEmpty(root);
    return json({ stops });
  } catch (thrown) {
    return upstreamFailure(thrown);
  }
}

/** A connection as the search lists it. */
export interface Connection {
  /** Opaque: names the connection for the trip store, which makes it a trip. */
  ref: string;
  /** The timeline's legs (contract/timeline.schema.json), times in Unix seconds. */
  legs: Leg[];
}

function stopRef(body: Record<string, unknown>, name: string): string | null {
  const value = stringField(body, name);
  return stopRefPattern.test(value) ? value : null;
}

/** `POST /api/trips/search`: connections between two stops, leaving at or arriving by a time. */
export async function searchTrips(request: Request, env: Env): Promise<Response> {
  const body = await readObject(request);
  const from = stopRef(body, "from");
  const to = stopRef(body, "to");
  if (from === null || to === null) return error(400, "from and to must be stop references");
  if (from === to) return error(400, "from and to are the same stop");
  const atText = body["at"];
  let atMs = Date.now();
  if (atText !== undefined) {
    if (typeof atText !== "string") return error(400, "at must be a string");
    atMs = Date.parse(atText);
    if (!/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/.test(atText) || Number.isNaN(atMs)) {
      return error(400, "at must be an ISO 8601 time with its zone");
    }
    if (Math.abs(atMs - Date.now()) > SEARCH_WINDOW_MS) {
      return error(400, "at must be within a year of now");
    }
  }
  const arriveBy = body["arriveBy"] ?? false;
  if (typeof arriveBy !== "boolean") return error(400, "arriveBy must be true or false");

  const caller = await authenticate(request, env, {
    name: "trips",
    limit: TRIP_SEARCH_LIMIT,
    kinds: COMPANION_KINDS,
  });
  if (caller instanceof Response) return caller;
  const refused = companionOnly(caller.device.kind);
  if (refused) return refused;
  const call = ojpCall(env);
  if (!call) return notConfigured();
  const busy = await planningBudget(env);
  if (busy) return busy;

  let trips: OjpTrip[];
  try {
    const root = await postOjp(call, tripRequest(call, { from, to, at: new Date(atMs), arriveBy }));
    const delivery = readTripDelivery(root);
    // How many, not why: the reasons name stops.
    if (delivery.skipped.length > 0) console.warn("OJP trips skipped:", delivery.skipped.length);
    // A trip of walks only is no connection: the timeline needs a ride, and when OJP finds
    // nothing but walks, the answer is an empty list, not a failure.
    trips = delivery.trips.filter((trip) => trip.legs.some((leg) => leg.kind === "ride"));
    if (delivery.trips.length === 0) {
      const codes = problems(root);
      if (codes.some((code) => UNKNOWN_PLACE_PROBLEMS.has(code))) {
        return error(404, "no such stop");
      }
      const wrong = codes.find((code) => REQUEST_PROBLEMS.has(code));
      if (wrong !== undefined) return error(400, `open data refused the search: ${wrong}`);
      if (delivery.skipped.length === 0) failedEmpty(root);
    }
    if (trips.length === 0 && delivery.skipped.length > 0) {
      throw new OjpError("unavailable", "no trip the timeline can carry");
    }
  } catch (thrown) {
    return upstreamFailure(thrown);
  }
  const connections: Connection[] = [];
  for (const trip of trips) {
    try {
      const legs = compactLegs(trip);
      connections.push({ ref: await encodeRef(trip, from, to), legs });
    } catch (thrown) {
      // One trip OJP wrote in a shape the timeline cannot carry does not sink the others.
      if (!(thrown instanceof OjpFormatError)) throw thrown;
      console.warn("OJP trips skipped:", 1);
    }
  }
  if (connections.length === 0 && trips.length > 0) {
    return upstreamFailure(new OjpError("unavailable", "no trip the timeline can carry"));
  }
  return json({ connections });
}
