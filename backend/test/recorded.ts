import type { Leg, Stop, Timeline } from "../src/timeline";
import { compactTrip, OjpFormatError, readTripDelivery } from "../src/trips";
import { readXml } from "../src/xml";

// The recorded OJP answers in test/recorded/ and what turns each into its contract fixture.
// Shared by the tests (which run in workerd and get the files from Vite) and by
// scripts/fixtures.ts (which runs in Node.js and reads them from disk), so both make the same
// timeline from the same answer.

/** `test/recorded/<name>.case.json`: what the backend would know beside OJP's answer. */
export interface RecordedCase {
  /** The `TripResult` the user chose, by its `Id`. */
  tripResult: string;
  /** The timeline's header, which the trip store gives (#22). */
  tripId: string;
  rev: number;
  /** The user's pace (`CompactOptions.pace`); 1 when absent. */
  pace?: number;
  /** Each transfer's `heldPct` in order, `null` for none (history is not OJP's). */
  heldPct?: (number | null)[];
}

/** The timeline a recorded answer compacts into. */
export function compactRecorded(xml: string, recorded: RecordedCase): Timeline {
  const delivery = readTripDelivery(readXml(xml));
  const trip = delivery.trips.find((t) => t.id === recorded.tripResult);
  if (!trip) {
    const why = delivery.skipped.length > 0 ? ` (unread: ${delivery.skipped.join("; ")})` : "";
    throw new OjpFormatError(`no TripResult ${recorded.tripResult}${why}`);
  }
  return compactTrip(
    trip,
    { tripId: recorded.tripId, rev: recorded.rev, fetchedAt: delivery.respondedAt },
    {
      pace: recorded.pace ?? 1,
      heldPct: (index) => recorded.heldPct?.[index] ?? undefined,
    },
  );
}

// The fixtures' layout: the header a field a line, each leg on one line, a ride's stops one a
// line; JSON with ", " and ": " inside a line, coordinates with all five decimals.

function inline(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inline).join(", ")}]`;
  if (typeof value === "object" && value !== null) {
    const fields = Object.entries(value).map(
      ([key, field]) => `${JSON.stringify(key)}: ${inline(field)}`,
    );
    return `{${fields.join(", ")}}`;
  }
  return JSON.stringify(value);
}

function stopLine(stop: Stop): string {
  const fields = Object.entries(stop).map(([key, value]) => {
    const text =
      (key === "lat" || key === "lon") && typeof value === "number"
        ? value.toFixed(5)
        : inline(value);
    return `${JSON.stringify(key)}: ${text}`;
  });
  return `{${fields.join(", ")}}`;
}

function legLines(leg: Leg): string {
  if (leg.kind !== "ride") return `    ${inline(leg)}`;
  const { stops, ...head } = leg;
  const headText = inline(head).slice(0, -1);
  const stopText = stops.map((stop) => `       ${stopLine(stop)}`).join(",\n");
  return `    ${headText},\n     "stops": [\n${stopText}\n     ]}`;
}

/** A timeline as the fixture files are written. */
export function formatFixture(timeline: Timeline): string {
  const { legs, ...header } = timeline;
  const headerLines = Object.entries(header).map(
    ([key, value]) => `  ${JSON.stringify(key)}: ${inline(value)},`,
  );
  return `{\n${headerLines.join("\n")}\n  "legs": [\n${legs.map(legLines).join(",\n")}\n  ]\n}\n`;
}
