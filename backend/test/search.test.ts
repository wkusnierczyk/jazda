import { env } from "cloudflare:workers";
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OJP_ENDPOINT, STOP_SEARCH_LIMIT, TOKEN_LIMIT, TRIP_SEARCH_LIMIT } from "../src/config";
import { decodeRef } from "../src/connection";
import { searchTrips } from "../src/search";
import type { Leg, Timeline } from "../src/timeline";
import { at, readXml, textAt } from "../src/xml";
import { fixtures } from "./fixtures";
import { base, call, pairNewUser } from "./helpers";
import { recordedXml } from "./recorded-files";

// The search endpoints, with every call to OJP answered here: no test reaches the network, and
// the key is the fake bound in vitest.config.ts.

const FAKE_KEY = "test-key-not-a-real-one";

const stopsXml = Object.values(
  import.meta.glob<string>("./recorded/location/see.xml", {
    eager: true,
    query: "?raw",
    import: "default",
  }),
)[0];

interface Sent {
  url: string;
  method: string;
  headers: Headers;
  body: string;
}

let sent: Sent[] = [];

/** Answers each call to OJP with `answer`, keeping what was sent. */
function ojpAnswers(answer: () => Response | Promise<Response>): void {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    sent.push({
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: await request.text(),
    });
    return answer();
  });
}

function xmlAnswer(text: string | undefined): () => Response {
  if (text === undefined) throw new Error("no sample answer");
  return () => new Response(text, { headers: { "content-type": "application/xml" } });
}

const tripQuery = { from: "sample:1101", to: "sample:1105", at: "2026-03-12T06:40:00Z" };

beforeEach(() => {
  sent = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-12T06:31:00Z"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await reset();
});

interface Connection {
  ref: string;
  legs: Leg[];
}

async function searchAs(token: string, body: unknown): Promise<Response> {
  return call("/api/trips/search", { token, body });
}

