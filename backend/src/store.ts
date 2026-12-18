import { authenticate, type Caller, users } from "./api";
import { TRIP_KEEP_MAX_MS, TRIP_SEARCH_LIMIT } from "./config";
import { decodeRef, findConnection, type Found } from "./connection";
import { COMPANION_KINDS, isWatchKind } from "./devices";
import { error, json, readObject } from "./http";
import { idleRefreshAt } from "./interval";
import { companionOnly, notConfigured, ojpCall, planningBudget, upstreamFailure } from "./search";
import { ID_BYTES, isId, randomId } from "./secrets";
import type { Ride, Timeline } from "./timeline";
import { deleteAt, plannedArrival, trips } from "./trip";

// The trip store (docs/api.md, *Trips*): a companion stores a connection its search listed as a
// trip of its user, and makes one trip the active one; the watch reads the active trip's
// timeline. The user's `User` object lists the trips and says which is active; each trip's
// timeline and monitor are its own `Trip` object. Reads never call open data: they answer with
// the timeline as the monitor stored it last, stamped with `rev` and `fetchedAt`.

function noContent(): Response {
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

/** JSON already serialised, a timeline by its `Trip` object, sent as it is. */
function jsonText(text: string): Response {
  return new Response(text, {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function companionWrites(caller: Caller): Response | null {
  return isWatchKind(caller.device.kind) ? error(403, "only a companion changes trips") : null;
}

/** Stops the monitor of the trip that was active before, if any; a failure is only logged. */
async function deactivate(
  env: Env,
  userId: string,
  tripId: string | null,
  gen: number,
): Promise<void> {
  if (tripId === null) return;
  try {
    await trips(env, tripId).setActive(userId, false, gen);
  } catch (thrown) {
    console.error("monitor not stopped:", thrown instanceof Error ? thrown.name : "error");
  }
}

function endpoints(found: Found): { from: string; to: string; departsAt: number } | null {
  const rides = found.legs.filter((leg): leg is Ride => leg.kind === "ride");
  const first = rides[0]?.stops[0];
  const lastRide = rides[rides.length - 1];
  const last = lastRide?.stops[lastRide.stops.length - 1];
  if (!first?.dep || !last) return null;
  return { from: first.n, to: last.n, departsAt: first.dep[0] };
}

/**
 * `POST /api/trips`: stores the connection a search listed as a trip, made active when `active`
 * is true. One call to OJP finds the connection again, with live data, so it counts against the
 * user's trip searches and the backend-wide budget as a search does.
 */
export async function createTrip(request: Request, env: Env): Promise<Response> {
  const body = await readObject(request);
  const refText = body["ref"];
  const ref = typeof refText === "string" ? decodeRef(refText) : null;
  if (ref === null) return error(400, "ref must be a connection's ref from a search");
  const active = body["active"] ?? false;
  if (typeof active !== "boolean") return error(400, "active must be true or false");

  const caller = await authenticate(request, env, {
    name: "trips",
    limit: TRIP_SEARCH_LIMIT,
    kinds: COMPANION_KINDS,
  });
  if (caller instanceof Response) return caller;
  const refused = companionOnly(caller.device.kind);
  if (refused) return refused;
  if (!(await users(env, caller.userId).hasRoomForTrip())) {
    return error(409, "too many trips stored; delete one first");
  }
  const call = ojpCall(env);
  if (!call) return notConfigured();
  const busy = await planningBudget(env);
  if (busy) return busy;

  let found: Found | null;
  try {
    found = await findConnection(call, ref);
  } catch (thrown) {
    return upstreamFailure(thrown);
  }
  if (found === null) return error(404, "the connection is no longer offered; search again");
  const ends = endpoints(found);
  const planned = plannedArrival(found.legs);
  if (ends === null || planned === null) return error(502, "open data unavailable");
  if (Date.now() >= deleteAt(found.legs, planned)) return error(404, "the connection has ended");

  const tripId = randomId(ID_BYTES);
  // The trip is stored with no monitor running; it starts once the user lists it as active,
  // with the generation of that change, so that a concurrent change can overtake it.
  const timeline: Timeline = {
    v: 1,
    tripId,
    rev: 1,
    fetchedAt: found.respondedAt,
    legs: found.legs,
  };
  const trip = trips(env, tripId);
  await trip.create({
    userId: caller.userId,
    timeline,
    refine: found.trip.refine,
    query: ref,
    plannedArrival: planned,
    active: false,
    activeGen: 0,
  });
  const added = await users(env, caller.userId).addTrip(
    {
      id: tripId,
      from: ends.from,
      to: ends.to,
      departsAt: ends.departsAt,
      arrivesAt: planned,
      // The longest the trip's object may live: it drops the listing itself when it ends, earlier.
      keepUntil: planned * 1000 + TRIP_KEEP_MAX_MS,
    },
    active,
  );
  if (added.status !== "added") {
    await trip.remove(caller.userId);
    if (added.status === "full") return error(409, "too many trips stored; delete one first");
    return error(401, "unauthorized", { "www-authenticate": 'Bearer realm="jazda"' });
  }
  await deactivate(env, caller.userId, added.previousActive, added.gen);
  if (active) await trip.setActive(caller.userId, true, added.gen);
  return json({ trip: added.trip, timeline }, { status: 201 });
}

/** `GET /api/trips`: the user's trips, by planned departure. */
export async function listTrips(request: Request, env: Env): Promise<Response> {
  const caller = await authenticate(request, env);
  if (caller instanceof Response) return caller;
  return json({ trips: await users(env, caller.userId).listTrips() });
}

/**
 * `GET /api/trips/active`, the watch's read: `{ "timeline": ..., "refreshAt": ... }`, the
 * active trip's timeline and when the watch fetches next (`Trip.readWithRefresh`);
 * `{ "timeline": null, "refreshAt": ... }` when no trip is active, the idle interval from now.
 * `refreshAt` is in every answer, so the backend sets the watch's pace all day. Never an error
 * status for "no trip": the watch may not be handed an error's body, and must tell no trip from a
 * failure.
 */
export async function readActiveTrip(request: Request, env: Env): Promise<Response> {
  const caller = await authenticate(request, env);
  if (caller instanceof Response) return caller;
  if (caller.activeTripId === null) return noTrip();
  const read = await trips(env, caller.activeTripId).readWithRefresh(
    caller.userId,
    caller.activeGen,
  );
  if (read === null) {
    // Ended, or deleted, since the listing said otherwise: the listing goes too.
    await users(env, caller.userId).forgetTrip(caller.activeTripId);
    return noTrip();
  }
  // The timeline as stored, not parsed and written again.
  return jsonText(`{"timeline":${read.timeline},"refreshAt":${String(read.refreshAt)}}`);
}

/** The watch's read with no active trip: the next fetch at the idle interval. */
function noTrip(): Response {
  return json({ timeline: null, refreshAt: idleRefreshAt(Date.now()) });
}

/** `PUT /api/trips/active`: makes a trip the active one, or with `null` leaves none active. */
export async function setActiveTrip(request: Request, env: Env): Promise<Response> {
  const body = await readObject(request);
  const id = body["id"];
  if (id !== null && (typeof id !== "string" || !isId(id))) {
    return error(400, "id must be a trip's id or null");
  }
  const caller = await authenticate(request, env);
  if (caller instanceof Response) return caller;
  const refused = companionWrites(caller);
  if (refused) return refused;
  return activate(env, caller, id);
}

/** `DELETE /api/trips/active`: leaves no trip active; the trip stays stored. */
export async function clearActiveTrip(request: Request, env: Env): Promise<Response> {
  const caller = await authenticate(request, env);
  if (caller instanceof Response) return caller;
  const refused = companionWrites(caller);
  if (refused) return refused;
  return activate(env, caller, null);
}

async function activate(env: Env, caller: Caller, id: string | null): Promise<Response> {
  // A trip that has ended, or is not the user's, changes nothing.
  if (id !== null && (await trips(env, id).read(caller.userId)) === null) {
    await users(env, caller.userId).forgetTrip(id);
    return error(404, "no such trip");
  }
  const result = await users(env, caller.userId).setActive(id);
  if (result.status === "not-found") return error(404, "no such trip");
  await deactivate(env, caller.userId, result.previousActive, result.gen);
  if (id !== null && !(await trips(env, id).setActive(caller.userId, true, result.gen))) {
    // Ended or deleted since it was listed: the listing goes too, and no trip is active.
    await users(env, caller.userId).forgetTrip(id);
    return error(404, "no such trip");
  }
  return result.trip === null ? noContent() : json({ trip: result.trip });
}

/** `GET /api/trips/{id}`: a trip's timeline. */
export async function readTrip(request: Request, env: Env, tripId: string): Promise<Response> {
  const caller = await authenticate(request, env);
  if (caller instanceof Response) return caller;
  if (!isId(tripId)) return error(404, "no such trip");
  const text = await trips(env, tripId).read(caller.userId);
  if (text === null) return error(404, "no such trip");
  return jsonText(text);
}

/** `DELETE /api/trips/{id}`: deletes a trip and everything stored for it. */
export async function deleteTrip(request: Request, env: Env, tripId: string): Promise<Response> {
  const caller = await authenticate(request, env);
  if (caller instanceof Response) return caller;
  const refused = companionWrites(caller);
  if (refused) return refused;
  if (!isId(tripId)) return error(404, "no such trip");
  const listed = await users(env, caller.userId).forgetTrip(tripId);
  const removed = await trips(env, tripId).remove(caller.userId);
  return listed || removed ? noContent() : error(404, "no such trip");
}
