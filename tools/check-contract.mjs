#!/usr/bin/env node
// Checks trip timelines against the contract: contract/timeline.schema.json, then the rules a
// schema cannot say. With no arguments it checks every fixture in contract/fixtures/, checks that
// the sample in docs/trip-timeline.md is contract/fixtures/transfer.json, and checks that it
// rejects a set of broken timelines. With file arguments it checks those files only.
//
//   cd tools && npm ci && npm run check-contract [-- file.json ...]
//
// Exit status 0 when everything holds, 1 otherwise. Needs Node.js 18 or later; Ajv is its one
// dependency.

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import Ajv2020 from "ajv/dist/2020.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = join(root, "contract", "timeline.schema.json");
const fixturesDir = join(root, "contract", "fixtures");
const docPath = join(root, "docs", "trip-timeline.md");
const docSample = join(fixturesDir, "transfer.json");

const ajv = new Ajv2020({ allErrors: true });
const validate = ajv.compile(JSON.parse(readFileSync(schemaPath, "utf8")));

// The rules the schema cannot say. Returns a list of problems, empty when the timeline holds.
function rules(t) {
  const problems = [];
  let last = -Infinity; // the latest planned time so far, along the whole trip
  let prevRide = -1; // the index of the ride before, if any
  t.legs.forEach((leg, i) => {
    const where = `legs[${i}]`;
    if (leg.kind === "ride") {
      if (prevRide >= 0) {
        const between = t.legs.slice(prevRide + 1, i).map((l) => l.kind);
        if (between.length !== 1 || between[0] !== "transfer") {
          problems.push(`${where}: two rides need exactly one transfer between them, not [${between.join(", ")}]`);
        }
      }
      prevRide = i;
      const stops = leg.stops;
      let lastExpected = -Infinity; // the latest expected time so far, within this ride
      if (!stops[0].dep) problems.push(`${where}: the boarding stop has no dep`);
      if (!stops[stops.length - 1].arr) problems.push(`${where}: the alighting stop has no arr`);
      if (stops[0].arr) problems.push(`${where}: the boarding stop has an arr`);
      if (stops[stops.length - 1].dep) problems.push(`${where}: the alighting stop has a dep`);
      stops.forEach((s, j) => {
        const at = `${where}.stops[${j}]`;
        if (j > 0 && j < stops.length - 1 && !(s.arr && s.dep)) {
          problems.push(`${at}: a stop between needs both arr and dep`);
        }
        for (const key of ["arr", "dep"]) {
          if (!s[key]) continue;
          const [planned, expected] = s[key];
          if (planned < last) problems.push(`${at}.${key}: planned time earlier than the one before it`);
          last = planned;
          // Expected times may overlap between rides (a missed transfer), never within one.
          if (expected < lastExpected) problems.push(`${at}.${key}: expected time earlier than the one before it in this ride`);
          lastExpected = expected;
          if (!leg.realtime && expected !== planned) {
            problems.push(`${at}.${key}: realtime is false, so expected must equal planned`);
          }
        }
        for (const key of ["lat", "lon"]) {
          if (s[key] !== undefined && Math.abs(s[key] * 1e5 - Math.round(s[key] * 1e5)) > 1e-6) {
            problems.push(`${at}.${key}: more than 5 decimals`);
          }
        }
      });
    }
    if (leg.kind === "transfer") {
      const before = t.legs[i - 1];
      const after = t.legs[i + 1];
      if (before?.kind !== "ride" || after?.kind !== "ride") {
        problems.push(`${where}: a transfer stands between two rides`);
        return;
      }
      const alight = before.stops[before.stops.length - 1];
      const board = after.stops[0];
      if (leg.at !== alight.n) problems.push(`${where}.at: not the stop where the ride before ends`);
      if (leg.fromPl !== undefined && alight.pl !== undefined && leg.fromPl !== alight.pl) {
        problems.push(`${where}.fromPl: not the platform the ride before arrives at`);
      }
      if (leg.toPl !== undefined && board.pl !== undefined && leg.toPl !== board.pl) {
        problems.push(`${where}.toPl: not the platform the ride after leaves from`);
      }
      // The margin is the gap between the expected times less the walk, rounded down: never more
      // than the gap, and so negative whenever the departure is expected before the arrival.
      if (alight.arr && board.dep) {
        const gapMin = Math.floor((board.dep[1] - alight.arr[1]) / 60);
        if (leg.marginMin > gapMin) {
          problems.push(`${where}.marginMin: ${leg.marginMin} is more than the ${gapMin} minutes between the expected times`);
        }
      }
    }
  });
  return problems;
}

