import {
  type Leg,
  LINE_MAX,
  MARGIN_LIMIT_MIN,
  NAME_MAX,
  type Pair,
  PLATFORM_MAX,
  type Ride,
  type Stop,
  type Timeline,
  type Transfer,
  WALK_MAX_MIN,
} from "./timeline";
import { OjpError } from "./ojp";
import { readRefineTrip, type RefineTrip } from "./refine";
import { at, child, children, textAt, type XmlElement } from "./xml";

// An OJP 2.0 `TripDelivery` read into trips, and a trip compacted into the timeline of
// contract/timeline.schema.json (docs/trip-timeline.md). Element names are those of the OJP 2.0
// XSD (github.com/VDVde/OJP) as opentransportdata.swiss writes them.

/** OJP's answer did not have the shape this reader needs. */
export class OjpFormatError extends Error {}

/**
 * What the log says of a failed call to OJP. An `OjpError`'s message is the client's own (a
 * status, problem codes, why the XML could not be read); an `OjpFormatError`'s names stops of the
 * user's trip, which logs never hold (docs/architecture.md, *Security and privacy*), so only its
 * kind is logged. Never the key.
 */
export function failureCause(thrown: OjpError | OjpFormatError): string {
  return thrown instanceof OjpError ? thrown.message : "an answer the timeline cannot carry";
}

/**
 * A time at a stop: timetabled, and live when the operator sent live data: the recorded time
 * once the vehicle has passed, else the estimated one.
 */
interface ServiceTime {
  planned: number;
  live: number | undefined;
}

/** A vehicle's call at a stop, as OJP gives it in `LegBoard`, `LegIntermediate`, `LegAlight`. */
export interface OjpStopCall {
  ref: string | undefined;
  name: string;
  quay: string | undefined;
  arr: ServiceTime | undefined;
  dep: ServiceTime | undefined;
  notServiced: boolean;
  /** Boarding, or alighting, is not allowed here on this journey. */
  noBoarding: boolean;
  noAlighting: boolean;
  position: { lat: number; lon: number } | undefined;
}

/** A `TimedLeg`: one vehicle, from boarding to alighting. */
export interface OjpRide {
  kind: "ride";
  line: string;
  dir: string;
  cancelled: boolean;
  journeyRef: string | undefined;
  operatingDay: string | undefined;
  calls: OjpStopCall[];
}

/** A `TransferLeg` or `ContinuousLeg`: on foot, for `seconds`, to `to`. */
export interface OjpWalk {
  kind: "walk";
  seconds: number;
  to: string;
}

export interface OjpTrip {
  /** The `TripResult`'s id, unique within one delivery. */
  id: string;
  legs: (OjpRide | OjpWalk)[];
  /** What a refresh sends back to OJP for this trip; `undefined` when OJP left out what it needs. */
  refine: RefineTrip | undefined;
  /**
   * OJP's `Infeasible` on the trip: it cannot be made, for delays or a transfer that cannot be
   * made. The timeline has no field for it; the monitor treats it as a change to act on.
   */
  infeasible: boolean;
}

export interface TripDelivery {
  /** When OJP answered, Unix seconds: the timeline's `fetchedAt`. */
  respondedAt: number;
  trips: OjpTrip[];
  /** Why each `TripResult` that could not be read was left out of `trips`. */
  skipped: string[];
}

const isoPattern =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * An `xs:dateTime` with its zone, in Unix seconds, any fraction dropped. `Date.parse` is not
 * used: it need not accept the seven decimals the platform writes.
 */
export function unixSeconds(text: string): number {
  const match = isoPattern.exec(text.trim());
  if (!match) throw new OjpFormatError(`not a time with a zone: ${text}`);
  const [, y, mo, d, h, mi, s, zone] = match;
  let seconds =
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) / 1000;
  if (zone && zone !== "Z") {
    const sign = zone.startsWith("-") ? -1 : 1;
    seconds -= sign * (Number(zone.slice(1, 3)) * 3600 + Number(zone.slice(4, 6)) * 60);
  }
  return seconds;
}

const durationPattern = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;

/**
 * An `xs:duration` of days, hours, minutes and seconds, in seconds, fraction kept: what is made
 * of it is rounded once, at the end, towards the safe side.
 */
