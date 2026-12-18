import { vi } from "vitest";
import type { Leg, Timeline } from "../src/timeline";
import { at, readXml, textAt, type XmlElement } from "../src/xml";
import { fixtures } from "./fixtures";
import { recordedXml } from "./recorded-files";

// Calls to OJP answered by the test, and the recorded answers moved into the future.
//
// A Durable Object's alarm runs on the runtime's real clock, whatever the test's fake one says:
// an alarm set for a time already past fires at once, by itself. The trip monitor sets its alarms
// from the trip's times, so the tests that store trips use the recordings moved from 2026-03-12
// to 2037-03-12, still within the contract's times: their alarms then lie in the future and run
// only when a test runs them (`runDurableObjectAlarm`).

export interface Sent {
  url: string;
  headers: Headers;
  body: string;
  xml: XmlElement;
}

export const sent: Sent[] = [];

/** Answers each call to OJP with what `answer` gives for its body, keeping what was sent. */
export function answerOjp(answer: (body: string) => Response | Promise<Response>): void {
  sent.length = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const body = await request.text();
    sent.push({ url: request.url, headers: request.headers, body, xml: readXml(body) });
    return answer(body);
  });
}

export function xmlResponse(text: string): Response {
  return new Response(text, { headers: { "content-type": "application/xml" } });
}

/** The service request in a request sent to OJP: `OJPTripRequest`, `OJPTripRefineRequest`, ... */
export function serviceRequest(request: Sent | undefined, name: string): XmlElement | undefined {
  return at(request?.xml, "OJPRequest", "ServiceRequest", name);
}

export { textAt };

const FROM = "2026-03-12";
const TO = "2037-03-12";
/** How far the recordings are moved, in seconds. */
export const SHIFT = (Date.UTC(2037, 2, 12) - Date.UTC(2026, 2, 12)) / 1000;

/** A recording's text moved to 2037-03-12. */
export function future(text: string | undefined): string {
  if (text === undefined) throw new Error("no sample answer");
  return text.replaceAll(FROM, TO);
}

/** A recorded answer by name (`transfer`, `refine/transfer`), moved to 2037-03-12. */
export function recording(name: string): string {
  if (name.startsWith("refine/")) return future(refineXml.get(name.slice("refine/".length)));
  return future(recordedXml.get(name));
}

const refineXml = new Map(
  Object.entries(
    import.meta.glob<string>("./recorded/refine/*.xml", {
      eager: true,
      query: "?raw",
      import: "default",
    }),
  ).map(([path, text]) => [path.slice(path.lastIndexOf("/") + 1, -".xml".length), text]),
);

/** A time of 2026-03-12 (Unix seconds or ISO 8601) moved to 2037-03-12, in milliseconds. */
export function shifted(time: number | string): number {
  return typeof time === "number" ? (time + SHIFT) * 1000 : Date.parse(future(time));
}

function shiftLegs(legs: Leg[]): Leg[] {
  return legs.map((leg) => {
    if (leg.kind !== "ride") return leg;
    return {
      ...leg,
      stops: leg.stops.map((stop) => ({
        ...stop,
        ...(stop.arr ? { arr: [stop.arr[0] + SHIFT, stop.arr[1] + SHIFT] as [number, number] } : {}),
        ...(stop.dep ? { dep: [stop.dep[0] + SHIFT, stop.dep[1] + SHIFT] as [number, number] } : {}),
      })),
    };
  });
}

/** A contract fixture's legs, moved to 2037-03-12, as a search gives them: no `heldPct`. */
export function fixtureLegs(name: string): Leg[] {
  const fixture = fixtures.get(`${name}.json`) as Timeline | undefined;
  if (!fixture) throw new Error(`no fixture ${name}`);
  return shiftLegs(
    fixture.legs.map((leg) => {
      if (leg.kind !== "transfer") return leg;
      const rest = { ...leg };
      delete rest.heldPct;
      return rest;
    }),
  );
}

/** The trip searched in `transfer.xml`: from, to, and when. */
export const transferQuery = { from: "sample:1101", to: "sample:1105", at: "2037-03-12T06:40:00Z" };
