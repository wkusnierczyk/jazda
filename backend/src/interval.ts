import { IDLE_INTERVAL_MS, REFRESH } from "./config";
import type { Leg, Pair, Ride } from "./timeline";

// When the trip monitor refreshes a trip next (docs/architecture.md, *The refresh interval*): a
// pure function of the stored timeline, the time of the last attempt, whether the last refresh
// showed a change an alert would act on, and the clock. Times here are milliseconds; the
// timeline's are seconds, and its expected times are the ones that count.

/** When to refresh next; `urgent` when that falls in a decision window or the like. */
export interface RefreshPlan {
  at: number;
  urgent: boolean;
}

interface Times {
  /** The expected first departure and last arrival. */
  firstDep: number;
  lastArr: number;
  /** The decision windows, `[start, end)`. */
  windows: [number, number][];
  /** Each departure, transfer and alighting, expected and planned, in order. */
  events: { expected: number; planned: number }[];
}

function ms(pair: Pair | undefined): [number, number] | undefined {
  return pair === undefined ? undefined : [pair[0] * 1000, pair[1] * 1000];
}

function times(legs: Leg[]): Times | null {
  const rides = legs.filter((leg): leg is Ride => leg.kind === "ride");
  const first = ms(rides[0]?.stops[0]?.dep);
  const lastRide = rides[rides.length - 1];
  const last = ms(lastRide?.stops[lastRide.stops.length - 1]?.arr);
  if (!first || !last) return null;
  const window = REFRESH.decisionWindow;
  const windows: [number, number][] = [[first[1] - window, first[1]]];
  const events = [{ planned: first[0], expected: first[1] }];
  for (let i = 1; i < rides.length; i++) {
    const before = rides[i - 1];
    const arrival = ms(before?.stops[before.stops.length - 1]?.arr);
    const departure = ms(rides[i]?.stops[0]?.dep);
    if (!arrival || !departure) continue;
    windows.push([arrival[1] - window, Math.max(arrival[1], departure[1])]);
    events.push({ planned: arrival[0], expected: arrival[1] });
    events.push({ planned: departure[0], expected: departure[1] });
  }
  windows.push([last[1] - window, last[1]]);
  events.push({ planned: last[0], expected: last[1] });
  return { firstDep: first[1], lastArr: last[1], windows, events };
}

/** The expected last arrival, in milliseconds; `null` for a timeline without a ride's times. */
export function lastArrival(legs: Leg[]): number | null {
  return times(legs)?.lastArr ?? null;
}

/**
 * `IDLE_INTERVAL_MS` after `now` (milliseconds), in Unix seconds as the watch's read gives
 * `refreshAt`: the watch's next fetch outside the monitored span, or before it when nothing comes
 * sooner (`Trip.readWithRefresh`).
 */
export function idleRefreshAt(now: number): number {
  return Math.ceil((now + IDLE_INTERVAL_MS) / 1000);
}

/**
 * The start of the monitored span, `REFRESH.monitorBefore` the expected first departure, in
 * milliseconds; `null` for a timeline without a ride's times.
 */
export function spanStart(legs: Leg[]): number | null {
  const t = times(legs);
  return t ? t.firstDep - REFRESH.monitorBefore : null;
}

/**
 * When the monitor refreshes next, `null` once the trip has arrived. `lastAttempt` is when it
 * last called open data, or stored the trip; `pendingChange` whether that refresh showed a change
 * an alert would act on, which the next refresh, a minute later at most, confirms or clears.
 * The time returned is never sooner than a minute after `lastAttempt`, and may be in the past:
 * the refresh is then due.
 */
export function planRefresh(
  legs: Leg[],
  lastAttempt: number,
  pendingChange: boolean,
  now: number,
): RefreshPlan | null {
  const t = times(legs);
  if (!t || now >= t.lastArr) return null;
  const earliest = lastAttempt + REFRESH.urgent;
  const monitorStart = t.firstDep - REFRESH.monitorBefore;
  const rideStart = t.firstDep - REFRESH.rideBefore;
  if (now < monitorStart && !pendingChange) {
    return { at: Math.max(monitorStart, earliest), urgent: false };
  }
  const inWindow = t.windows.some(([start, end]) => now >= start && now < end);
  const next = t.events.find((event) => event.expected >= now);
  const delayed = next !== undefined && next.expected - next.planned >= REFRESH.delayed;
  let interval: number;
  let urgent = false;
  if (pendingChange || (now >= rideStart && (inWindow || delayed))) {
    interval = REFRESH.urgent;
    urgent = true;
  } else if (now < rideStart) {
    interval = REFRESH.routineEarly;
  } else {
    interval = REFRESH.routine;
  }
  // A shorter interval starts at its window's start, not at the end of the longer one.
  const boundaries = [rideStart, ...t.windows.map(([start]) => start)].filter((b) => b > now);
  const boundary = boundaries.length > 0 ? Math.min(...boundaries) : Infinity;
  const at = Math.min(lastAttempt + interval, boundary);
  return { at: Math.max(at, earliest), urgent };
}

/** Whether `next` shows a change an alert would act on: a cancellation, a platform, a missed transfer. */
export function alertChange(previous: Leg[], next: Leg[]): boolean {
  if (previous.length !== next.length) return true;
  return next.some((leg, i) => {
    const before = previous[i];
    if (before?.kind !== leg.kind) return true;
    if (leg.kind === "transfer" && before.kind === "transfer") {
      return (
        leg.fromPl !== before.fromPl ||
        leg.toPl !== before.toPl ||
        (leg.marginMin < 0 && before.marginMin >= 0)
      );
    }
    if (leg.kind === "ride" && before.kind === "ride") {
      if (leg.cancelled === true && before.cancelled !== true) return true;
      if (leg.stops.length !== before.stops.length) return true;
      return leg.stops.some((stop, j) => {
        const was = before.stops[j];
        return stop.pl !== was?.pl || (stop.cancelled === true && was?.cancelled !== true);
      });
    }
    return false;
  });
}
