import { version } from "../package.json";
import { claimPairing, createPairing, listDevices, redeemPairing, revokeDevice } from "./api";
import { error, HttpError, json, methodNotAllowed } from "./http";
import { searchStops, searchTrips } from "./search";
import {
  clearActiveTrip,
  createTrip,
  deleteTrip,
  listTrips,
  readActiveTrip,
  readTrip,
  setActiveTrip,
} from "./store";

export { Budget } from "./budget";
export { Pairings } from "./pairings";
export { Trip } from "./trip";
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

type Handler = (request: Request, env: Env) => Promise<Response>;

function only(method: string, handler: Handler): Handler {
  return (request, env) =>
    request.method === method ? handler(request, env) : Promise.resolve(methodNotAllowed(method));
}

/** One handler for each method a path takes; any other method is `405` with them listed. */
function byMethod(handlers: Readonly<Record<string, Handler>>): Handler {
  return (request, env) => {
    const handler = handlers[request.method];
    if (handler) return handler(request, env);
    return Promise.resolve(methodNotAllowed(Object.keys(handlers).join(", ")));
  };
}

const routes: ReadonlyMap<string, Handler> = new Map([
  ["/api/pairings", only("POST", createPairing)],
  ["/api/pairings/redeem", only("POST", redeemPairing)],
  ["/api/pairings/claim", only("POST", claimPairing)],
  ["/api/devices", only("GET", listDevices)],
  ["/api/stops/search", only("POST", searchStops)],
  ["/api/trips/search", only("POST", searchTrips)],
  ["/api/trips", byMethod({ GET: listTrips, POST: createTrip })],
  [
    "/api/trips/active",
    byMethod({ GET: readActiveTrip, PUT: setActiveTrip, DELETE: clearActiveTrip }),
  ],
]);

const devicePath = /^\/api\/devices\/([^/]+)$/;
const tripPath = /^\/api\/trips\/([^/]+)$/;

async function route(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/health") return health(request);
  const handler = routes.get(pathname);
  if (handler) return handler(request, env);
  const deviceId = devicePath.exec(pathname)?.[1];
  if (deviceId !== undefined) {
    return only("DELETE", (r, e) => revokeDevice(r, e, deviceId))(request, env);
  }
  const tripId = tripPath.exec(pathname)?.[1];
  if (tripId !== undefined) {
    return byMethod({
      GET: (r, e) => readTrip(r, e, tripId),
      DELETE: (r, e) => deleteTrip(r, e, tripId),
    })(request, env);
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
