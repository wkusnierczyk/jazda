# The trip timeline contract

The trip timeline is the one object every tier renders ([`docs/trip-timeline.md`](../docs/trip-timeline.md)). This directory fixes its shape, so that the backend that writes it and the watch that reads it cannot drift apart.

| File | What it is |
|:--|:--|
| [`timeline.schema.json`](timeline.schema.json) | The shape, as JSON Schema (draft 2020-12): format version `v` 1, every field name fixed |
| [`fixtures/`](fixtures/) | Sample timelines, sample data only: invented stops, lines, coordinates and times |

The fixtures:

| Fixture | What it covers |
|:--|:--|
| [`direct.json`](fixtures/direct.json) | A walk to the stop and one ride, with a delay |
| [`transfer.json`](fixtures/transfer.json) | A walk, a ride, a transfer with its margin and how often it held, a second ride; the sample in `docs/trip-timeline.md` |
| [`no-live-data.json`](fixtures/no-live-data.json) | A ride with live data, a transfer with no history, a bus leg whose operator publishes no live data (`realtime: false`), a walk from the last stop |

## Who writes them, who reads them

- **The backend writes them.** Each fixture is the compaction of a recorded OJP 2.0 answer in `backend/test/recorded/` (`<name>.xml`, with `<name>.case.json` for what the backend knows beside it: which trip was chosen, the header, the transfers' history). The backend's tests compact each answer and fail when the result differs from its fixture here, compared as parsed JSON, or when the file is not exactly what the script writes. `cd backend && npm run fixtures` rewrites them, and `npm run fixtures -- --check` only checks; a fixture is not edited by hand. To change one, change its recorded answer or the compaction, and run the script. The answers are written by hand in the shape of the platform's, with invented stops and times, until a live answer is recorded and edited into a sample ([`docs/development.md`](../docs/development.md)).
- **The watch reads them.** A Connect IQ test build cannot open files, so `make test` in `watch/app/` copies the fixtures into a gitignored, test-only resource directory with a generated `jsonData` resource for each, which the test build's jungle adds; the tests load each with `loadResource` and parse it with the code that parses a fetched timeline. A `jsonData` resource is parsed by the compiler, not by `makeWebRequest`, so whether a web response parses to the same values is for the runs against the backend to show (#11, #24).
- **The companions** read the timeline from the backend; when their tests need one, they take it from here.

**A change to the contract changes both ends in one pull request**: the schema, the fixtures, `docs/trip-timeline.md`, the backend's output and the watch's parsing together, so that CI (#19), which tests every tier on every push, tests them against each other.

## Checking

```sh
cd tools && npm ci && npm run check-contract
```

[`tools/check-contract.mjs`](../tools/check-contract.mjs) validates every fixture against the schema and then against the rules a schema cannot say, checks that the sample in `docs/trip-timeline.md` is `transfer.json`, and checks that it rejects a set of broken timelines. It needs Node.js 18 or later and one package, Ajv; no backend, no key. `npm run check-contract -- <file>...` checks other files, relative to the directory npm was run from, such as a response saved from the backend. CI (#19) runs it on the Linux runner, in `tools/`, with the Node.js version of `.nvmrc`.

The rules a schema cannot say, which the checker adds:

- A ride's boarding stop has `dep` and no `arr`, its alighting stop `arr` and no `dep`, and every stop between has both.
- Planned times never go backwards along the trip, nor expected times within a ride (between rides they may, when a transfer is missed).
- A transfer's `marginMin` is never more than the whole minutes between the expected arrival before it and the expected departure after it, so it is negative when the transfer is missed.
- On a ride with `realtime: false`, every expected time equals its planned time.
- Latitudes and longitudes have at most 5 decimals.
- Two rides have exactly one transfer between them, and a transfer stands only between two rides; `at` is where the ride before ends, and `fromPl` and `toPl`, when given, are the platforms of that arrival and the next departure.
