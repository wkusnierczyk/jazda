import { escapeXml } from "./ojp";
import { child, children, textAt, type XmlElement } from "./xml";

// What the trip monitor sends back to OJP to refresh a stored trip: a `TripRefineRequest` carries
// the `TripResult` of an earlier answer (OJP 2.0 XSD, `TripRefineRequestGroup`; the platform's
// cookbook names the trip's id, each call's `TimetabledTime` and `siri:StopPointRef` as what it
// needs). The reader keeps only the planned values the XSD requires of a `TripResult`, and the
// writer puts them back in the XSD's order, so the request validates against the XSD whatever
// else the answer had. An answer missing something required gives no model: the trip is then
// refreshed by searching again (`TripMonitor`).

/** Where a walk starts or ends: a stop point, a stop place or a position, with its name. */
export interface RefinePlace {
  stopPointRef?: string;
  stopPlaceRef?: string;
  /** Longitude and latitude, as OJP wrote them. */
  geo?: [string, string];
  name: string;
}

/** A vehicle's call at a stop, with its planned values only. */
export interface RefineCall {
  ref: string;
  name: string;
  quay?: string;
  /** `TimetabledTime`s, as OJP wrote them. */
  arr?: string;
  dep?: string;
  order?: string;
}

export interface RefineService {
  operatingDay: string;
  journeyRef: string;
  lineRef: string;
  directionRef?: string;
  ptMode: string;
  modeName?: string;
  modeShortName?: string;
  published: string;
  destination?: string;
}

export interface RefineRide {
  kind: "timed";
  id: string;
  calls: RefineCall[];
  service: RefineService;
}

export interface RefineWalk {
  kind: "transfer" | "continuous";
  id: string;
  /** `TransferType`s of a transfer leg; empty for a continuous one. */
  types: string[];
  /** `PersonalMode` of a continuous leg. */
  mode?: string;
  start: RefinePlace;
  end: RefinePlace;
  duration: string;
}

export interface RefineTrip {
  resultId: string;
  tripId: string;
  duration: string;
  start: string;
  end: string;
  transfers: string;
  legs: (RefineRide | RefineWalk)[];
}

/** Thrown inside the reader when a required value is missing; never leaves this module. */
class Missing extends Error {}

function need(value: string | undefined, what: string): string {
  if (value === undefined) throw new Missing(what);
  return value;
}

function text(element: XmlElement | undefined, ...path: string[]): string | undefined {
  return textAt(element, ...path, "Text");
}

function readPlace(element: XmlElement | undefined): RefinePlace {
  if (!element) throw new Missing("a place");
  const place: RefinePlace = {
    name: need(text(element, "Name") ?? text(element, "StopPointName"), "a place's name"),
  };
  const stopPointRef = textAt(element, "StopPointRef");
  const stopPlaceRef = textAt(element, "StopPlaceRef");
  const lon = textAt(element, "GeoPosition", "Longitude");
  const lat = textAt(element, "GeoPosition", "Latitude");
  if (stopPointRef !== undefined) place.stopPointRef = stopPointRef;
  else if (stopPlaceRef !== undefined) place.stopPlaceRef = stopPlaceRef;
  else if (lon !== undefined && lat !== undefined) place.geo = [lon, lat];
  else throw new Missing("a place's reference");
  return place;
}

function readCall(element: XmlElement): RefineCall {
  const call: RefineCall = {
    ref: need(textAt(element, "StopPointRef"), "a call's StopPointRef"),
    name: need(text(element, "StopPointName"), "a call's StopPointName"),
  };
  const quay = text(element, "PlannedQuay");
  const arr = textAt(element, "ServiceArrival", "TimetabledTime");
  const dep = textAt(element, "ServiceDeparture", "TimetabledTime");
  const order = textAt(element, "Order");
  if (quay !== undefined) call.quay = quay;
  if (arr !== undefined) call.arr = arr;
  if (dep !== undefined) call.dep = dep;
  if (order !== undefined) call.order = order;
  return call;
}

function readService(element: XmlElement | undefined): RefineService {
  const service: RefineService = {
    operatingDay: need(textAt(element, "OperatingDayRef"), "OperatingDayRef"),
    journeyRef: need(textAt(element, "JourneyRef"), "JourneyRef"),
    lineRef: need(textAt(element, "LineRef"), "LineRef"),
    ptMode: need(textAt(element, "Mode", "PtMode"), "PtMode"),
    published: need(text(element, "PublishedServiceName"), "PublishedServiceName"),
  };
  const directionRef = textAt(element, "DirectionRef");
  const modeName = text(element, "Mode", "Name");
  const modeShortName = text(element, "Mode", "ShortName");
  const destination = text(element, "DestinationText");
  if (directionRef !== undefined) service.directionRef = directionRef;
  if (modeName !== undefined) service.modeName = modeName;
  if (modeShortName !== undefined) service.modeShortName = modeShortName;
  if (destination !== undefined) service.destination = destination;
  return service;
}