export function durationSeconds(text: string): number {
  const match = durationPattern.exec(text.trim());
  if (!match || text.trim() === "P" || text.trim().endsWith("T")) {
    throw new OjpFormatError(`not a duration: ${text}`);
  }
  const [, d = "0", h = "0", m = "0", s = "0"] = match;
  return Number(d) * 86400 + Number(h) * 3600 + Number(m) * 60 + Number(s);
}

/** The text of an OJP `InternationalText` (the first `Text`). */
function international(element: XmlElement | undefined, ...path: string[]): string | undefined {
  return textAt(element, ...path, "Text");
}

/** An `xs:boolean` that is true: `true` or `1`. */
function isTrue(element: XmlElement | undefined, name: string): boolean {
  const value = textAt(element, name);
  return value === "true" || value === "1";
}

function serviceTime(element: XmlElement | undefined): ServiceTime | undefined {
  if (!element) return undefined;
  const planned = textAt(element, "TimetabledTime");
  if (planned === undefined) throw new OjpFormatError("a service time without TimetabledTime");
  const live = textAt(element, "RecordedAtTime") ?? textAt(element, "EstimatedTime");
  return {
    planned: unixSeconds(planned),
    live: live === undefined ? undefined : unixSeconds(live),
  };
}

function geoPosition(element: XmlElement | undefined): { lat: number; lon: number } | undefined {
  const lat = Number(textAt(element, "Latitude"));
  const lon = Number(textAt(element, "Longitude"));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  return { lat, lon };
}

/** The coordinates of every stop point and stop place in the response's context, by reference. */
function placePositions(delivery: XmlElement): Map<string, { lat: number; lon: number }> {
  const positions = new Map<string, { lat: number; lon: number }>();
  for (const place of children(at(delivery, "TripResponseContext", "Places"), "Place")) {
    const position = geoPosition(child(place, "GeoPosition"));
    if (!position) continue;
    const ref = textAt(place, "StopPoint", "StopPointRef") ?? textAt(place, "StopPlace", "StopPlaceRef");
    if (ref !== undefined) positions.set(ref, position);
  }
  return positions;
}

function readCall(
  element: XmlElement,
  positions: ReadonlyMap<string, { lat: number; lon: number }>,
): OjpStopCall {
  const ref = textAt(element, "StopPointRef");
  const name = international(element, "StopPointName");
  if (name === undefined) throw new OjpFormatError("a call without StopPointName");
  return {
    ref,
    name,
    quay: international(element, "EstimatedQuay") ?? international(element, "PlannedQuay"),
    arr: serviceTime(child(element, "ServiceArrival")),
    dep: serviceTime(child(element, "ServiceDeparture")),
    notServiced: isTrue(element, "NotServicedStop"),
    noBoarding: isTrue(element, "NoBoardingAtStop"),
    noAlighting: isTrue(element, "NoAlightingAtStop"),
    position:
      geoPosition(child(element, "GeoPosition")) ??
      (ref === undefined ? undefined : positions.get(ref)),
  };
}

/**
 * The line as signed. OJP's `PublishedServiceName` is `IC8`, `S20`, `NJ 490` for trains and the
 * bare number for buses and trams, with the mode's short name (`IC`, `S`, `B`, `T`) beside it:
 * a train's number is spaced from its category (`IC 8`), and a bus's or tram's gets its mode
 * (`Bus 512`, `Tram 11`). Without a published name, the short name alone.
 */
export function lineName(service: XmlElement | undefined): string {
  const published = international(service, "PublishedServiceName") ?? "";
  const short = international(service, "Mode", "ShortName") ?? "";
  const mode = textAt(service, "Mode", "PtMode") ?? "";
  let line: string;
  if (/^\d+$/.test(published)) {
    const word: Record<string, string> = { bus: "Bus", tram: "Tram", trolleyBus: "Bus" };
    line = `${word[mode] ?? short} ${published}`.trim();
  } else if (published !== "") {
    line =
      short !== "" && published.startsWith(short) && /^\d/.test(published.slice(short.length))
        ? `${short} ${published.slice(short.length)}`
        : published;
  } else {
    line = short !== "" ? short : (international(service, "Mode", "Name") ?? "?");
  }
  return truncate(line, LINE_MAX);
}

