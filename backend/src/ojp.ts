import {
  OJP_ENDPOINT,
  OJP_MAX_RESPONSE_BYTES,
  OJP_STOP_RESULTS,
  OJP_TIMEOUT_MS,
  OJP_TRIP_RESULTS,
} from "./config";
import { descendants, readXmlStream, XmlError, type XmlElement } from "./xml";

// The client of Open Journey Planner 2.0 on opentransportdata.swiss: every service is one POST of
// an XML request to one endpoint, with the API key as a bearer token
// (https://opentransportdata.swiss/en/cookbook/open-journey-planner-ojp/). The key is passed in
// by the caller from the Worker's secret `OJP_API_KEY` and goes nowhere but that header: it is
// never logged, nor put in an error.

/** Why a call to OJP gave no usable answer. */
export type OjpFailure =
  /** The platform refused us for its rate limit (429). */
  | "rate-limited"
  /** Any other failure: network, timeout, a status other than 200, a body that is not OJP XML. */
  | "unavailable";

export class OjpError extends Error {
  constructor(
    readonly failure: OjpFailure,
    message: string,
  ) {
    super(message);
  }
}

/** Subtrees of an OJP response that nothing here reads: track geometry, notes, occupancy. */
const SKIPPED = new Set([
  "LegTrack",
  "LegProjection",
  "PathGuidance",
  "Attribute",
  "ExpectedDepartureOccupancy",
  "ExpectedDepartureCapacities",
  "Situations",
  "SituationFullRefs",
  "PrivateCode",
]);

export interface OjpCall {
  apiKey: string;
  /** The `RequestorRef`: who asks, ending in `_test`, `_int` or `_prod` as the platform asks. */
  requestorRef: string;
  /** The request's time; the platform wants it in every request. */
  now: Date;
}

/** XML text with the five predefined entities escaped. */
export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function envelope(call: OjpCall, request: string): string {
  const now = escapeXml(call.now.toISOString());
  return `<?xml version="1.0" encoding="UTF-8"?>
<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" version="2.0">
  <OJPRequest>
    <siri:ServiceRequest>
      <siri:RequestTimestamp>${now}</siri:RequestTimestamp>
      <siri:RequestorRef>${escapeXml(call.requestorRef)}</siri:RequestorRef>
${request.replace(/^/gm, "      ")}
    </siri:ServiceRequest>
  </OJPRequest>
</OJP>
`;
}

export interface TripQuery {
  /** The origin and destination: `StopPlaceRef`s, as a location search gives them. */
  from: string;
  to: string;
  /** Leave at, or with `arriveBy`, arrive by. */
  at: Date;
  arriveBy: boolean;
}

/**
 * A `TripRequest` between two stops (cookbook, *TripRequest v2.0*). The parameters keep the
 * answer small: intermediate stops in (the timeline lists them), places in (their coordinates),
 * no track geometry, turn descriptions or situations. Element order follows the XSD.
 */
export function tripRequest(call: OjpCall, query: TripQuery): string {
  const time = `<DepArrTime>${escapeXml(query.at.toISOString())}</DepArrTime>`;
  // The XSD requires a `Name` beside the reference; the router reads the reference only
  // (cookbook, *TripRequest v2.0*), so the reference stands in for it.
  const place = (ref: string, timed: boolean): string =>
    `    <PlaceRef>
      <StopPlaceRef>${escapeXml(ref)}</StopPlaceRef>
      <Name>
        <Text>${escapeXml(ref)}</Text>
      </Name>
    </PlaceRef>${timed ? `\n    ${time}` : ""}`;
  return envelope(
    call,
    `<OJPTripRequest>
  <siri:RequestTimestamp>${escapeXml(call.now.toISOString())}</siri:RequestTimestamp>
  <Origin>
${place(query.from, !query.arriveBy)}
  </Origin>
  <Destination>
${place(query.to, query.arriveBy)}
  </Destination>
  <Params>
    <NumberOfResults>${String(OJP_TRIP_RESULTS)}</NumberOfResults>
    <UseRealtimeData>full</UseRealtimeData>
    <IncludeTrackSections>false</IncludeTrackSections>
    <IncludeLegProjection>false</IncludeLegProjection>
    <IncludeTurnDescription>false</IncludeTurnDescription>
    <IncludePlacesContext>true</IncludePlacesContext>
    <IncludeSituationsContext>false</IncludeSituationsContext>
    <IncludeIntermediateStops>true</IncludeIntermediateStops>
  </Params>
</OJPTripRequest>`,
  );
}

