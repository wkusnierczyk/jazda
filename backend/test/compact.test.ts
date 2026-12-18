import { describe, expect, it } from "vitest";
import { compactLegs, lineName, OjpFormatError, readTripDelivery, unixSeconds, durationSeconds } from "../src/trips";
import type { Ride, Transfer } from "../src/timeline";
import { readXml } from "../src/xml";
import { fixtures } from "./fixtures";
import { compactRecorded, formatFixture, type RecordedCase } from "./recorded";
import { fixtureTexts, recordedCases, recordedXml } from "./recorded-files";

function recorded(name: string): { xml: string; recordedCase: RecordedCase } {
  const xml = recordedXml.get(name);
  const recordedCase = recordedCases.get(name);
  if (xml === undefined || recordedCase === undefined) throw new Error(`no recorded ${name}`);
  return { xml, recordedCase };
}

/** The chosen trip of a recorded answer, after `edit` changes its XML. */
function legsOf(name: string, edit: (xml: string) => string = (xml) => xml, pace = 1) {
  const { xml, recordedCase } = recorded(name);
  const trip = readTripDelivery(readXml(edit(xml))).trips.find(
    (t) => t.id === recordedCase.tripResult,
  );
  if (!trip) throw new Error("no trip");
  return compactLegs(trip, { pace });
}

function rides(legs: ReturnType<typeof compactLegs>): Ride[] {
  return legs.filter((leg): leg is Ride => leg.kind === "ride");
}

function transfers(legs: ReturnType<typeof compactLegs>): Transfer[] {
  return legs.filter((leg): leg is Transfer => leg.kind === "transfer");
}

describe("recorded OJP answers", () => {
  it("cover every fixture, and every one has a fixture", () => {
    expect([...recordedCases.keys()].sort()).toEqual(
      [...fixtures.keys()].map((file) => file.replace(/\.json$/, "")).sort(),
    );
    expect([...recordedXml.keys()].sort()).toEqual([...recordedCases.keys()].sort());
  });

  it.each([...recordedCases.keys()])("%s compacts into its fixture", (name) => {
    const { xml, recordedCase } = recorded(name);
    expect(compactRecorded(xml, recordedCase)).toEqual(fixtures.get(`${name}.json`));
  });

  it.each([...recordedCases.keys()])(
    "%s.json is exactly what npm run fixtures writes",
    (name) => {
      const { xml, recordedCase } = recorded(name);
      expect(formatFixture(compactRecorded(xml, recordedCase))).toBe(fixtureTexts.get(name));
    },
  );
});