function readRide(
  timed: XmlElement,
  positions: ReadonlyMap<string, { lat: number; lon: number }>,
): OjpRide {
  const board = child(timed, "LegBoard");
  const alight = child(timed, "LegAlight");
  if (!board || !alight) throw new OjpFormatError("a TimedLeg without LegBoard or LegAlight");
  const calls = [board, ...children(timed, "LegIntermediate"), alight].map((element) =>
    readCall(element, positions),
  );
  const service = child(timed, "Service");
  return {
    kind: "ride",
    line: lineName(service),
    dir: international(service, "DestinationText") ?? calls[calls.length - 1]?.name ?? "?",
    cancelled: isTrue(service, "Cancelled"),
    journeyRef: textAt(service, "JourneyRef"),
    operatingDay: textAt(service, "OperatingDayRef"),
    calls,
  };
}

/**
 * OJP's `TransferType`s the timeline can carry: the changes made on foot, and the two that only
 * say the connection is kept. Any other (`taxi`, `shuttle`, `parkAndRide`, ...) is a means the
 * timeline has no leg for, even beside a walk.
 */
const FOOT_TRANSFERS = new Set([
  "walk",
  "remainInVehicle",
  "changeWithinVehicle",
  "protectedConnection",
  "guaranteedConnection",
]);

function readWalk(leg: XmlElement, walk: XmlElement): OjpWalk {
  if (walk.name === "ContinuousLeg") {
    const mode = textAt(walk, "Service", "PersonalMode");
    if (mode !== "foot") throw new OjpFormatError(`a ContinuousLeg by ${mode ?? "another mode"}`);
  } else {
    const types = children(walk, "TransferType").map((type) => type.text.trim());
    const other = types.filter((type) => !FOOT_TRANSFERS.has(type));
    if (other.length > 0) throw new OjpFormatError(`a TransferLeg by ${other.join(" and ")}`);
  }
  // A transfer's `Duration` is its `WalkDuration` and its `BufferTime` (a check-in, say), which
  // the user cannot spend: the walk is both, when OJP gives them apart.
  const walkPart = textAt(walk, "WalkDuration");
  const buffer = textAt(walk, "BufferTime");
  const whole = textAt(walk, "Duration") ?? textAt(leg, "Duration");
  if (walkPart === undefined && whole === undefined) {
    throw new OjpFormatError(`a ${walk.name} without Duration`);
  }
  const end = child(walk, "LegEnd");
  const to =
    international(end, "Name") ??
    international(end, "StopPointName") ??
    international(end, "StopPlaceName") ??
    "?";
  const seconds =
    walkPart === undefined
      ? durationSeconds(whole ?? "")
      : durationSeconds(walkPart) + (buffer === undefined ? 0 : durationSeconds(buffer));
  return { kind: "walk", seconds, to };
}

/**
 * The trips of an OJP 2.0 response to a `TripRequest`, or with `OJPTripRefineDelivery` to a
 * `TripRefineRequest`, whose trips have the same shape.
 */
export function readTripDelivery(
  root: XmlElement,
  name: "OJPTripDelivery" | "OJPTripRefineDelivery" = "OJPTripDelivery",
): TripDelivery {
  const delivery = at(root, "OJPResponse", "ServiceDelivery", name);
  if (!delivery) throw new OjpFormatError(`no ${name}`);
  const stamp =
    textAt(delivery, "ResponseTimestamp") ??
    textAt(root, "OJPResponse", "ServiceDelivery", "ResponseTimestamp");
  if (stamp === undefined) throw new OjpFormatError("no ResponseTimestamp");
  const positions = placePositions(delivery);
  const trips: OjpTrip[] = [];
  const skipped: string[] = [];
  // One trip written in a shape this reader cannot take does not sink the others.
  for (const result of children(delivery, "TripResult")) {
    try {
      trips.push(readTrip(result, positions));
    } catch (thrown) {
      if (!(thrown instanceof OjpFormatError)) throw thrown;
      skipped.push(thrown.message);
    }
  }
  return { respondedAt: unixSeconds(stamp), trips, skipped };
}

