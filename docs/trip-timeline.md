# Trip timeline model

Every tier renders one object, the trip timeline, at a different fidelity. The backend keeps it true, the phone edits it, the watch app shows all of it, the face shows one line of it.

The timeline is a list of legs (walk, ride, transfer); a ride has its stops, each with two clocks, planned and expected. The watch derives everything else locally (current phase, progress, next stop), so it only needs new data when an expected time changes; the transfer margin comes from the backend, which knows the user's pace.

## The contract

The timeline's shape is a contract between the backend that writes it and the tiers that read it, in [`contract/`](../contract/README.md):

- [`contract/timeline.schema.json`](../contract/timeline.schema.json), the JSON Schema of format version 1, with every field name below fixed.
- [`contract/fixtures/`](../contract/fixtures/), sample timelines: a direct ride, a trip with a transfer, and a leg without live data. The backend's compaction writes them from recorded OJP answers (`npm run fixtures` in `backend/`) and its tests fail when they differ; the watch's tests parse them, so a change to the shape breaks both sides' tests at once.
- `tools/check-contract.mjs`, which checks the fixtures against the schema and against the rules a schema cannot say: `cd tools && npm ci && npm run check-contract`.

A change to the contract changes the schema, the fixtures, this page, the backend and the watch in one pull request. [`contract/README.md`](../contract/README.md) says who writes the fixtures and who reads them.

```json
{
  "v": 1,
  "tripId": "t_8f2c",
  "rev": 14,
  "fetchedAt": 1773297060,
  "legs": [
    {"kind": "walk", "to": "Lindenau", "min": 9},
    {"kind": "ride", "line": "IC 41", "dir": "Seeburg", "realtime": true,
     "stops": [
       {"n": "Lindenau", "pl": "7", "dep": [1773297720, 1773297840], "lat": 47.31205, "lon": 8.62417},
       {"n": "Mühlegg", "arr": [1773299880, 1773300000], "dep": [1773300000, 1773300120], "lat": 47.18833, "lon": 8.02561},
       {"n": "Bergdorf", "pl": "4", "arr": [1773301680, 1773301800], "lat": 47.06412, "lon": 7.71180}
     ]},
    {"kind": "transfer", "at": "Bergdorf", "fromPl": "4", "toPl": "11", "marginMin": 6, "heldPct": 94},
    {"kind": "ride", "line": "RE 17", "dir": "Oberwil", "realtime": true,
     "stops": [
       {"n": "Bergdorf", "pl": "11", "dep": [1773302280, 1773302280], "lat": 47.06412, "lon": 7.71180},
       {"n": "Ried", "arr": [1773302940, 1773302940], "dep": [1773303000, 1773303000], "lat": 46.99273, "lon": 7.80664},
       {"n": "Oberwil", "pl": "2", "arr": [1773303660, 1773303660], "lat": 46.91530, "lon": 7.86022}
     ]}
  ]
}
```

This is [`contract/fixtures/transfer.json`](../contract/fixtures/transfer.json), and the check fails if the two differ. Sample data: the stops, lines, coordinates and times are invented.

## Fields

Every field is required unless marked optional. A reader ignores a field it does not know; the backend sends no field the schema does not name.

**The timeline**

| Field | Type | Meaning |
|:--|:--|:--|
| `v` | integer | The format version, 1. See *Versions* |
| `tripId` | string | The backend's id of the trip, opaque to readers |
| `rev` | integer | The revision, raised by one whenever anything but `fetchedAt` changes: the same `tripId` and `rev` mean the same legs |
| `fetchedAt` | time | When the backend last fetched the trip from open data. The data age the watch shows is the clock minus `fetchedAt`, so it keeps growing while the backend serves its last good timeline. When the watch fetches, and when the age counts as old on each tier: [`architecture.md`](architecture.md), *The watch's fetches and the data's age* |
| `legs` | array | The legs, in the order they are travelled; at least one is a ride, which gives the trip its times |

**A walk** (`"kind": "walk"`)

| Field | Type | Meaning |
|:--|:--|:--|
| `to` | string | Where the walk ends: a stop, or the destination after the last one |
| `min` | integer | Its length in whole minutes, at the user's pace, rounded up: a countdown from it errs towards leaving early |

**A ride** (`"kind": "ride"`): one vehicle, from boarding to alighting

| Field | Type | Meaning |
|:--|:--|:--|
| `line` | string | The line as signed: `IC 41`, `S 23`, `Bus 512` |
| `dir` | string | The direction shown on the vehicle |
| `realtime` | boolean | `false` when the operator publishes no live data for this leg: the UI must say so rather than imply punctuality, and every expected time equals its planned one |
| `cancelled` | `true`, optional | Present only when the whole ride is cancelled |
| `stops` | array | At least two stops, boarding to alighting, those between included |

**A stop**, in a ride's `stops`