/**
 * A `TripRefineRequest` for one stored trip (docs/architecture.md, *What one monitored trip
 * costs*): the `TripResult` of an earlier answer (`writeTripResult` in `refine.ts`), with no
 * `RefineLegRef`, so that every leg is open to refinement, live data in, places in (their
 * coordinates) and nothing large: no track geometry, turn descriptions or situations. Situations
 * stay out until the alerts read them (#32); the parser would skip them anyway.
 */
export function tripRefineRequest(call: OjpCall, tripResult: string): string {
  return envelope(
    call,
    `<OJPTripRefineRequest>
  <siri:RequestTimestamp>${escapeXml(call.now.toISOString())}</siri:RequestTimestamp>
  <RefineParams>
    <UseRealtimeData>full</UseRealtimeData>
    <IncludeTrackSections>false</IncludeTrackSections>
    <IncludeLegProjection>false</IncludeLegProjection>
    <IncludeTurnDescription>false</IncludeTurnDescription>
    <IncludePlacesContext>true</IncludePlacesContext>
    <IncludeSituationsContext>false</IncludeSituationsContext>
    <IncludeIntermediateStops>true</IncludeIntermediateStops>
  </RefineParams>
  ${tripResult}
</OJPTripRefineRequest>`,
  );
}

/** A `LocationInformationRequest` for stops whose name matches what the user typed. */
export function stopRequest(call: OjpCall, name: string): string {
  return envelope(
    call,
    `<OJPLocationInformationRequest>
  <siri:RequestTimestamp>${escapeXml(call.now.toISOString())}</siri:RequestTimestamp>
  <InitialInput>
    <Name>${escapeXml(name)}</Name>
  </InitialInput>
  <Restrictions>
    <Type>stop</Type>
    <NumberOfResults>${String(OJP_STOP_RESULTS)}</NumberOfResults>
  </Restrictions>
</OJPLocationInformationRequest>`,
  );
}

/** Sends one request and reads the answer into a tree; an `OjpError` when that fails. */
export async function postOjp(call: OjpCall, body: string): Promise<XmlElement> {
  let response: Response;
  try {
    response = await fetch(OJP_ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/xml",
        authorization: `Bearer ${call.apiKey}`,
      },
      body,
      signal: AbortSignal.timeout(OJP_TIMEOUT_MS),
    });
  } catch (thrown) {
    const reason = thrown instanceof Error ? thrown.name : "fetch failed";
    throw new OjpError("unavailable", `OJP request failed: ${reason}`);
  }
  if (response.status !== 200 || response.body === null) {
    await response.body?.cancel();
    if (response.status === 429) throw new OjpError("rate-limited", "OJP answered 429");
    throw new OjpError("unavailable", `OJP answered ${String(response.status)}`);
  }
  let root: XmlElement;
  try {
    // A response body is a byte stream; the runtime's type leaves its chunks untyped.
    const body = response.body as ReadableStream<Uint8Array>;
    root = await readXmlStream(body, OJP_MAX_RESPONSE_BYTES, { skip: SKIPPED });
  } catch (thrown) {
    const reason = thrown instanceof XmlError ? thrown.message : "unreadable body";
    throw new OjpError("unavailable", `OJP answer unreadable: ${reason}`);
  }
  if (root.name !== "OJP") throw new OjpError("unavailable", "OJP answer has no OJP root");
  return root;
}

/** The problem codes that mean "nothing matched": the answer is an empty list, whatever else. */
export const NO_MATCH_PROBLEMS: ReadonlySet<string> = new Set([
  "TRIP_NOTRIPFOUND",
  "LOCATION_NORESULTS",
]);

