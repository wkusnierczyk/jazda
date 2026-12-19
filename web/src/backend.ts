/**
 * The backend's endpoints the screens call, typed (`docs/api.md`). Each is one `Api.request`; a
 * failure is the `ApiError` it throws, which `errors.ts` turns into words.
 */
import type { Api, Health } from "./api";
import type { Connection, Device, StopMatch, Timeline, TripSummary } from "./model";

export interface Redeemed {
  watch: { id: string; kind: string; label: string };
  /** Only when this browser had no token: it is now the first device of a new user. */
  device?: Device;
  token?: string;
}

export interface TripSearch {
  from: string;
  to: string;
  /** ISO 8601; now when absent. */
  at?: string;
  arriveBy: boolean;
}

export interface Stored {
  trip: TripSummary;
  timeline: Timeline;
}

export interface ActiveTrip {
  timeline: Timeline | null;
  refreshAt: number;
}

export interface Backend {
  health(): Promise<Health>;
  /** Submits the watch's code: without a token, this browser becomes a new user's first device. */
  redeem(code: string, label: string | undefined): Promise<Redeemed>;
  devices(): Promise<Device[]>;
  revoke(id: string): Promise<void>;
  searchStops(query: string): Promise<StopMatch[]>;
  searchTrips(search: TripSearch): Promise<Connection[]>;
  /** Stores a connection as a trip and makes it the active one. */
  follow(ref: string): Promise<Stored>;
  activeTrip(): Promise<ActiveTrip>;
  trips(): Promise<TripSummary[]>;
  /** Makes a stored trip the active one, or none. */
  setActive(id: string | null): Promise<void>;
  deleteTrip(id: string): Promise<void>;
}

export function createBackend(api: Api): Backend {
  const id = (value: string) => encodeURIComponent(value);
  return {
    health: () => api.health(),
    redeem: (code, label) =>
      api.request<Redeemed>("POST", "/api/pairings/redeem", label === undefined ? { code } : { code, label }),
    devices: () => api.request<{ devices: Device[] }>("GET", "/api/devices").then((body) => body.devices),
    revoke: (device) => api.request<undefined>("DELETE", `/api/devices/${id(device)}`),
    searchStops: (query) =>
      api.request<{ stops: StopMatch[] }>("POST", "/api/stops/search", { query }).then((body) => body.stops),
    searchTrips: (search) =>
      api
        .request<{ connections: Connection[] }>("POST", "/api/trips/search", search)
        .then((body) => body.connections),
    follow: (ref) => api.request<Stored>("POST", "/api/trips", { ref, active: true }),
    activeTrip: () => api.request<ActiveTrip>("GET", "/api/trips/active"),
    trips: () => api.request<{ trips: TripSummary[] }>("GET", "/api/trips").then((body) => body.trips),
    setActive: (trip) => api.request<undefined>("PUT", "/api/trips/active", { id: trip }),
    deleteTrip: (trip) => api.request<undefined>("DELETE", `/api/trips/${id(trip)}`),
  };
}