describe("POST /api/trips/search", () => {
  it("runs on the fake key, never a real one", () => {
    expect(env.OJP_API_KEY).toBe(FAKE_KEY);
  });

  it("asks OJP for trips between the two stops with the key as a bearer token", async () => {
    const { companion } = await pairNewUser();
    ojpAnswers(xmlAnswer(recordedXml.get("transfer")));
    const response = await searchAs(companion.token, tripQuery);
    expect(response.status).toBe(200);
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.url).toBe(OJP_ENDPOINT);
    expect(request?.method).toBe("POST");
    expect(request?.headers.get("authorization")).toBe(`Bearer ${FAKE_KEY}`);
    expect(request?.headers.get("content-type")).toBe("application/xml");
    const xml = readXml(request?.body ?? "");
    const trip = at(xml, "OJPRequest", "ServiceRequest", "OJPTripRequest");
    expect(textAt(xml, "OJPRequest", "ServiceRequest", "RequestorRef")).toBe("jazda_prod");
    expect(textAt(trip, "Origin", "PlaceRef", "StopPlaceRef")).toBe("sample:1101");
    // The XSD requires a name beside the reference.
    expect(textAt(trip, "Origin", "PlaceRef", "Name", "Text")).toBe("sample:1101");
    expect(textAt(trip, "Origin", "DepArrTime")).toBe("2026-03-12T06:40:00.000Z");
    expect(textAt(trip, "Destination", "PlaceRef", "StopPlaceRef")).toBe("sample:1105");
    expect(textAt(trip, "Destination", "DepArrTime")).toBeUndefined();
    expect(textAt(trip, "Params", "IncludeIntermediateStops")).toBe("true");
  });

  it("puts the time on the destination for arriveBy", async () => {
    const { companion } = await pairNewUser();
    ojpAnswers(xmlAnswer(recordedXml.get("transfer")));
    await searchAs(companion.token, { ...tripQuery, arriveBy: true });
    const trip = at(readXml(sent[0]?.body ?? ""), "OJPRequest", "ServiceRequest", "OJPTripRequest");
    expect(textAt(trip, "Origin", "DepArrTime")).toBeUndefined();
    expect(textAt(trip, "Destination", "DepArrTime")).toBe("2026-03-12T06:40:00.000Z");
  });

  it("searches from now when no time is given", async () => {
    const { companion } = await pairNewUser();
    ojpAnswers(xmlAnswer(recordedXml.get("transfer")));
    await searchAs(companion.token, { from: tripQuery.from, to: tripQuery.to });
    const trip = at(readXml(sent[0]?.body ?? ""), "OJPRequest", "ServiceRequest", "OJPTripRequest");
    expect(textAt(trip, "Origin", "DepArrTime")).toBe("2026-03-12T06:31:00.000Z");
  });

  it("lists each connection as the timeline's legs, with a ref for choosing it", async () => {
    const { companion } = await pairNewUser();
    ojpAnswers(xmlAnswer(recordedXml.get("no-live-data")));
    const response = await searchAs(companion.token, { from: "sample:3101", to: "sample:3103" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { connections } = await response.json<{ connections: Connection[] }>();
    expect(connections).toHaveLength(2);
    const fixture = fixtures.get("no-live-data.json") as Timeline;
    expect(connections[0]?.legs).toEqual(fixture.legs);
    const ref: unknown = JSON.parse(
      atob(connections[0]?.ref.replace(/-/g, "+").replace(/_/g, "/") ?? ""),
    );
    // The search's stops, its first departure (no walk before it), and a key of its rides.
    expect(ref).toEqual({
      v: 1,
      from: "sample:3101",
      to: "sample:3103",
      at: 1773331500,
      key: expect.stringMatching(/^[0-9a-f]{32}$/) as unknown,
    });
    expect(decodeRef(connections[0]?.ref ?? "")).not.toBeNull();
    // Each connection has its own key.
    expect(connections[1]?.ref).not.toBe(connections[0]?.ref);
  });

  it("leaves history out: no heldPct from a search", async () => {
    const { companion } = await pairNewUser();
    ojpAnswers(xmlAnswer(recordedXml.get("transfer")));
    const { connections } = await (await searchAs(companion.token, tripQuery)).json<{
      connections: Connection[];
    }>();
    const fixture = fixtures.get("transfer.json") as Timeline;
    const withoutHistory = fixture.legs.map((leg) => {
      if (leg.kind !== "transfer") return leg;
      const rest = { ...leg };
      delete rest.heldPct;
      return rest;
    });
    expect(connections[0]?.legs).toEqual(withoutHistory);
  });

  it("skips a trip the timeline cannot carry and keeps the others", async () => {
    const { companion } = await pairNewUser();
    // The second trip's first departure loses its timetabled time.
    const xml = recordedXml
      .get("direct")
      ?.replace("<TimetabledTime>2026-03-12T06:42:00Z</TimetabledTime>", "");
    ojpAnswers(xmlAnswer(xml));
    const { connections } = await (
      await searchAs(companion.token, { from: "sample:2101", to: "sample:2103" })
    ).json<{ connections: Connection[] }>();
    expect(connections).toHaveLength(1);
  });

  it("answers no connections when OJP found none", async () => {
    const { companion } = await pairNewUser();
    ojpAnswers(
      xmlAnswer(
        `<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri"><OJPResponse><siri:ServiceDelivery>
         <OJPTripDelivery><siri:ResponseTimestamp>2026-03-12T06:31:00Z</siri:ResponseTimestamp>
         <ErrorCondition><TripProblemType>TRIP_NOTRIPFOUND</TripProblemType></ErrorCondition>
         </OJPTripDelivery></siri:ServiceDelivery></OJPResponse></OJP>`,
      ),
    );
    const response = await searchAs(companion.token, tripQuery);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ connections: [] });
  });

  it("answers 502 when OJP reports a failure and no trips", async () => {
    const { companion } = await pairNewUser();
    ojpAnswers(
      xmlAnswer(
        `<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri"><OJPResponse><siri:ServiceDelivery>
         <OJPTripDelivery><siri:ResponseTimestamp>2026-03-12T06:31:00Z</siri:ResponseTimestamp>
         <siri:Status>false</siri:Status>
         <ErrorCondition><OJPGenericProblemType>OJPGENERIC_OTHER</OJPGenericProblemType></ErrorCondition>
         </OJPTripDelivery></siri:ServiceDelivery></OJPResponse></OJP>`,
      ),
    );
    expect((await searchAs(companion.token, tripQuery)).status).toBe(502);
  });

  it("answers 502 when OJP's status is false with no problem code and no trips", async () => {
    const { companion } = await pairNewUser();
    ojpAnswers(
      xmlAnswer(
        `<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri"><OJPResponse><siri:ServiceDelivery>
         <siri:ResponseTimestamp>2026-03-12T06:31:00Z</siri:ResponseTimestamp><siri:Status>false</siri:Status>
         <OJPTripDelivery><siri:ResponseTimestamp>2026-03-12T06:31:00Z</siri:ResponseTimestamp>
         </OJPTripDelivery></siri:ServiceDelivery></OJPResponse></OJP>`,
      ),
    );
    expect((await searchAs(companion.token, tripQuery)).status).toBe(502);
  });

  it("answers no connections when OJP found walks only", async () => {
    const { companion } = await pairNewUser();
    // Each trip keeps only its first leg, the walk to Lindenau.
    const xml = recordedXml
      .get("transfer")
      ?.replace(/(<\/Leg>)\s*<Leg>[\s\S]*?(<\/Trip>)/g, "$1\n$2");
    expect(xml).not.toContain("<TimedLeg>");
    ojpAnswers(xmlAnswer(xml));
    const response = await searchAs(companion.token, tripQuery);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ connections: [] });
  });

  it("answers 502 when no trip OJP sent can be carried", async () => {
    const { companion } = await pairNewUser();
    const xml = recordedXml
      .get("transfer")
      ?.replace(/<TransferType>walk<\/TransferType>/g, "<TransferType>taxi</TransferType>");
    ojpAnswers(xmlAnswer(xml));
    expect((await searchAs(companion.token, tripQuery)).status).toBe(502);
  });

  /** An OJP trip answer with no trips and this inside its delivery. */
  function noTrips(inside: string): string {
    return `<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri"><OJPResponse><siri:ServiceDelivery>
      <OJPTripDelivery><siri:ResponseTimestamp>2026-03-12T06:31:00Z</siri:ResponseTimestamp>${inside}
      </OJPTripDelivery></siri:ServiceDelivery></OJPResponse></OJP>`;
  }

  it.each([
    [
      "with a free-text ErrorText",
      `<siri:Status>false</siri:Status><ErrorCondition><siri:ErrorText>No trip found</siri:ErrorText>
       <TripProblemType>TRIP_NOTRIPFOUND</TripProblemType></ErrorCondition>`,
    ],
    [
      "with a note beside it",
      `<ErrorCondition><TripProblemType>TRIP_NOTRIPFOUND</TripProblemType></ErrorCondition>
       <ErrorCondition><OJPGenericProblemType>OJPGENERIC_PROJECTION_ROUTE_TRACK_PROBLEM</OJPGenericProblemType></ErrorCondition>`,
    ],
    [
      "as a note alone",
      `<ErrorCondition><TripProblemType>TRIP_RESTRICTEDRESULTSDROPPED</TripProblemType></ErrorCondition>`,
    ],
  ])("answers no connections when OJP found none, %s", async (_what, inside) => {
    const { companion } = await pairNewUser();
    ojpAnswers(xmlAnswer(noTrips(inside)));
    const response = await searchAs(companion.token, tripQuery);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ connections: [] });
  });

  it.each(["TRIP_DATEOUTOFRANGE", "TRIP_ORIGINEQUIVALENT", "TRIP_ORIGINDESTINATIONIDENTICAL"])(
    "answers 400 when OJP refuses the request with %s",
    async (code) => {
      const { companion } = await pairNewUser();
      ojpAnswers(
        xmlAnswer(
          noTrips(
            `<siri:Status>false</siri:Status><ErrorCondition><TripProblemType>${code}</TripProblemType></ErrorCondition>`,
          ),
        ),
      );
      expect((await searchAs(companion.token, tripQuery)).status).toBe(400);
    },
  );

  it("answers 404 when OJP does not know a stop", async () => {
    const { companion } = await pairNewUser();
    ojpAnswers(
      xmlAnswer(
        `<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri"><OJPResponse><siri:ServiceDelivery>
         <OJPTripDelivery><siri:ResponseTimestamp>2026-03-12T06:31:00Z</siri:ResponseTimestamp>
         <ErrorCondition><TripProblemType>TRIP_ORIGINUNKNOWN</TripProblemType></ErrorCondition>
         </OJPTripDelivery></siri:ServiceDelivery></OJPResponse></OJP>`,
      ),
    );
    expect((await searchAs(companion.token, tripQuery)).status).toBe(404);
  });

  it.each([
    ["an error status", () => new Response("no", { status: 500 }), 502],
    ["its rate limit", () => new Response("slow down", { status: 429 }), 503],
    ["a body that is not XML", () => new Response("{}", { status: 200 }), 502],
    ["XML that is not OJP", () => new Response("<html/>", { status: 200 }), 502],
    ["a trip delivery of the wrong shape", () => new Response("<OJP/>", { status: 200 }), 502],
    [
      "a network failure",
      () => {
        throw new TypeError("network down");
      },
      502,
    ],
  ])("answers OJP's %s with %i, the key in no log", async (_what, answer, status) => {
    const { companion } = await pairNewUser();
    const logged: unknown[] = [];
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => logged.push(...args));
    }
    ojpAnswers(answer);
    const response = await searchAs(companion.token, tripQuery);
    expect(response.status).toBe(status);
    if (status === 503) expect(response.headers.get("retry-after")).toBe("60");
    expect(JSON.stringify(logged)).not.toContain(FAKE_KEY);
    expect(await response.text()).not.toContain(FAKE_KEY);
  });

  it("answers 503 when no key is configured, without calling OJP", async () => {
    const { companion } = await pairNewUser();
    ojpAnswers(xmlAnswer(recordedXml.get("transfer")));
    const request = new Request(`${base}/api/trips/search`, {
      method: "POST",
      headers: { authorization: `Bearer ${companion.token}`, "cf-connecting-ip": "192.0.2.1" },
      body: JSON.stringify(tripQuery),
    });
    const response = await searchTrips(request, { ...env, OJP_API_KEY: "" });
    expect(response.status).toBe(503);
    expect(sent).toHaveLength(0);
  });

  it("refuses a watch, which spends none of its user's searches", async () => {
    const { watch, companion } = await pairNewUser();
    ojpAnswers(xmlAnswer(recordedXml.get("transfer")));
    for (let i = 0; i < TRIP_SEARCH_LIMIT.requests; i++) {
      expect((await searchAs(watch.token, tripQuery)).status).toBe(403);
    }
    expect(sent).toHaveLength(0);
    expect((await searchAs(companion.token, tripQuery)).status).toBe(200);
  });

  it("refuses a request without a token", async () => {
    ojpAnswers(xmlAnswer(recordedXml.get("transfer")));
    const response = await call("/api/trips/search", { body: tripQuery });
    expect(response.status).toBe(401);
    expect(sent).toHaveLength(0);
  });

  it.each([
    ["no from", { to: "sample:1105" }],
    ["a from that is no reference", { from: "Lindenau <a>", to: "sample:1105" }],
    ["the same stop twice", { from: "sample:1101", to: "sample:1101" }],
    ["a time without a zone", { ...tripQuery, at: "2026-03-12T06:40:00" }],
    ["a time that is no time", { ...tripQuery, at: "soon" }],
    ["a time two years ahead", { ...tripQuery, at: "2028-03-12T06:40:00Z" }],
    ["arriveBy that is no boolean", { ...tripQuery, arriveBy: "yes" }],
  ])("answers 400 for %s", async (_what, body) => {
    const { companion } = await pairNewUser();
    ojpAnswers(xmlAnswer(recordedXml.get("transfer")));
    expect((await searchAs(companion.token, body)).status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("limits searches per user; a refused one costs the token nothing", async () => {
    const { companion } = await pairNewUser();
    ojpAnswers(xmlAnswer(recordedXml.get("transfer")));
    for (let i = 0; i < TRIP_SEARCH_LIMIT.requests; i++) {
      expect((await searchAs(companion.token, tripQuery)).status).toBe(200);
    }
    const refused = await searchAs(companion.token, tripQuery);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(sent).toHaveLength(TRIP_SEARCH_LIMIT.requests);
    // The token's own limit counted the searches it let through, not the refused one.
    for (let i = TRIP_SEARCH_LIMIT.requests; i < TOKEN_LIMIT.requests; i++) {
      expect((await call("/api/devices", { token: companion.token })).status).toBe(200);
    }
    expect((await call("/api/devices", { token: companion.token })).status).toBe(429);
  });
});

describe("POST /api/stops/search", () => {
  it("asks OJP for stops by name and lists them, best first", async () => {
    const { companion } = await pairNewUser();
    ojpAnswers(xmlAnswer(stopsXml));
    const response = await call("/api/stops/search", {
      token: companion.token,
      body: { query: "  See & <co>  " },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      stops: [
        { ref: "sample:3101", name: "Seeburg (Seeburg)", lat: 47.10356, lon: 8.21477 },
        { ref: "sample:2101", name: "Seewil (Seewil)", lat: 47.21034, lon: 8.41277 },
      ],
    });
    const request = at(
      readXml(sent[0]?.body ?? ""),
      "OJPRequest",
      "ServiceRequest",
      "OJPLocationInformationRequest",
    );
    expect(textAt(request, "InitialInput", "Name")).toBe("See & <co>");
    expect(textAt(request, "Restrictions", "Type")).toBe("stop");
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${FAKE_KEY}`);
  });

  it.each([
    ["no query", {}],
    ["a query of one letter", { query: "S" }],
    ["a query with a control character", { query: "See\u0000" }],
    ["a query too long", { query: "S".repeat(65) }],
  ])("answers 400 for %s", async (_what, body) => {
    const { companion } = await pairNewUser();
    ojpAnswers(xmlAnswer(stopsXml));
    expect((await call("/api/stops/search", { token: companion.token, body })).status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("answers no stops when none match, 502 when OJP failed", async () => {
    const { companion } = await pairNewUser();
    const empty = (problem: string): string =>
      `<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri"><OJPResponse><siri:ServiceDelivery>
       <OJPLocationInformationDelivery><siri:ResponseTimestamp>2026-03-12T06:31:00Z</siri:ResponseTimestamp>
       <ErrorCondition>${problem}</ErrorCondition>
       </OJPLocationInformationDelivery></siri:ServiceDelivery></OJPResponse></OJP>`;
    let answer = empty("<LocationProblemType>LOCATION_NORESULTS</LocationProblemType>");
    ojpAnswers(() => new Response(answer));
    const none = await call("/api/stops/search", { token: companion.token, body: { query: "Xyz" } });
    expect(none.status).toBe(200);
    expect(await none.json()).toEqual({ stops: [] });
    answer = empty("<OJPGenericProblemType>OJPGENERIC_OTHER</OJPGenericProblemType>");
    const failed = await call("/api/stops/search", { token: companion.token, body: { query: "Xyz" } });
    expect(failed.status).toBe(502);
    answer = empty("").replace("<ErrorCondition></ErrorCondition>", "<siri:Status>false</siri:Status>");
    const silent = await call("/api/stops/search", { token: companion.token, body: { query: "Xyz" } });
    expect(silent.status).toBe(502);
  });

  it("leaves out stops OJP marks incomplete", async () => {
    const { companion } = await pairNewUser();
    const xml = stopsXml
      ?.replace("<Complete>true</Complete>", "<Complete>false</Complete>")
      .replace("<Complete>true</Complete>", "<Complete>1</Complete>");
    ojpAnswers(xmlAnswer(xml));
    const response = await call("/api/stops/search", { token: companion.token, body: { query: "See" } });
    const { stops } = await response.json<{ stops: { ref: string }[] }>();
    expect(stops.map((stop) => stop.ref)).toEqual(["sample:2101"]);
  });

  it("refuses a watch", async () => {
    const { watch } = await pairNewUser();
    ojpAnswers(xmlAnswer(stopsXml));
    const response = await call("/api/stops/search", { token: watch.token, body: { query: "See" } });
    expect(response.status).toBe(403);
  });

  it("limits stop searches per user", async () => {
    const { companion } = await pairNewUser();
    ojpAnswers(xmlAnswer(stopsXml));
    for (let i = 0; i < STOP_SEARCH_LIMIT.requests; i++) {
      // Past the token's own window now and then, so only the stop limit can refuse.
      if (i > 0 && i % 20 === 0) vi.setSystemTime(Date.now() + 61_000);
      const response = await call("/api/stops/search", {
        token: companion.token,
        body: { query: "See" },
      });
      expect(response.status).toBe(200);
    }
    const refused = await call("/api/stops/search", {
      token: companion.token,
      body: { query: "See" },
    });
    expect(refused.status).toBe(429);
  });

  it("answers 405 to another method", async () => {
    const { companion } = await pairNewUser();
    const response = await call("/api/stops/search", { token: companion.token });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });
});
