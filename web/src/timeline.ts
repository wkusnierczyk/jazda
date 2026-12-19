/**
 * What the screens read from a trip timeline or a connection's legs: pure functions of the legs
 * and the clock, as the watch derives them (`docs/trip-timeline.md`, *Phase*; `docs/architecture.md`,
 * *When the data counts as old*).
 */
import type { Leg, RideLeg, Timeline, TimePair, TransferLeg } from "./model";

export function rides(legs: readonly Leg[]): RideLeg[] {
  return legs.filter((leg): leg is RideLeg => leg.kind === "ride");
}

export function transfers(legs: readonly Leg[]): TransferLeg[] {
  return legs.filter((leg): leg is TransferLeg => leg.kind === "transfer");
}

/** A ride's boarding stop's departure; the contract requires it. */
export function boarding(ride: RideLeg): { name: string; pl: string | undefined; dep: TimePair; cancelled: boolean } {
  const stop = ride.stops[0];
  if (stop?.dep === undefined) throw new Error(`${ride.line}: no boarding stop with a departure`);
  return { name: stop.n, pl: stop.pl, dep: stop.dep, cancelled: stop.cancelled === true };
}

/** A ride's alighting stop's arrival; the contract requires it. */
export function alighting(ride: RideLeg): { name: string; pl: string | undefined; arr: TimePair; cancelled: boolean } {
  const stop = ride.stops[ride.stops.length - 1];
  if (stop?.arr === undefined) throw new Error(`${ride.line}: no alighting stop with an arrival`);
  return { name: stop.n, pl: stop.pl, arr: stop.arr, cancelled: stop.cancelled === true };
}

/** The trip's first departure and last arrival, `[planned, expected]`; the contract has a ride. */
export function span(legs: readonly Leg[]): { departs: TimePair; arrives: TimePair } {
  const all = rides(legs);
  const first = all[0];
  const last = all[all.length - 1];
  if (first === undefined || last === undefined) throw new Error("a timeline without a ride");
  return { departs: boarding(first).dep, arrives: alighting(last).arr };
}

/** How a transfer stands: enough time, tight (0 or 1 minute to spare), or missed. */
export type TransferState = "ok" | "tight" | "missed";

export function transferState(transfer: TransferLeg): TransferState {
  if (transfer.marginMin < 0) return "missed";
  return transfer.marginMin < 2 ? "tight" : "ok";
}

/** Whether a ride can no longer be taken as planned: cancelled, or its boarding or alighting stop not served. */
export function rideBroken(ride: RideLeg): boolean {
  return ride.cancelled === true || boarding(ride).cancelled || alighting(ride).cancelled;
}

/** A connection in a line: what a search result shows. */
export interface Summary {
  departs: TimePair;
  arrives: TimePair;
  /** Planned, from the first departure to the last arrival. */
  minutes: number;
  changes: number;
  /** Each ride as `IC 41 to Bergdorf`: its line and where the user gets off. */
  via: string[];
  /** The walk to the first stop, in minutes, if there is one. */
  walkBefore: number | undefined;
  transfers: { at: string; marginMin: number; state: TransferState }[];
  /** The lines with no live data. */
  noLiveData: string[];
  /** A ride cancelled, a stop not served, or a transfer missed. */
  broken: boolean;
}

export function summarize(legs: readonly Leg[]): Summary {
  const { departs, arrives } = span(legs);
  const all = rides(legs);
  const changes = transfers(legs).map((t) => ({ at: t.at, marginMin: t.marginMin, state: transferState(t) }));
  const first = legs[0];
  return {
    departs,
    arrives,
    minutes: Math.round((arrives[0] - departs[0]) / 60),
    changes: changes.length,
    via: all.map((ride) => `${ride.line} to ${alighting(ride).name}`),
    walkBefore: first?.kind === "walk" ? first.min : undefined,
    transfers: changes,
    noLiveData: all.filter((ride) => !ride.realtime).map((ride) => ride.line),
    broken: all.some(rideBroken) || changes.some((t) => t.state === "missed"),
  };
}

export type Phase = "before" | "riding" | "transfer" | "disrupted" | "arrived";

/** The trip's phase at `now` (Unix seconds), by `docs/trip-timeline.md`'s table: Disrupted wins over all but Arrived. */
export function phase(legs: readonly Leg[], now: number): Phase {
  const { departs, arrives } = span(legs);
  if (now >= arrives[1]) return "arrived";
  if (rides(legs).some(rideBroken) || transfers(legs).some((t) => t.marginMin < 0)) return "disrupted";
  if (now < departs[1]) return "before";
  const riding = rides(legs).some((ride) => now >= boarding(ride).dep[1] && now < alighting(ride).arr[1]);
  return riding ? "riding" : "transfer";
}

/** The data's age and how much to trust it: `live` in the monitored span, `old` there past a threshold, `plain` outside it. */
export interface Age {
  /** The clock less `fetchedAt`, in seconds: the age shown. */
  seconds: number;
  tone: "live" | "old" | "plain";
}

/** Amber past these, as the watch app's thresholds (`docs/architecture.md`, *When the data counts as old*). */
export const OLD_EARLY_S = 12 * 60;
export const OLD_LATE_S = 5 * 60;

/**
 * The age of a timeline at `now`, as the watch app judges it: amber only in the monitored span
 * (from 60 minutes before the first departure to the last arrival), past 12 minutes until 15
 * minutes before the first departure and past 5 after; counted from the latest of `fetchedAt`, the
 * start of that part of the span, and `since` (when this page started reading the trip), so a page
 * just opened is not amber before it has had its chance to fetch.
 */
export function age(timeline: Timeline, now: number, since: number): Age {
  const { departs, arrives } = span(timeline.legs);
  const seconds = Math.max(0, now - timeline.fetchedAt);
  const spanStart = departs[1] - 3600;
  const lateStart = departs[1] - 900;
  if (now < spanStart || now >= arrives[1]) return { seconds, tone: "plain" };
  const late = now >= lateStart;
  const counted = now - Math.max(timeline.fetchedAt, late ? lateStart : spanStart, since);
  return { seconds, tone: counted > (late ? OLD_LATE_S : OLD_EARLY_S) ? "old" : "live" };
}

/** When to read the active trip next, in ms from now: as the watch app times its fetches (`docs/architecture.md`, *The watch app*). */
export function nextReadMs(refreshAt: number | undefined, nowMs: number): number {
  if (refreshAt === undefined || !Number.isFinite(refreshAt) || refreshAt < 1577836800) return 5 * 60_000;
  const wait = (refreshAt + 15) * 1000 - nowMs;
  return Math.min(5 * 60_000, Math.max(30_000, wait));
}

/** The wait after `failures` failed reads in a row (1 the first): 30 s, doubled up to 5 minutes; a `429` starts at 60 s. */
export function retryMs(failures: number, status: number): number {
  const first = status === 429 ? 60_000 : 30_000;
  return Math.min(5 * 60_000, first * 2 ** Math.max(0, failures - 1));
}