function readTrip(
  result: XmlElement,
  positions: ReadonlyMap<string, { lat: number; lon: number }>,
): OjpTrip {
  const trip = child(result, "Trip");
  const id = textAt(result, "Id") ?? textAt(trip, "Id");
  if (!trip || id === undefined) throw new OjpFormatError("a TripResult without Trip or Id");
  const legs = children(trip, "Leg").map((leg) => {
    const timed = child(leg, "TimedLeg");
    if (timed) return readRide(timed, positions);
    const walk = child(leg, "TransferLeg") ?? child(leg, "ContinuousLeg");
    if (walk) return readWalk(leg, walk);
    throw new OjpFormatError("a Leg that is neither timed, transfer nor continuous");
  });
  // A trip OJP marks `Cancelled` cancels every ride of it, which the timeline carries.
  if (isTrue(trip, "Cancelled")) {
    for (const leg of legs) if (leg.kind === "ride") leg.cancelled = true;
  }
  return { id, legs, refine: readRefineTrip(result), infeasible: isTrue(trip, "Infeasible") };
}

/** At most `max` code points, as the schema counts them. */
function truncate(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join("");
}

/** A platform the schema can carry; a longer one is left out rather than cut. */
function platform(quay: string | undefined): string | undefined {
  return quay !== undefined && Array.from(quay).length <= PLATFORM_MAX ? quay : undefined;
}

function roundCoordinate(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}

/**
 * Whether the user cannot use this call as the ride does: the vehicle no longer serves it, or
 * it is the boarding stop and boarding is barred, or the alighting stop and alighting is.
 */
function barred(call: OjpStopCall, index: number, calls: OjpStopCall[]): boolean {
  return (
    call.notServiced ||
    (index === 0 && call.noBoarding) ||
    (index === calls.length - 1 && call.noAlighting)
  );
}

function compactRide(ride: OjpRide): Ride {
  const first = ride.calls[0];
  const last = ride.calls[ride.calls.length - 1];
  if (ride.calls.length < 2 || !first?.dep || !last?.arr) {
    throw new OjpFormatError("a ride needs a boarding departure and an alighting arrival");
  }
  const realtime =
    ride.cancelled ||
    ride.calls.some(
      (call, i) =>
        barred(call, i, ride.calls) || call.arr?.live !== undefined || call.dep?.live !== undefined,
    );
  // A time OJP gives no live value for keeps the last delay known before it on this ride, and
  // no expected time comes before the one before it: the contract's expected times never go
  // backwards within a ride.
  let delay = 0;
  let lastExpected = -Infinity;
  const pair = (time: ServiceTime): Pair => {
    if (!realtime) return [time.planned, time.planned];
    let expected = time.planned + delay;
    if (time.live !== undefined) {
      expected = time.live;
      delay = time.live - time.planned;
    }
    expected = Math.max(expected, lastExpected);
    lastExpected = expected;
    return [time.planned, expected];
  };
  const stops = ride.calls.map((call, i): Stop => {
    // The boarding stop's arrival is not sent, but its live time still sets the delay its
    // departure starts from.
    if (i === 0 && call.arr) pair(call.arr);
    const stop: Stop = { n: truncate(call.name, NAME_MAX) };
    const pl = platform(call.quay);
    if (pl !== undefined) stop.pl = pl;
    if (i > 0) {
      if (!call.arr) throw new OjpFormatError(`no arrival at ${call.name}`);
      stop.arr = pair(call.arr);
    }
    if (i < ride.calls.length - 1) {
      if (!call.dep) throw new OjpFormatError(`no departure at ${call.name}`);
      stop.dep = pair(call.dep);
    }
    if (call.position) {
      stop.lat = roundCoordinate(call.position.lat);
      stop.lon = roundCoordinate(call.position.lon);
    }
    if (barred(call, i, ride.calls)) stop.cancelled = true;
    return stop;
  });
  return {
    kind: "ride",
    line: ride.line,
    dir: truncate(ride.dir, NAME_MAX),
    realtime,
    ...(ride.cancelled ? { cancelled: true as const } : {}),
    stops,
  };
}