function check(timeline) {
  if (!validate(timeline)) {
    return validate.errors.map((e) => `${e.instancePath || "/"} ${e.message}`);
  }
  return rules(timeline);
}

let failed = false;
const fail = (line) => {
  failed = true;
  console.log(`FAIL ${line}`);
};

const args = process.argv.slice(2);
const files = args.length
  ? args.map((f) => resolve(process.env.INIT_CWD ?? process.cwd(), f)) // npm runs scripts in tools/
  : readdirSync(fixturesDir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => join(fixturesDir, f));

if (files.length === 0) fail("no fixtures in contract/fixtures/");

for (const file of files) {
  const name = relative(root, file);
  let timeline;
  try {
    timeline = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    fail(`${name}: ${e.message}`);
    continue;
  }
  const problems = check(timeline);
  if (problems.length) {
    fail(name);
    for (const p of problems) console.log(`     ${p}`);
  } else {
    const bytes = Buffer.byteLength(JSON.stringify(timeline), "utf8");
    console.log(`ok   ${name}: v${timeline.v}, ${timeline.legs.length} legs, ${bytes} bytes minified`);
  }
}

if (args.length === 0) {
  // The sample in docs/trip-timeline.md is the first ```json block, and must be the fixture.
  const doc = readFileSync(docPath, "utf8");
  const block = doc.match(/```json\n([\s\S]*?)\n```/);
  if (!block) {
    fail("docs/trip-timeline.md: no ```json sample");
  } else if (!isDeepStrictEqual(JSON.parse(block[1]), JSON.parse(readFileSync(docSample, "utf8")))) {
    fail(`docs/trip-timeline.md: the sample differs from ${relative(root, docSample)}`);
  } else {
    console.log(`ok   docs/trip-timeline.md: the sample is ${relative(root, docSample)}`);
  }

  // The checker must reject these: each breaks one thing in a valid fixture.
  const base = JSON.parse(readFileSync(docSample, "utf8"));
  const broken = {
    "an unknown format version": (t) => { t.v = 2; },
    "an unknown leg kind": (t) => { t.legs[0].kind = "cycle"; },
    "a zero time": (t) => { t.fetchedAt = 0; },
    "a trip of walks only": (t) => { t.legs = [t.legs[0]]; },
    "a time past 2038-01-19": (t) => { t.legs[1].stops[0].dep[1] = 2147483648; },
    "a time in milliseconds": (t) => { t.fetchedAt *= 1000; },
    "a timeline-level realtime": (t) => { t.realtime = true; },
    "a ride without realtime": (t) => { delete t.legs[1].realtime; },
    "a field the contract does not name": (t) => { t.legs[1].stops[1].delay = 2; },
    "a single time instead of a pair": (t) => { t.legs[1].stops[0].dep = t.legs[1].stops[0].dep[0]; },
    "an alighting stop without arr": (t) => { delete t.legs[1].stops[2].arr; t.legs[1].stops[2].dep = [1773301680, 1773301800]; },
    "planned times going backwards": (t) => { t.legs[3].stops[0].dep[0] = 1773297000; },
    "expected unlike planned on a leg without live data": (t) => { t.legs[3].realtime = false; t.legs[3].stops[2].arr[1] += 120; },
    "expected times going backwards within a ride": (t) => { t.legs[1].stops[1].dep[1] = t.legs[1].stops[1].arr[1] - 60; },
    "a margin larger than the time between": (t) => { t.legs[2].marginMin = 1440; },
    "a margin not negative on a missed transfer": (t) => { t.legs[1].stops[2].arr[1] = t.legs[3].stops[0].dep[1] + 60; },
    "a transfer at another stop": (t) => { t.legs[2].at = "Ried"; },
    "two rides with no transfer between": (t) => { t.legs.splice(2, 1); },
    "two rides with a walk in place of a transfer": (t) => { t.legs[2] = { kind: "walk", to: "Bergdorf", min: 2 }; },
  };
  for (const [what, breakIt] of Object.entries(broken)) {
    const t = structuredClone(base);
    breakIt(t);
    const problems = check(t);
    if (problems.length) console.log(`ok   rejects ${what}: ${problems[0]}`);
    else fail(`accepts ${what}`);
  }
}

process.exit(failed ? 1 : 0);
