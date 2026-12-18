// One search against the live OJP 2.0 API, with the key from a file outside the checkout: the
// check that the client, the parser and the compaction hold against real answers, which the
// tests (on hand-written samples) cannot show. Needs the owner's API key (#15).
//
//   npm run live-search -- "<from>" "<to>" [<ISO 8601 time>]
//
// It looks up both names (LocationInformationRequest), takes the best stop for each, searches
// trips (TripRequest) leaving at the time (now by default), and prints the connections to
// stderr and the first one's timeline, as JSON, to stdout, so that
//
//   npm run live-search -- Bern Olten > ~/jazda-live.json
//   (cd ../tools && npm run check-contract -- ~/jazda-live.json)
//
// checks it against the contract. The key file is `$JAZDA_OJP_KEY_FILE`, by default
// `~/.config/jazda/ojp-api-key`, one line; a file inside the repository is refused. The key is
// sent in the Authorization header only and never printed.

import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { type OjpCall, postOjp, problems, stopRequest, tripRequest } from "../src/ojp";
import { readStops } from "../src/stops";
import { compactTrip, readTripDelivery } from "../src/trips";

const repository = realpathSync(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));

function fail(message: string): never {
  console.error(`live-search: ${message}`);
  process.exit(1);
}

function readKey(): string {
  const path = process.env["JAZDA_OJP_KEY_FILE"] ?? join(homedir(), ".config", "jazda", "ojp-api-key");
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    fail(`no key file at ${path}: put the OJP 2.0 key there, or name the file in JAZDA_OJP_KEY_FILE`);
  }
  const inside = relative(repository, real);
  if (!inside.startsWith("..") && !isAbsolute(inside)) {
    fail(`the key file ${path} is inside the repository; keep it outside the checkout`);
  }
  if ((statSync(real).mode & 0o077) !== 0) {
    console.error(`live-search: warning: ${path} can be read by others; chmod 600 it`);
  }
  const key = readFileSync(real, "utf8").trim();
  if (key === "" || /\s/.test(key)) fail(`${path} must hold the key alone, on one line`);
  return key;
}

const [fromName, toName, atText] = process.argv.slice(2);
if (fromName === undefined || toName === undefined) {
  fail('usage: npm run live-search -- "<from>" "<to>" [<ISO 8601 time>]');
}
const at = atText === undefined ? new Date() : new Date(atText);
if (Number.isNaN(at.getTime())) fail(`not a time: ${atText ?? ""}`);

const call: OjpCall = { apiKey: readKey(), requestorRef: "jazda_test", now: new Date() };

async function stop(name: string): Promise<string> {
  const root = await postOjp(call, stopRequest(call, name));
  const stops = readStops(root);
  const best = stops[0];
  if (!best) fail(`no stop matches "${name}" (${problems(root).join(", ") || "no problem code"})`);
  console.error(`${name}: ${best.name} (${best.ref}), of ${String(stops.length)} matches`);
  return best.ref;
}

const from = await stop(fromName);
const to = await stop(toName);
const root = await postOjp(call, tripRequest(call, { from, to, at, arriveBy: false }));
const delivery = readTripDelivery(root);
if (delivery.trips.length === 0) fail(`no trips (${problems(root).join(", ") || "no problem code"})`);
const time = (seconds: number): string => new Date(seconds * 1000).toISOString().slice(11, 16);
for (const trip of delivery.trips) {
  const rides = trip.legs.flatMap((leg) => (leg.kind === "ride" ? [leg] : []));
  const first = rides[0]?.calls[0]?.dep;
  const lastCalls = rides[rides.length - 1]?.calls;
  const last = lastCalls?.[lastCalls.length - 1]?.arr;
  console.error(
    `${trip.id}: ${first ? time(first.planned) : "?"} to ${last ? time(last.planned) : "?"} UTC, ` +
      rides.map((ride) => `${ride.line} to ${ride.dir}`).join(", then "),
  );
}
const chosen = delivery.trips[0];
if (chosen) {
  const timeline = compactTrip(chosen, { tripId: "t_live", rev: 1, fetchedAt: delivery.respondedAt });
  console.log(JSON.stringify(timeline, null, 2));
}