export interface CompactOptions {
  /**
   * The user's pace, as a factor on OJP's walking times: 1 walks as OJP plans, 1.25 takes a
   * quarter longer. The platform ignores the request's `WalkSpeed`, so the backend scales.
   */
  pace?: number;
  /** How often the transfer at `index` (0 for the first) held, from history; none by default. */
  heldPct?: (index: number, transfer: Transfer) => number | undefined;
}

/**
 * The timeline's legs for one trip. Walks before the first ride and after the last become walk
 * legs, timed at the user's pace and rounded up to whole minutes; everything between two rides,
 * on foot, is that transfer's walk and is counted in its `marginMin`, never sent as a walk
 * (docs/trip-timeline.md, *A transfer*).
 */
export function compactLegs(trip: OjpTrip, options: CompactOptions = {}): Leg[] {
  const pace = options.pace ?? 1;
  const legs: Leg[] = [];
  let walkSeconds = 0;
  let walkTo: string | undefined;
  let previous: Ride | undefined;
  let transfers = 0;
  const flushWalk = (): void => {
    if (walkTo !== undefined && walkSeconds > 0) {
      const min = Math.min(WALK_MAX_MIN, Math.ceil((walkSeconds * pace) / 60));
      legs.push({ kind: "walk", to: truncate(walkTo, NAME_MAX), min });
    }
  };
  for (const leg of trip.legs) {
    if (leg.kind === "walk") {
      walkSeconds += leg.seconds;
      walkTo = leg.to;
      continue;
    }
    const ride = compactRide(leg);
    if (previous) {
      legs.push(transfer(previous, ride, walkSeconds * pace, transfers++, options));
    } else {
      flushWalk();
    }
    legs.push(ride);
    previous = ride;
    walkSeconds = 0;
    walkTo = undefined;
  }
  if (!previous) throw new OjpFormatError("a trip without a ride");
  flushWalk();
  checkPlannedTimes(legs);
  return legs;
}

/** The contract's first and last time (contract/timeline.schema.json, `time`). */
const TIME_MIN = 1577836800;
const TIME_MAX = 2147483647;

/**
 * Refuses what the contract would: a time outside its range, or planned times going backwards
 * along the trip. Expected times are kept in order within each ride by `compactRide`.
 */
function checkPlannedTimes(legs: Leg[]): void {
  let last = -Infinity;
  for (const leg of legs) {
    if (leg.kind !== "ride") continue;
    for (const stop of leg.stops) {
      for (const pair of [stop.arr, stop.dep]) {
        if (!pair) continue;
        if (pair.some((time) => time < TIME_MIN || time > TIME_MAX)) {
          throw new OjpFormatError(`a time at ${stop.n} outside the contract's range`);
        }
        if (pair[0] < last) throw new OjpFormatError(`planned times go backwards at ${stop.n}`);
        last = pair[0];
      }
    }
  }
}

function transfer(
  before: Ride,
  after: Ride,
  walkSeconds: number,
  index: number,
  options: CompactOptions,
): Transfer {
  const arrival = before.stops[before.stops.length - 1];
  const departure = after.stops[0];
  if (!arrival?.arr || !departure?.dep) throw new OjpFormatError("a transfer without its times");
  const spare = Math.floor((departure.dep[1] - arrival.arr[1] - walkSeconds) / 60);
  if (spare < -MARGIN_LIMIT_MIN) {
    throw new OjpFormatError(`a transfer at ${arrival.n} missed by more than a day`);
  }
  // Keys in the contract's order: at, fromPl, toPl, marginMin, heldPct.
  const leg: Transfer = {
    kind: "transfer",
    at: arrival.n,
    ...(arrival.pl === undefined ? {} : { fromPl: arrival.pl }),
    ...(departure.pl === undefined ? {} : { toPl: departure.pl }),
    marginMin: Math.min(MARGIN_LIMIT_MIN, spare),
  };
  const held = options.heldPct?.(index, leg);
  if (held !== undefined) leg.heldPct = Math.max(0, Math.min(100, Math.round(held)));
  return leg;
}

export interface TimelineHeader {
  tripId: string;
  rev: number;
  fetchedAt: number;
}

/** The whole timeline of one trip. */
export function compactTrip(
  trip: OjpTrip,
  header: TimelineHeader,
  options: CompactOptions = {},
): Timeline {
  return { v: 1, ...header, legs: compactLegs(trip, options) };
}
