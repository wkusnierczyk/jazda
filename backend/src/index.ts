import { version } from "../package.json";
import { claimPairing, createPairing, listDevices, redeemPairing, revokeDevice } from "./api";
import { error, HttpError, json, methodNotAllowed } from "./http";

export { Pairings } from "./pairings";
export { User } from "./user";

/** The body of `GET /api/health`: liveness and the release this Worker was built from. */
export interface Health {
  status: "ok";
  version: string;
}

function health(request: Request): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return methodNotAllowed("GET, HEAD");
  }
  const body: Health = { status: "ok", version };
  return json(body);
}

type Handler = (request: Request, env: Env, now: number) => Promise<Response>;

function only(method: string, handler: Handler): Handler {
  return (request, env, now) =>
    request.method === method
      ? handler(request, env, now)
      : Promise.resolve(methodNotAllowed(method));
}

const routes: ReadonlyMap<string, Handler> = new Map([
  ["/api/pairings", only("POST", createPairing)],
  ["/api/pairings/redeem", only("POST", redeemPairing)],
  ["/api/pairings/claim", only("POST", claimPairing)],
  ["/api/devices", only("GET", listDevices)],
]);

const devicePath = /^\/api\/devices\/([^/]+)$/;

async function route(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/health") return health(request);
  const now = Date.now();
  const handler = routes.get(pathname);
  if (handler) return handler(request, env, now);
  const deviceId = devicePath.exec(pathname)?.[1];
  if (deviceId !== undefined) {
    return only("DELETE", (r, e, n) => revokeDevice(r, e, n, deviceId))(request, env, now);
  }
  return error(404, "not found");
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (thrown) {
      if (thrown instanceof HttpError) return thrown.response;
      throw thrown;
    }
  },
} satisfies ExportedHandler<Env>;