describe("compaction", () => {
  it("prefers the estimated platform to the planned one", () => {
    // transfer.xml: the IC 41 was planned from platform 6 and leaves from 7.
    const { xml } = recorded("transfer");
    expect(xml).toMatch(/<PlannedQuay>\s*<Text xml:lang="de">6<\/Text>/);
    expect(rides(legsOf("transfer"))[0]?.stops[0]?.pl).toBe("7");
  });

  it("counts the walk within a change in the margin, never as a walk leg", () => {
    const legs = legsOf("transfer");
    expect(legs.map((leg) => leg.kind)).toEqual(["walk", "ride", "transfer", "ride"]);
    // 8 minutes between the expected arrival and departure, less a 2-minute walk.
    expect(transfers(legs)[0]?.marginMin).toBe(6);
  });

  it("times walks and margins at the user's pace", () => {
    const legs = legsOf("transfer", undefined, 1.5);
    expect(legs[0]).toEqual({ kind: "walk", to: "Lindenau", min: 14 }); // 9 × 1.5, rounded up
    expect(transfers(legs)[0]?.marginMin).toBe(5); // 8 − 2 × 1.5
  });

  it("makes a margin negative when the transfer is missed", () => {
    // The IC 41 now reaches Bergdorf 12 minutes late instead of 2.
    const legs = legsOf("transfer", (xml) =>
      xml.replace(
        "<EstimatedTime>2026-03-12T07:50:00Z</EstimatedTime>",
        "<EstimatedTime>2026-03-12T08:00:00Z</EstimatedTime>",
      ),
    );
    expect(transfers(legs)[0]?.marginMin).toBe(-4);
  });

  it("makes a leg without estimated times realtime: false, every expected time its planned one", () => {
    const bus = rides(legsOf("no-live-data"))[1];
    expect(bus?.realtime).toBe(false);
    for (const stop of bus?.stops ?? []) {
      for (const pair of [stop.arr, stop.dep]) if (pair) expect(pair[1]).toBe(pair[0]);
    }
  });

  it("marks a cancelled ride and a stop no longer served", () => {
    const legs = legsOf("no-live-data", (xml) =>
      xml
        .replace(
          "<siri:OperatorRef>sample:op4</siri:OperatorRef>",
          "<siri:OperatorRef>sample:op4</siri:OperatorRef>\n<Cancelled>true</Cancelled>",
        )
        .replace("<Order>4</Order>", "<Order>4</Order>\n<NotServicedStop>true</NotServicedStop>"),
    );
    const bus = rides(legs)[1];
    expect(bus?.cancelled).toBe(true);
    // Only live data cancels: the leg now counts as live, though no time is estimated.
    expect(bus?.realtime).toBe(true);
    expect(bus?.stops[1]).toMatchObject({ n: "Dorfplatz", cancelled: true });
    expect(bus?.stops[0]?.cancelled).toBeUndefined();
  });

  it("refuses a trip without a ride", () => {
    const xml = recorded("direct").xml.replace(/<Leg>\s*<Id>2<\/Id>[\s\S]*?<\/Leg>/g, "");
    expect(() => legsOf("direct", () => xml)).toThrow(OjpFormatError);
  });

  it("leaves out a trip with a call without a timetabled time, and says why", () => {
    const xml = recorded("direct").xml.replace(
      "<TimetabledTime>2026-03-12T06:12:00Z</TimetabledTime>",
      "",
    );
    const delivery = readTripDelivery(readXml(xml));
    expect(delivery.trips.map((trip) => trip.id)).toEqual(["ID-SAMPLE-DIRECT-2"]);
    expect(delivery.skipped).toEqual(["a service time without TimetabledTime"]);
  });

  it("reads OJP's times and durations", () => {
    expect(unixSeconds("2026-03-12T07:31:00.5179544+01:00")).toBe(1773297060);
    expect(unixSeconds("2026-03-12T06:31:00Z")).toBe(1773297060);
    expect(unixSeconds("2026-03-12T01:01:00-05:30")).toBe(1773297060);
    expect(() => unixSeconds("2026-03-12T06:31:00")).toThrow(OjpFormatError);
    expect(durationSeconds("PT9M")).toBe(540);
    expect(durationSeconds("PT1H2M3.9S")).toBe(3723);
    expect(durationSeconds("P1DT1S")).toBe(86401);
    expect(() => durationSeconds("PT")).toThrow(OjpFormatError);
    expect(() => durationSeconds("9 minutes")).toThrow(OjpFormatError);
  });
});

describe("line names", () => {
  const service = (mode: string, short: string, published: string | null) =>
    readXml(`<Service xmlns:siri="s"><Mode><PtMode>${mode}</PtMode><ShortName><Text>${short}</Text></ShortName></Mode>${
      published === null ? "" : `<PublishedServiceName><Text>${published}</Text></PublishedServiceName>`
    }</Service>`);

  it.each([
    ["rail", "IC", "IC8", "IC 8"],
    ["rail", "S", "S20", "S 20"],
    ["rail", "NJ", "NJ 490", "NJ 490"],
    ["rail", "IR", null, "IR"],
    ["bus", "B", "512", "Bus 512"],
    ["tram", "T", "11", "Tram 11"],
    ["water", "BAT", "3212", "BAT 3212"],
    ["bus", "B", "PubliCar 831 to somewhere long", "PubliCar 831 to "],
  ])("%s %s %s is %s", (mode, short, published, expected) => {
    expect(lineName(service(mode, short, published))).toBe(expected);
  });
});
