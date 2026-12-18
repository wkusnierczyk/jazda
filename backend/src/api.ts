import { CLAIM_POLL_SECONDS } from "./config";
import { type CompanionKind, type Device, isCompanionKind, isWatchKind } from "./devices";
import {
  bearerToken,
  clientAddress,
  error,
  isoTime,
  json,
  labelField,
  rateLimited,
  readObject,
  stringField,
} from "./http";
import {
  ID_BYTES,
  isClaimSecret,
  isId,
  newToken,
  normalizeCode,
  randomId,
  SECRET_BYTES,
  sha256,
  tokenUserId,
} from "./secrets";
import type { Pairings } from "./pairings";
import { trips } from "./trip";
import type { Enrollment, UserLimit, User } from "./user";

// The pairing and device endpoints (docs/api.md). Every request body is read
// before anything is looked up, and every time that matters is taken inside
// the Durable Object that acts on it, so a body held back by the client
// neither outlives a revocation nor carries an old time into a limit.

export function users(env: Env, userId: string): DurableObjectStub<User> {
  return env.USERS.get(env.USERS.idFromName(userId));
}

/** The one `Pairings` object. */
function pairings(env: Env): DurableObjectStub<Pairings> {
  return env.PAIRINGS.get(env.PAIRINGS.idFromName("pairings"));
}

function unauthorized(): Response {
  return error(401, "unauthorized", { "www-authenticate": 'Bearer realm="jazda"' });
}

export interface Caller {
  userId: string;
  tokenHash: string;
  device: Device;
  /** The user's active trip, if any, and the activation generation that made it so. */
  activeTripId: string | null;
  activeGen: number;
}

/**
 * The device the request's token belongs to, counted against its limit and
 * against `extra` when given; a response when there is none or it is over a
 * limit.
 */
export async function authenticate(
  request: Request,
  env: Env,
  extra?: UserLimit,
): Promise<Caller | Response> {
  const token = bearerToken(request);
  const userId = token === null ? null : tokenUserId(token);
  if (token === null || userId === null) return unauthorized();
  const tokenHash = await sha256(token);
  const result = await users(env, userId).authorize(tokenHash, extra);
  switch (result.status) {
    case "ok":
      return {
        userId,
        tokenHash,
        device: result.device,
        activeTripId: result.activeTripId,
        activeGen: result.activeGen,
      };
    case "rate-limited":
      return rateLimited(result.retryAfterSeconds);
    case "unauthorized":
      return unauthorized();
  }
}

/** `POST /api/pairings`: the watch asks for a code and a claim secret. */
export async function createPairing(request: Request, env: Env): Promise<Response> {
  const body = await readObject(request);
  const kind = body["kind"];
  if (!isWatchKind(kind)) return error(400, "kind must be watch-app");
  const label = labelField(body, "Watch");
  const claimSecret = randomId(SECRET_BYTES);
  const result = await pairings(env).create({
    claimHash: await sha256(claimSecret),
    deviceId: randomId(ID_BYTES),
    kind,
    label,
    ip: clientAddress(request),
  });
  switch (result.status) {
    case "created":
      return json(
        {
          code: result.code,
          claimSecret,
          expiresAt: isoTime(result.expiresAt),
          pollSeconds: CLAIM_POLL_SECONDS,
        },
        { status: 201 },
      );
    case "rate-limited":
      return rateLimited(result.retryAfterSeconds);
    case "busy":
      return error(503, "too many pairings in flight", { "retry-after": "60" });
  }
}

/**
 * `POST /api/pairings/redeem`: a companion submits the code. A companion with
 * a token adds the watch to its user; one without becomes the first device of
 * a new user and gets its own token. The watch's token never passes here.
 *
 * Three steps: `Pairings` reserves the code, the user's object enrolls the
 * watch, `Pairings` marks the code enrolled. Until the last, the watch's
 * claim reads as pending, never as gone. When the second step is refused or
 * fails, the code is given back.
 */
