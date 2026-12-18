import { CLAIM_POLL_SECONDS } from "./config";
import { type Device, isCompanionKind, isWatchKind } from "./devices";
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
import type { User } from "./user";

// The pairing and device endpoints (docs/api.md).

function users(env: Env, userId: string): DurableObjectStub<User> {
  return env.USERS.get(env.USERS.idFromName(userId));
}

/** The one `Pairings` object. */
function pairings(env: Env): DurableObjectStub<Pairings> {
  return env.PAIRINGS.get(env.PAIRINGS.idFromName("pairings"));
}

function unauthorized(): Response {
  return error(401, "unauthorized", { "www-authenticate": 'Bearer realm="jazda"' });
}

interface Caller {
  userId: string;
  device: Device;
}

/**
 * The device the request's token belongs to, counted against its limit; a
 * response when there is none or it is over its limit.
 */
async function authenticate(request: Request, env: Env, now: number): Promise<Caller | Response> {
  const token = bearerToken(request);
  const userId = token === null ? null : tokenUserId(token);
  if (token === null || userId === null) return unauthorized();
  const result = await users(env, userId).authorize(await sha256(token), now);
  switch (result.status) {
    case "ok":
      return { userId, device: result.device };
    case "rate-limited":
      return rateLimited(result.retryAfterSeconds);
    case "unauthorized":
      return unauthorized();
  }
}

/** `POST /api/pairings`: the watch asks for a code and a claim secret. */
export async function createPairing(request: Request, env: Env, now: number): Promise<Response> {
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
    now,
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
 */
export async function redeemPairing(request: Request, env: Env, now: number): Promise<Response> {
  let caller: Caller | null = null;
  if (request.headers.has("authorization")) {
    const result = await authenticate(request, env, now);
    if (result instanceof Response) return result;
    if (isWatchKind(result.device.kind)) return error(403, "only a companion redeems a code");
    caller = result;
  }
  const body = await readObject(request);
  const code = normalizeCode(stringField(body, "code"));
  if (code === null) return error(400, "code is not a pairing code");
  const kind = body["kind"] ?? "web-app";
  if (!isCompanionKind(kind)) return error(400, "kind must be web-app");
  const label = labelField(body, "Web app");

  const userId = caller?.userId ?? randomId(ID_BYTES);
  const companionLabel = caller?.device.label ?? label;
  const result = await pairings(env).redeem(
    code,
    userId,
    companionLabel,
    clientAddress(request),
    now,
  );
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
  if (caller) {
    const enrolled = await users(env, userId).enroll(enrollment, now);
    // The caller's user lost its last device between the two steps.
    if (!enrolled) return unauthorized();
    return json({ watch });
  }
  const token = newToken(userId);
  const device = await users(env, userId).start(
    { deviceId: randomId(ID_BYTES), kind, label, tokenHash: await sha256(token) },
    enrollment,
    now,
  );
  return json({ watch, device, token }, { status: 201 });
}

/**
 * `POST /api/pairings/claim`: the watch polls with its claim secret until the
 * code is redeemed, then gets its own token. `Pairings` only says whose watch
 * it is; the user's own object turns the enrollment into a device, so a claim
 * cut short can be repeated, and a watch revoked or a user deleted meanwhile
 * stays gone.
 */
export async function claimPairing(request: Request, env: Env, now: number): Promise<Response> {
  const body = await readObject(request);
  const claimSecret = stringField(body, "claimSecret");
  if (!isClaimSecret(claimSecret)) return error(400, "claimSecret is malformed");
  const result = await pairings(env).claim(await sha256(claimSecret), clientAddress(request), now);
  switch (result.status) {
    case "rate-limited":
      return rateLimited(result.retryAfterSeconds);
    case "not-found":
      return error(404, "no such pairing, or it expired");
    case "pending":
      return json({
        status: "pending",
        expiresAt: isoTime(result.expiresAt),
        pollSeconds: CLAIM_POLL_SECONDS,
      });
    case "redeemed":
      break;
  }
  const token = newToken(result.userId);
  const device = await users(env, result.userId).claim(result.deviceId, await sha256(token), now);
  if (!device) return error(404, "no such pairing, or it expired");
  return json({ status: "paired", device, token, pairedWith: result.companionLabel });
}

/** `GET /api/devices`: the caller's user's devices. */
export async function listDevices(request: Request, env: Env, now: number): Promise<Response> {
  const caller = await authenticate(request, env, now);
  if (caller instanceof Response) return caller;
  const devices = await users(env, caller.userId).listDevices();
  return json({
    devices: devices.map((device) => ({ ...device, current: device.id === caller.device.id })),
  });
}

/** `DELETE /api/devices/{id}`: revokes a device of the caller's user, itself included. */
export async function revokeDevice(
  request: Request,
  env: Env,
  now: number,
  deviceId: string,
): Promise<Response> {
  const caller = await authenticate(request, env, now);
  if (caller instanceof Response) return caller;
  if (!isId(deviceId)) return error(404, "no such device");
  const revoked = await users(env, caller.userId).revokeDevice(deviceId);
  if (!revoked) return error(404, "no such device");
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