| Field | Type | Meaning |
|:--|:--|:--|
| `n` | string | The stop's name |
| `pl` | string, optional | The platform, track or stand, as the operator names it |
| `arr` | pair | Arrival. Not on the boarding stop; required on every other |
| `dep` | pair | Departure. Not on the alighting stop; required on every other |
| `lat`, `lon` | number, optional | Degrees, at most 5 decimals (about 1 m, which a 32-bit `Float` holds), for the watch app's GPS progress and its leave-in countdown from where the user is; both or neither |
| `cancelled` | `true`, optional | Present only when the vehicle no longer serves this stop |

**A transfer** (`"kind": "transfer"`): between the ride before it and the ride after it. Two rides always have exactly one transfer between them, and nothing else: a walk within the change, even to a stop of another name, is counted in `marginMin`, not sent as a walk

| Field | Type | Meaning |
|:--|:--|:--|
| `at` | string | The stop where the ride before ends |
| `fromPl`, `toPl` | string, optional | The platform of that arrival and of the next departure |
| `marginMin` | integer | Minutes to spare: the expected departure after less the expected arrival before, less the walk between them at the user's pace, rounded down. Never more than the gap itself, so negative when the transfer is missed |
| `heldPct` | integer 0–100, optional | How often this transfer held over recent days, from historical arrival data; absent when there is none |

**Times.** A *time* is an integer in Unix seconds, UTC, from 1577836800 (2020-01-01) to 2147483647 (2038-01-19 03:14:07 UTC): it fits Monkey C's 32-bit `Number`, and the lower bound catches a zero, a relative time or milliseconds. A *pair* is `[planned, expected]`, two times. The 2038 limit is the contract's, and a later version that needs to pass it changes `v`.

**Live data is per leg.** `realtime` belongs to each ride, never to the timeline: one trip can mix a train with live data and a bus without.

**Split by leg.** Every value a leg needs is copied into it, never pointed to: no leg or stop refers to another by index, and a transfer repeats the stop, platforms and margin it takes from the rides around it. The only values shared are the four header fields. So the watch can store the trip in small values, a leg or a run of stops each, and rebuild it from them: [`architecture.md`](architecture.md), *On the watch: small values*, has the keys, how a new `rev` is written and switched to whole, and when the watch reads them.

## Versions

`v` is raised by any change a reader of the previous version cannot read correctly: a field removed, renamed, retyped or given a new meaning, a new required field, a new leg kind. A new optional field that a reader may ignore keeps `v`, and is added to the schema, the fixtures and this page all the same. A reader that meets a `v` it does not know shows no trip and says the app needs updating, rather than guess. Tiers of different releases meet in use ([`development.md`](development.md), *One version*); how the backend keeps serving the version an older watch reads is decided with the first change of `v`.

## Revisions and changes

Version 1 is the whole timeline, sent on every fetch. Whether later fetches send only the stops whose expected time changed since a `rev` is #37's, decided from the size budget below.

## Size budget

**To be decided**, from the measurements of #11. What is known so far:

- `makeWebRequest` parses the whole response into the requesting process's memory. Past the limit it answers `NETWORK_RESPONSE_TOO_LARGE` (-402) or `NETWORK_RESPONSE_OUT_OF_MEMORY` (-403, API level 3.0.0); a crash is also possible, as with a large `Storage.setValue()` ([`architecture.md`](architecture.md), *On the watch: small values*).
- The tightest process is the watch face's background service, 64 KB on the products of 0.1.0: a JSON answer of a few KB left 38 KB of it free, eight small records parsed left 51 KB. The watch app has far more room: 768 KB in the definition of the epix 2 Pro 47 mm, 763 KB measured.
- The fixtures are under 1 KB each, minified (`check-contract` prints each one's size): two rides of three stops and a transfer take under 900 bytes, and a stop with coordinates about 100.
- The stored copy does not grow with the response: the watch stores a timeline in values of a few hundred bytes, at most 32 of them, about 50 stops of the fixtures' kind; a timeline that needs more is not stored. The budget keeps under that, or changes the cap with it.

What decides it: the largest timeline the face's background service and the watch app parse on the epix 2 Pro and the fenix 7X, with the free memory left after parsing, less a margin. From it follow the budget written here and checked by `check-contract`, whether the face's fetch leaves out what only the watch app uses (the coordinates), and whether deltas (#37) are needed.

## Phase

Phase is a pure function of the timeline and the clock:

| Condition | Phase |
| --- | --- |
| Before the first departure | Before |
| Inside a ride leg | Riding |
| Between an arrival and the next departure | Transfer |
| A transfer whose `marginMin` went negative, a `cancelled` ride, or a ride whose boarding or alighting stop is `cancelled` | Disrupted |
| After the last arrival | Arrived |

Disrupted wins over Before, Riding and Transfer. A cancelled stop between boarding and alighting does not disrupt the trip by itself: the user stays on board.

GPS only refines progress inside a ride leg and, in the watch app, the leave-in countdown before the first departure ([`architecture.md`](architecture.md), *The leave-in countdown*).