export async function redeemPairing(request: Request, env: Env): Promise<Response> {
  const body = await readObject(request);
  const code = normalizeCode(stringField(body, "code"));
  if (code === null) return error(400, "code is not a pairing code");
  const kind = body["kind"] ?? "web-app";
  if (!isCompanionKind(kind)) return error(400, "kind must be web-app");
  const label = labelField(body, "Web app");

  let caller: Caller | null = null;
  if (request.headers.has("authorization")) {
    const result = await authenticate(request, env);
    if (result instanceof Response) return result;
    if (isWatchKind(result.device.kind)) return error(403, "only a companion redeems a code");
    caller = result;
  }

  const userId = caller?.userId ?? randomId(ID_BYTES);
  const companionLabel = caller?.device.label ?? label;
  const result = await pairings(env).redeem(code, userId, companionLabel, clientAddress(request));
  switch (result.status) {
    case "rate-limited":
      return rateLimited(result.retryAfterSeconds);
    case "not-found":
      return error(404, "no such code, or it expired or was used");
    case "redeemed":
      break;
  }
  const watch = { id: result.deviceId, kind: result.kind, label: result.label };
  const enrollment = {
    deviceId: result.deviceId,
    kind: result.kind,
    label: result.label,
    expiresAt: result.expiresAt,
  };

  let enrolled: Response;
  try {
    enrolled = await enroll(env, userId, caller, kind, label, enrollment, watch);
  } catch (thrown) {
    // Nothing was enrolled, or nothing the companion heard of: the code goes
    // back, so trying again works instead of reading as taken.
    await pairings(env).release(code);
    console.error("pairing enrollment failed", thrown);
    return error(503, "pairing failed; try the code again", { "retry-after": "5" });
  }
  if (enrolled.status === 401) await pairings(env).release(code);
  else await pairings(env).confirm(code);
  return enrolled;
}

/** The second step of a redemption: the watch enrolled in the companion's user. */
async function enroll(
  env: Env,
  userId: string,
  caller: Caller | null,
  kind: CompanionKind,
  label: string,
  enrollment: Enrollment,
  watch: { id: string; kind: string; label: string },
): Promise<Response> {
  if (caller) {
    // The token is checked again in the same transaction as the enrollment:
    // a companion revoked since it was authenticated enrolls nothing.
    if (!(await users(env, userId).enroll(enrollment, caller.tokenHash))) return unauthorized();
    return json({ watch });
  }
  const token = newToken(userId);
  const device = await users(env, userId).start(
    { deviceId: randomId(ID_BYTES), kind, label, tokenHash: await sha256(token) },
    enrollment,
  );
  return json({ watch, device, token }, { status: 201 });
}

/**
 * `POST /api/pairings/claim`: the watch polls with its claim secret until the
 * code is redeemed, then gets its own token. `Pairings` says whose watch it
 * is; the user's own object turns the enrollment into a device, so a claim
 * cut short can be repeated, and a watch revoked or a user deleted meanwhile
 * stays gone.
 */
export async function claimPairing(request: Request, env: Env): Promise<Response> {
  const body = await readObject(request);
  const claimSecret = stringField(body, "claimSecret");
  if (!isClaimSecret(claimSecret)) return error(400, "claimSecret is malformed");
  const result = await pairings(env).claim(await sha256(claimSecret), clientAddress(request));
  const pending = (expiresAt: number): Response =>
    json({ status: "pending", expiresAt: isoTime(expiresAt), pollSeconds: CLAIM_POLL_SECONDS });
  switch (result.status) {
    case "rate-limited":
      return rateLimited(result.retryAfterSeconds);
    case "not-found":
      return error(404, "no such pairing, or it expired");
    case "pending":
      return pending(result.expiresAt);
    case "redeemed":
      break;
  }
  const token = newToken(result.userId);
  const device = await users(env, result.userId).claim(result.deviceId, await sha256(token));
  if (device) return json({ status: "paired", device, token, pairedWith: result.companionLabel });
  // Redeemed but not yet enrolled: the redemption is still under way.
  if (!result.enrolled) return pending(result.expiresAt);
  return error(404, "no such pairing, or it expired");
}

/** `GET /api/devices`: the caller's user's devices. */
export async function listDevices(request: Request, env: Env): Promise<Response> {
  const caller = await authenticate(request, env);
  if (caller instanceof Response) return caller;
  const devices = await users(env, caller.userId).listDevices();
  return json({
    devices: devices.map((device) => ({ ...device, current: device.id === caller.device.id })),
  });
}

/**
 * `DELETE /api/devices/{id}`: revokes a device of the caller's user, itself included. The last
 * device ends the user, and its trips are deleted with it.
 */
export async function revokeDevice(
  request: Request,
  env: Env,
  deviceId: string,
): Promise<Response> {
  const caller = await authenticate(request, env);
  if (caller instanceof Response) return caller;
  if (!isId(deviceId)) return error(404, "no such device");
  const endedTrips = await users(env, caller.userId).revokeDevice(deviceId);
  if (endedTrips === null) return error(404, "no such device");
  // A trip whose object cannot be reached now ends by itself after its arrival.
  const deleted = await Promise.allSettled(
    endedTrips.map((tripId) => trips(env, tripId).remove(caller.userId)),
  );
  for (const result of deleted) {
    if (result.status === "rejected") console.error("trip not deleted with its user");
  }
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
