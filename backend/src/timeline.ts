// The trip timeline, format version 1: the shape of contract/timeline.schema.json, which
// docs/trip-timeline.md explains field by field. The backend writes it; the watch and the
// companions read it. Times are Unix seconds, UTC.

/** `[planned, expected]`, Unix seconds. */
export type Pair = [number, number];

export interface Walk {
  kind: "walk";
  to: string;
  min: number;
}

export interface Stop {
  n: string;
  pl?: string;
  arr?: Pair;
  dep?: Pair;
  lat?: number;
  lon?: number;
  cancelled?: true;
}

export interface Ride {
  kind: "ride";
  line: string;
  dir: string;
  realtime: boolean;
  cancelled?: true;
  stops: Stop[];
}

export interface Transfer {
  kind: "transfer";
  at: string;
  fromPl?: string;
  toPl?: string;
  marginMin: number;
  heldPct?: number;
}

export type Leg = Walk | Ride | Transfer;

export interface Timeline {
  v: 1;
  tripId: string;
  rev: number;
  fetchedAt: number;
  legs: Leg[];
}

/** The schema's limits on strings, in code points. */
export const NAME_MAX = 64;
export const LINE_MAX = 16;
export const PLATFORM_MAX = 8;
/** The schema's limits on numbers. */
export const WALK_MAX_MIN = 600;
export const MARGIN_LIMIT_MIN = 1440;