function readLeg(leg: XmlElement): RefineRide | RefineWalk {
  const id = need(textAt(leg, "Id"), "a leg's Id");
  const timed = child(leg, "TimedLeg");
  if (timed) {
    const board = child(timed, "LegBoard");
    const alight = child(timed, "LegAlight");
    if (!board || !alight) throw new Missing("LegBoard or LegAlight");
    return {
      kind: "timed",
      id,
      calls: [board, ...children(timed, "LegIntermediate"), alight].map(readCall),
      service: readService(child(timed, "Service")),
    };
  }
  const transfer = child(leg, "TransferLeg");
  const continuous = child(leg, "ContinuousLeg");
  const walk = transfer ?? continuous;
  if (!walk) throw new Missing("a leg's kind");
  const refined: RefineWalk = {
    kind: transfer ? "transfer" : "continuous",
    id,
    types: children(walk, "TransferType").map((type) => type.text.trim()),
    start: readPlace(child(walk, "LegStart")),
    end: readPlace(child(walk, "LegEnd")),
    duration: need(textAt(walk, "Duration") ?? textAt(leg, "Duration"), "a walk's Duration"),
  };
  const mode = textAt(walk, "Service", "PersonalMode");
  if (mode !== undefined) refined.mode = mode;
  if (refined.kind === "transfer" && refined.types.length === 0) {
    throw new Missing("a TransferType");
  }
  if (refined.kind === "continuous" && refined.mode === undefined) {
    throw new Missing("a PersonalMode");
  }
  return refined;
}

/** What a refresh sends back for this `TripResult`; `undefined` when OJP left out what it needs. */
export function readRefineTrip(result: XmlElement): RefineTrip | undefined {
  const trip = child(result, "Trip");
  try {
    return {
      resultId: need(textAt(result, "Id"), "the TripResult's Id"),
      tripId: need(textAt(trip, "Id"), "the Trip's Id"),
      duration: need(textAt(trip, "Duration"), "the Trip's Duration"),
      start: need(textAt(trip, "StartTime"), "StartTime"),
      end: need(textAt(trip, "EndTime"), "EndTime"),
      transfers: need(textAt(trip, "Transfers"), "Transfers"),
      legs: children(trip, "Leg").map(readLeg),
    };
  } catch (thrown) {
    if (thrown instanceof Missing) return undefined;
    throw thrown;
  }
}

// The writer. `el` writes one element with escaped text; `group` one with children.

function el(name: string, value: string | undefined): string {
  return value === undefined ? "" : `<${name}>${escapeXml(value)}</${name}>`;
}

function textEl(name: string, value: string | undefined): string {
  return value === undefined ? "" : `<${name}><Text>${escapeXml(value)}</Text></${name}>`;
}

function group(name: string, ...parts: string[]): string {
  return `<${name}>${parts.join("")}</${name}>`;
}

function writePlace(name: string, place: RefinePlace): string {
  const ref =
    place.stopPointRef !== undefined
      ? el("siri:StopPointRef", place.stopPointRef)
      : place.stopPlaceRef !== undefined
        ? el("StopPlaceRef", place.stopPlaceRef)
        : place.geo
          ? group(
              "GeoPosition",
              el("siri:Longitude", place.geo[0]),
              el("siri:Latitude", place.geo[1]),
            )
          : "";
  return group(name, ref, textEl("Name", place.name));
}

function writeCall(name: string, call: RefineCall): string {
  return group(
    name,
    el("siri:StopPointRef", call.ref),
    textEl("StopPointName", call.name),
    textEl("PlannedQuay", call.quay),
    call.arr === undefined ? "" : group("ServiceArrival", el("TimetabledTime", call.arr)),
    call.dep === undefined ? "" : group("ServiceDeparture", el("TimetabledTime", call.dep)),
    el("Order", call.order),
  );
}

function writeLeg(leg: RefineRide | RefineWalk): string {
  if (leg.kind === "timed") {
    const calls = leg.calls;
    const service = leg.service;
    return group(
      "Leg",
      el("Id", leg.id),
      group(
        "TimedLeg",
        ...calls.map((call, i) =>
          writeCall(
            i === 0 ? "LegBoard" : i === calls.length - 1 ? "LegAlight" : "LegIntermediate",
            call,
          ),
        ),
        group(
          "Service",
          el("OperatingDayRef", service.operatingDay),
          el("JourneyRef", service.journeyRef),
          el("siri:LineRef", service.lineRef),
          el("siri:DirectionRef", service.directionRef),
          group(
            "Mode",
            el("PtMode", service.ptMode),
            textEl("Name", service.modeName),
            textEl("ShortName", service.modeShortName),
          ),
          textEl("PublishedServiceName", service.published),
          textEl("DestinationText", service.destination),
        ),
      ),
    );
  }
  if (leg.kind === "transfer") {
    return group(
      "Leg",
      el("Id", leg.id),
      group(
        "TransferLeg",
        ...leg.types.map((type) => el("TransferType", type)),
        writePlace("LegStart", leg.start),
        writePlace("LegEnd", leg.end),
        el("Duration", leg.duration),
      ),
    );
  }
  return group(
    "Leg",
    el("Id", leg.id),
    group(
      "ContinuousLeg",
      writePlace("LegStart", leg.start),
      writePlace("LegEnd", leg.end),
      group("Service", el("PersonalMode", leg.mode)),
      el("Duration", leg.duration),
    ),
  );
}

/** The `TripResult` element for a `TripRefineRequest`. */
export function writeTripResult(trip: RefineTrip): string {
  return group(
    "TripResult",
    el("Id", trip.resultId),
    group(
      "Trip",
      el("Id", trip.tripId),
      el("Duration", trip.duration),
      el("StartTime", trip.start),
      el("EndTime", trip.end),
      el("Transfers", trip.transfers),
      ...trip.legs.map(writeLeg),
    ),
  );
}

