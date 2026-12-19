/**
 * What the backend sends, as the web app reads it (`docs/api.md`, `docs/trip-timeline.md`,
 * `contract/timeline.schema.json`). Types only: the backend is the one writer, and a reader ignores
 * a field it does not know.
 */

/** `[planned, expected]`, Unix seconds. */
export type TimePair = readonly [number, number];

export interface Stop {
  n: string;
  pl?: string;
  arr?: TimePair;
  dep?: TimePair;
  lat?: number;
  lon?: number;
  cancelled?: true;
}

export interface WalkLeg {
  kind: "walk";
  to: string;
  min: number;
}

export interface RideLeg {
  kind: "ride";
  line: string;
  dir: string;
  realtime: boolean;
  cancelled?: true;
  stops: readonly Stop[];
}

export interface TransferLeg {
  kind: "transfer";
  at: string;
  fromPl?: string;
  toPl?: string;
  marginMin: number;
  heldPct?: number;
}

export type Leg = WalkLeg | RideLeg | TransferLeg;

/** The trip timeline, format version 1. */
export interface Timeline {
  v: number;
  tripId: string;
  rev: number;
  fetchedAt: number;
  legs: readonly Leg[];
}

/** The one format version this build reads. */
export const TIMELINE_VERSION = 1;

export interface Device {
  id: string;
  kind: string;
  label: string;
  createdAt: string;
  lastSeenAt: string | null;
  current?: boolean;
}

/** A stop a stop search found. `ref` is opaque, passed back as `from` or `to`. */
export interface StopMatch {
  ref: string;
  name: string;
  lat?: number;
  lon?: number;
}

/** A connection a trip search found: the timeline's legs, and the `ref` that stores it as a trip. */
export interface Connection {
  ref: string;
  legs: readonly Leg[];
}

/** A stored trip, as listed. */
export interface TripSummary {
  id: string;
  from: string;
  to: string;
  departsAt: string;
  arrivesAt: string;
  active: boolean;
}