/**
 * The problem codes that are notes beside an answer, not failures (OJP 2.0 XSD,
 * `TripProblemTypeEnumeration` and the others). Any code that is neither these nor a no-match
 * is taken for a failure, so that an unknown one is never read as "nothing found".
 */
export const NOTE_PROBLEMS: ReadonlySet<string> = new Set([
  "TRIP_REALTIMEINCOMPLETE",
  "TRIP_ITTIMEEXTENDED",
  "TRIP_ITMODECHANGED",
  "TRIP_INCONVENIENTWAITING",
  "TRIP_RESTRICTEDRESULTSDROPPED",
  "LOCATION_USAGEIGNORED",
  "OJPGENERIC_PROJECTION_ROUTE_TRACK_PROBLEM",
  "OJPGENERIC_EXCEPTIONFROMREQUESTEDLANGUAGE",
]);

/**
 * The problem codes that say the request itself was wrong: a time outside the timetable OJP
 * holds, or the same place twice under two references.
 */
export const REQUEST_PROBLEMS: ReadonlySet<string> = new Set([
  "TRIP_DATETIMEERROR",
  "TRIP_DATEOUTOFRANGE",
  "TRIP_DEPARTUREAFTERARRIVAL",
  "TRIP_ORIGINDESTINATIONIDENTICAL",
  "TRIP_ORIGINEQUIVALENT",
  "TRIP_DESTINATIONEQUIVALENT",
]);

/**
 * The problem codes of a refine that say OJP cannot find the trip it was sent, or a leg of it:
 * the trip is then refreshed by searching for it again.
 */
export const REFINE_UNKNOWN_PROBLEMS: ReadonlySet<string> = new Set([
  "REFINE_OBJECTNOTFOUND",
  "TRIP_REFINE_LEG_UNKNOWN",
  "REFINE_PROFILENOTSUPPORTED",
]);

/** The problem codes that say a stop of the request is not known. */
export const UNKNOWN_PLACE_PROBLEMS: ReadonlySet<string> = new Set([
  "TRIP_ORIGINUNKNOWN",
  "TRIP_DESTINATIONUNKNOWN",
  "TRIP_NOORIGIN",
  "TRIP_NODESTINATION",
]);

/** Whether any `Status` of the answer, the service delivery's or the service's, is false. */
export function statusFalse(root: XmlElement): boolean {
  return descendants(root, "Status").some((status) => {
    const value = status.text.trim();
    return value === "false" || value === "0";
  });
}

/**
 * The problem codes an OJP delivery reports (`TRIP_NOTRIPFOUND`, ...). A `siri:ErrorText` is
 * free text and counts only when it is a code itself, as the platform sometimes repeats one there.
 */
export function problems(root: XmlElement): string[] {
  const codes: string[] = [];
  for (const name of ["TripProblemType", "LocationProblemType", "OJPGenericProblemType"]) {
    for (const element of descendants(root, name)) {
      const code = element.text.trim();
      if (code !== "") codes.push(code);
    }
  }
  for (const element of descendants(root, "ErrorText")) {
    const text = element.text.trim();
    if (/^[A-Z][A-Z0-9_]+$/.test(text)) codes.push(text);
  }
  return codes;
}

/**
 * For an answer with no results: an empty list when OJP says nothing matched; otherwise a
 * failure when it reports a problem that is not a note, or a false status. OJP failing is not
 * the same as finding nothing.
 */
export function failedEmpty(root: XmlElement): void {
  const codes = problems(root);
  if (codes.some((code) => NO_MATCH_PROBLEMS.has(code))) return;
  const failures = codes.filter((code) => !NOTE_PROBLEMS.has(code));
  if (failures.length > 0) {
    throw new OjpError("unavailable", `OJP answered no results with ${failures.join(", ")}`);
  }
  if (statusFalse(root)) {
    throw new OjpError("unavailable", "OJP answered no results with a false status");
  }
}
