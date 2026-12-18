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

  it("carries the last delay to a time with no live value, and keeps expected times in order", () => {
    // Lindmatt loses its estimates: they keep the 2 minutes known at Seewil.
    const carried = legsOf("direct", (xml) =>
      xml
        .replace("<EstimatedTime>2026-03-12T06:21:00Z</EstimatedTime>", "")
        .replace("<EstimatedTime>2026-03-12T06:22:00Z</EstimatedTime>", ""),
    );
    expect(carried).toEqual((fixtures.get("direct.json") as { legs: unknown }).legs);
    // Talmatt's estimate comes before Lindmatt's departure: it is held at that departure.
    const held = rides(
      legsOf("direct", (xml) =>
        xml.replace(
          "<EstimatedTime>2026-03-12T06:29:00Z</EstimatedTime>",
          "<EstimatedTime>2026-03-12T06:20:00Z</EstimatedTime>",
        ),
      ),
    )[0];
    expect(held?.stops[2]?.arr).toEqual([1773296820, 1773296520]);
  });

  it("prefers a recorded time to an estimate, and counts it as live data", () => {
    const recordedFirst = rides(
      legsOf("transfer", (xml) =>
        xml.replace(
          "<EstimatedTime>2026-03-12T06:44:00Z</EstimatedTime>",
          "<RecordedAtTime>2026-03-12T06:45:00Z</RecordedAtTime>\n<EstimatedTime>2026-03-12T06:44:00Z</EstimatedTime>",
        ),
      ),
    )[0];
    expect(recordedFirst?.stops[0]?.dep).toEqual([1773297720, 1773297900]);
    const bus = rides(
      legsOf("no-live-data", (xml) =>
        xml.replace(
          "<TimetabledTime>2026-03-12T16:41:00Z</TimetabledTime>",
          "<TimetabledTime>2026-03-12T16:41:00Z</TimetabledTime>\n<RecordedAtTime>2026-03-12T16:42:00Z</RecordedAtTime>",
        ),
      ),
    )[1];
    expect(bus?.realtime).toBe(true);
    expect(bus?.stops[0]?.dep).toEqual([1773333660, 1773333720]);
    // The delay carries on to the stops after it.
    expect(bus?.stops[2]?.arr).toEqual([1773334920, 1773334980]);
  });

  it("starts the boarding departure from the delay of the boarding arrival", () => {
    // The S 23 reached Seewil 5 minutes late (recorded), and its departure has no estimate.
    const ride = rides(
      legsOf("direct", (xml) =>
        xml.replace(
          /(<ServiceDeparture>\s*<TimetabledTime>2026-03-12T06:12:00Z<\/TimetabledTime>)\s*<EstimatedTime>[^<]*<\/EstimatedTime>/,
          "<ServiceArrival><TimetabledTime>2026-03-12T06:10:00Z</TimetabledTime>" +
            "<RecordedAtTime>2026-03-12T06:15:00Z</RecordedAtTime></ServiceArrival>\n$1",
        ),
      ),
    )[0];
    expect(ride?.stops[0]?.arr).toBeUndefined();
    expect(ride?.stops[0]?.dep).toEqual([1773295920, 1773296220]);
  });

  it("marks a boarding stop where boarding is barred, and an alighting stop where alighting is", () => {
    const bus = rides(
      legsOf("no-live-data", (xml) =>
        xml
          .replace("<Order>1</Order>", "<Order>1</Order>\n<NoBoardingAtStop>true</NoBoardingAtStop>")
          .replace("<Order>4</Order>", "<Order>4</Order>\n<NoBoardingAtStop>true</NoBoardingAtStop>")
          .replace("<Order>7</Order>", "<Order>7</Order>\n<NoAlightingAtStop>1</NoAlightingAtStop>"),
      ),
    )[1];
    expect(bus?.stops.map((stop) => stop.cancelled)).toEqual([true, undefined, true]);
  });

  it("counts a transfer's buffer time in its walk", () => {
    const legs = legsOf("transfer", (xml) =>
      xml.replace(
        "<Duration>PT2M</Duration>\n              </TransferLeg>",
        "<Duration>PT2M</Duration>\n<WalkDuration>PT1M</WalkDuration>\n<BufferTime>PT3M</BufferTime>\n              </TransferLeg>",
      ),
    );
    // 8 minutes between, less a 1-minute walk and a 3-minute buffer.
    expect(transfers(legs)[0]?.marginMin).toBe(4);
  });

  it("reads 1 as true", () => {
    const bus = rides(
      legsOf("no-live-data", (xml) =>
        xml.replace(
          "<siri:OperatorRef>sample:op4</siri:OperatorRef>",
          "<siri:OperatorRef>sample:op4</siri:OperatorRef>\n<Cancelled>1</Cancelled>",
        ),
      ),
    )[1];
    expect(bus?.cancelled).toBe(true);
  });

  it("rounds walks up and margins down only at the end", () => {
    const legs = legsOf("transfer", (xml) =>
      xml.replace(/<Duration>PT9M<\/Duration>/g, "<Duration>PT540.5S</Duration>").replace(
        /<Duration>PT2M<\/Duration>/g,
        "<Duration>PT120.9S</Duration>",
      ),
    );
    expect(legs[0]).toEqual({ kind: "walk", to: "Lindenau", min: 10 });
    expect(transfers(legs)[0]?.marginMin).toBe(5);
  });

  it.each([
    [
      "a bicycle leg",
      (xml: string) => xml.replace("<PersonalMode>foot</PersonalMode>", "<PersonalMode>bicycle</PersonalMode>"),
      "a ContinuousLeg by bicycle",
    ],
    [
      "a taxi transfer, even a protected one",
      (xml: string) =>
        xml.replace(
          "<TransferType>walk</TransferType>",
          "<TransferType>taxi</TransferType><TransferType>protectedConnection</TransferType>",
        ),
      "a TransferLeg by taxi",
    ],
    [
      "a transfer by walk or shuttle",
      (xml: string) =>
        xml.replace(
          "<TransferType>walk</TransferType>",
          "<TransferType>walk</TransferType><TransferType>shuttle</TransferType>",
        ),
      "a TransferLeg by shuttle",
    ],
    [
      "a taxi transfer",
      (xml: string) => xml.replace("<TransferType>walk</TransferType>", "<TransferType>taxi</TransferType>"),
      "a TransferLeg by taxi",
    ],
  ])("leaves out a trip with %s: the timeline has no leg for it", (_what, edit, reason) => {
    const delivery = readTripDelivery(readXml(edit(recorded("transfer").xml)));
    expect(delivery.trips.map((trip) => trip.id)).toEqual(["ID-SAMPLE-TRANSFER-2"]);
    expect(delivery.skipped).toEqual([reason]);
  });

  it("takes a protected walk as a walk", () => {
    const legs = legsOf("transfer", (xml) =>
      xml.replace(
        "<TransferType>walk</TransferType>",
        "<TransferType>walk</TransferType><TransferType>protectedConnection</TransferType>",
      ),
    );
    expect(transfers(legs)[0]?.marginMin).toBe(6);
  });

  it("refuses a transfer missed by more than a day, which no margin can say", () => {
    expect(() =>
      legsOf("transfer", (xml) =>
        xml.replace(
          "<EstimatedTime>2026-03-12T07:50:00Z</EstimatedTime>",
          "<EstimatedTime>2026-03-14T07:50:00Z</EstimatedTime>",
        ),
      ),
    ).toThrow(OjpFormatError);
  });

  it("refuses planned times that go backwards", () => {
    expect(() =>
      legsOf("transfer", (xml) =>
        xml.replace(
          "<TimetabledTime>2026-03-12T07:58:00Z</TimetabledTime>",
          "<TimetabledTime>2026-03-12T07:40:00Z</TimetabledTime>",
        ),
      ),
    ).toThrow(OjpFormatError);
  });

  it("reads OJP's times and durations", () => {
    expect(unixSeconds("2026-03-12T07:31:00.5179544+01:00")).toBe(1773297060);
    expect(unixSeconds("2026-03-12T06:31:00Z")).toBe(1773297060);
    expect(unixSeconds("2026-03-12T01:01:00-05:30")).toBe(1773297060);
    expect(() => unixSeconds("2026-03-12T06:31:00")).toThrow(OjpFormatError);
    expect(durationSeconds("PT9M")).toBe(540);
    expect(durationSeconds("PT1H2M3.9S")).toBeCloseTo(3723.9);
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
