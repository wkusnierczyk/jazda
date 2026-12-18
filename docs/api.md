# Backend API

The backend's HTTP interface, which the watch app and the companions call. Every endpoint is under `/api/`. This page grows with the backend; the search is #20's, storing a chosen trip and serving it #22's. Why identity works this way is in [`architecture.md`](architecture.md), *Security and privacy*.

## Conventions

- **JSON** in and out, UTF-8. A request body is a JSON object of at most 1 KB, refused with `413` as soon as more arrives, whether or not its length was declared; an absent body reads as `{}`.
- **Never cached**: every response carries `cache-control: no-store`.
- **Errors** are `{ "error": "<message>" }` with the status code saying what happened. The message is for people; clients act on the status code alone, since the watch may not be handed the body of an error.
- **Times** are ISO 8601 in UTC, with milliseconds: `2026-03-02T07:35:00.000Z`.
- **Authentication**: `Authorization: Bearer <token>`, and nowhere else. A token in the URL is ignored, because URLs end up in logs. A missing, malformed, unknown or revoked token is `401` with `www-authenticate: Bearer realm="jazda"`.
- **Rate limits**: a refused request is `429` with `retry-after` in seconds. A request a limit refuses does not count against that limit, nor against any limit checked with it in the same step. A request with a token counts against the token's limit once the token is accepted, whatever happens to it after: a redemption the pairing limits then refuse still cost the token one request.
- **Methods**: a path called with another method is `405` with `allow`; an unknown path is `404`.

| Status | Meaning |
|:--|:--|
| 200, 201, 204 | Done; 201 when something was created, 204 with no body |
| 400 | The request is malformed: a field missing or of the wrong form; or open data refused a search as asked |
| 401 | No valid token |
| 403 | The token is valid but this device may not do this |
| 404 | No such thing, or not any more: unknown, expired, used or revoked |
| 405 | Wrong method |
| 413 | Body over 1 KB |
| 429 | Over a rate limit; wait `retry-after` seconds |
| 502 | Open data failed: no answer, an error, or an answer the backend cannot read |
| 503 | Too many pairings in flight, a redemption that failed and gave its code back, open data's own rate limit, or a search with no API key configured; try again in `retry-after` seconds |

## Identity without accounts

There are no accounts, names or passwords. A **user** is the set of devices paired together; it begins with the first pairing and ends when its last device is revoked, which deletes everything the backend holds for it.

A **device** is one installation that holds a token: a watch app, a web app in one browser. Each has:

| Field | Meaning |
|:--|:--|
| `id` | 22 characters, base64url; never reused |
| `kind` | `watch-app` or `web-app`; more kinds are added, none renamed |
| `label` | What the device called itself when it paired: 1 to 40 UTF-16 code units, none of them invisible or unprintable: no control, format (bidi overrides, zero-width marks), private-use, unassigned or surrogate code points, and no line or paragraph separators |
| `createdAt` | When it paired |
| `lastSeenAt` | When it last made an authenticated request, to the minute; `null` until it has |

A **token** is `jz1.<user id>.<secret>`: 70 characters, with 32 random bytes of secret. Each device has its own; the backend keeps only its SHA-256, so a token cannot be read back, only replaced. Revoking a device deletes its token at once.

### The watch face (#61)

How the watch face pairs is open (#61), and so is whether the watch app and the face on one watch are one device or two. The device record fits either answer without moving data:

- **Two devices**: the face pairs as the app does, with its own code and the kind `watch-face`, and is listed and revoked on its own. Grouping a watch's app and face for the list would be a nullable column added to devices; existing rows read as ungrouped.
- **One device with two tokens**: tokens are already a table of their own, keyed by their hash and naming their device, so a second token for the face is a second row. Revoking the device deletes both. Rate limits are per token, so each would keep its own.

Only `watch-app` pairs today.

## Pairing

The watch shows a code; a companion submits it; the backend gives each of them its own token. The watch's token goes only to the watch, which collects it with a claim secret it got together with the code and never shows. Someone who reads the code over the watch owner's shoulder can at most redeem it first: they then hold a companion token of their own, and the watch joins their user, but the watch's token never reaches them. The owner's signal is their own redemption failing with `404` for a code the watch still shows or has just shown: the companion then says so, and the owner unpairs the watch from the watch itself (`DELETE /api/devices/{id}` with the watch's own token) and pairs again. The companion label the watch shows (`pairedWith`) is no proof: the redeeming companion chooses it.

```mermaid
sequenceDiagram
    participant W as Watch app
    participant B as Backend
    participant C as Companion
    W->>B: POST /api/pairings {kind, label}
    B-->>W: 201 {code, claimSecret, expiresAt, pollSeconds}
    Note over W: shows the code, keeps the claim secret
    loop every pollSeconds
        W->>B: POST /api/pairings/claim {claimSecret}
        B-->>W: 200 {status: "pending"}
    end
    C->>B: POST /api/pairings/redeem {code, label}
    B-->>C: 201 {watch, device, token}: the companion's own token
    W->>B: POST /api/pairings/claim {claimSecret}
    B-->>W: 200 {status: "paired", device, token, pairedWith}
```

A code is six characters from `23456789ABCDEFGHJKMNPQRSTVWXYZ` (no `0`, `1`, `I`, `L`, `O` or `U`), drawn uniformly: 729 million codes. It lives 5 minutes and is redeemed once. After redemption the watch has 5 minutes to claim its token. A claim can be repeated within those 5 minutes, so an answer lost on its way to the watch can be asked for again; each repeat gives the watch a new token and retires the one before. So the watch never has two claims in flight: it sends the next poll only after the answer to the last, stops polling at the first `paired` answer, and if it ever claims again keeps only the token of the latest answer.

### `POST /api/pairings`

The watch app asks for a code. No token.

```json
{ "kind": "watch-app", "label": "Sample watch" }
```

`kind` is required and must be `watch-app`. `label` is optional; the default is `Watch`.

`201`:

```json
{
  "code": "K7M3QX",
  "claimSecret": "<43 characters>",
  "expiresAt": "2026-03-02T07:35:00.000Z",
  "pollSeconds": 5
}
```

The watch shows `code` and keeps `claimSecret` to itself. `429` past 10 requests in 10 minutes from one address; `503` when 1,000 pairings are in flight; a request refused as busy costs the address nothing. That cap keeps the odds of guessing a live code low, at a cost like the wrong-code limit's: whoever holds about a hundred addresses (an IPv6 /64 counts as one, but one subscriber often has a /56 or a /48) can keep it full and hold up new pairings for everyone while they do. Accepted for a backend run for a few users; a per-prefix cap is the remedy if it is ever needed.

### `POST /api/pairings/redeem`

A companion submits the code the watch shows.

```json
{ "code": "k7m-3qx", "label": "Sample laptop" }
```

`code` is accepted in either case, with spaces or hyphens; anything that cannot be a code is `400`. `label` names the companion, default `Web app`; `kind` may be given and must be `web-app`.

- **Without a token**, the companion becomes the first device of a new user: `201` with its own device and token.

  ```json
  {
    "watch": { "id": "<22 characters>", "kind": "watch-app", "label": "Sample watch" },
    "device": { "id": "<22 characters>", "kind": "web-app", "label": "Sample laptop", "createdAt": "2026-03-02T07:31:10.000Z", "lastSeenAt": null },
    "token": "jz1.<user id>.<secret>"
  }
  ```

- **With a companion's token**, the watch joins that companion's user: `200` with `watch` only. A watch's token is `403`; an invalid one `401`, never a new user.

The watch is listed among the devices once it has claimed its token, not before. `404` for a code that does not exist, expired or was used. `503` when the watch could not be enrolled for a reason of the backend's own: the code is given back, and the same code can be submitted again. `429` past 10 attempts in 10 minutes from one address, right or wrong; and for everyone, for the rest of a 10-minute window in which 500 wrong codes came in from all addresses together. That last limit bounds guessing from many addresses, at the cost of letting such guessing hold up pairing for everyone for those minutes; one IPv6 subscriber with a /56 or /48 has enough /64s to reach it.

### `POST /api/pairings/claim`

The watch polls with its claim secret in the body, `pollSeconds` after the answer to its last poll, never with two polls in flight (a repeated successful claim retires the token the one before gave). No token.

```json
{ "claimSecret": "<43 characters>" }
```

- `200` `{ "status": "pending", "expiresAt": "...", "pollSeconds": 5 }` until a companion has redeemed the code and the watch is enrolled in the companion's user.
- `200` once it has:

  ```json
  {
    "status": "paired",
    "device": { "id": "<22 characters>", "kind": "watch-app", "label": "Sample watch", "createdAt": "2026-03-02T07:31:15.000Z", "lastSeenAt": null },
    "token": "jz1.<user id>.<secret>",
    "pairedWith": "Sample laptop"
  }
  ```

  The watch keeps `token` and stops polling. `pairedWith` is the label the redeeming companion gave itself, for display only: it proves nothing about who that is.

- `404` when the pairing is unknown or over: the code expired unredeemed, the claim window passed, the watch was revoked in between, or the user's last device was, which ends the user and every watch it had enrolled. The watch asks for a new code.
- `400` for a malformed claim secret; `429` past 150 polls in 10 minutes from one address.

## Devices

### `GET /api/devices`

The caller's user's devices, oldest first, with `current` marking the caller.

```json
{
  "devices": [
    { "id": "...", "kind": "web-app", "label": "Sample laptop", "createdAt": "...", "lastSeenAt": "...", "current": true },
    { "id": "...", "kind": "watch-app", "label": "Sample watch", "createdAt": "...", "lastSeenAt": "...", "current": false }
  ]
}
```

### `DELETE /api/devices/{id}`

Revokes a device of the caller's user, the caller itself included: its token stops working at once. `204`; `404` when the user has no such device. Revoking the last device deletes the user.

## Trip search

A companion plans a trip in two steps: it finds the two stops by name, then searches connections between them. Both are answered from Open Journey Planner 2.0 on opentransportdata.swiss, one call each, with the backend's key; the companion never sees OJP or the key. Only a companion searches: a watch's token is `403`, since the watch never plans a trip ([`architecture.md`](architecture.md), *Tiers*). Choosing a connection and making it the active trip is #22's.

### `POST /api/stops/search`

Stops whose name matches what the user typed, best match first, at most about ten.

```json
{ "query": "See" }
```

`query` is 2 to 64 characters, none of them a control character, trimmed. A companion asks once a name has been entered, not on each character typed ([`architecture.md`](architecture.md), *The caching rule*). `200`:

```json
{
  "stops": [
    { "ref": "sample:3101", "name": "Seeburg (Seeburg)", "lat": 47.10356, "lon": 8.21477 },
    { "ref": "sample:2101", "name": "Seewil (Seewil)", "lat": 47.21034, "lon": 8.41277 }
  ]
}
```

`ref` is OJP's reference of the stop place, opaque to the companion, which passes it back as `from` or `to`; `name` is the name to show; `lat` and `lon`, 5 decimals, may be missing. Only stop places are listed, and only results OJP marks complete (an incomplete one would need refining before a trip could use it). No match is an empty list; `502` when OJP reports a failure (a problem that is not a note, or a false status) with no results.

### `POST /api/trips/search`

Connections between two stops, leaving at a time or arriving by one.

```json
{ "from": "sample:1101", "to": "sample:1105", "at": "2026-03-12T06:40:00.000Z", "arriveBy": false }
```

`from` and `to` are stop `ref`s, different; `at` is an ISO 8601 time with its zone, within a year of now, now when absent; `arriveBy`, default `false`, makes `at` the latest arrival instead of the earliest departure. `200`, up to five connections in OJP's order:

```json
{
  "connections": [
    {
      "ref": "<opaque>",
      "legs": [
        {"kind": "walk", "to": "Lindenau", "min": 9},
        {"kind": "ride", "line": "IC 41", "dir": "Seeburg", "realtime": true, "stops": ["..."]},
        {"kind": "transfer", "at": "Bergdorf", "fromPl": "4", "toPl": "11", "marginMin": 6},
        {"kind": "ride", "line": "RE 17", "dir": "Oberwil", "realtime": true, "stops": ["..."]}
      ]
    }
  ]
}
```

- **`legs`** are the trip timeline's legs exactly ([`trip-timeline.md`](trip-timeline.md), `contract/timeline.schema.json`), so a companion shows a connection with the code that shows a trip. Their times are the timeline's, Unix seconds in `[planned, expected]` pairs, not ISO 8601. Walks and margins are timed at OJP's walking pace until the user's pace is stored; `heldPct` is absent, as a search has no history.
- **`ref`** names the connection for the step that makes it a trip (#22): opaque, not a secret, and not trusted, since a forged one can only name another connection.
- No connection is an empty list: OJP said it found none, sent no trips with only notes beside them (`TRIP_REALTIMEINCOMPLETE` and the like), or found walks only, which are no connection (the timeline needs a ride). `404` when OJP does not know `from` or `to`; `400` when it refuses the request itself: `at` outside the timetable it holds (it often holds less than the year allowed here, as the timetable changes each December), or `from` and `to` the same place under two references. A connection OJP writes in a shape the timeline cannot carry is left out, and the others are kept; when none is left, or OJP reports any other problem or a false status, `502`.

How an OJP answer becomes the timeline, which the contract's fixtures pin down:

- A `TimedLeg` is a ride. `line` is the published service name spaced from its category (`IC41` is `IC 41`), or the mode and the number for a bus or a tram (`Bus 512`); `dir` is the destination text. The platform is the estimated quay, else the planned one, left out when longer than the schema's 8 characters.
- A ride is `realtime: false` when no stop of it has a live time (`RecordedAtTime` or `EstimatedTime`) and nothing in it is cancelled: OJP 2.0 has no flag for "no live data", so a leg whose operator sends none has timetabled times only. A ride with live data takes each stop's recorded time, else its estimated one; a time with neither keeps the last delay known before it on the ride, and no expected time comes before the one before it. `Cancelled` on the service makes the ride `cancelled`; `NotServicedStop` makes the stop `cancelled`, and so do `NoBoardingAtStop` on the boarding stop and `NoAlightingAtStop` on the alighting one, where the user can no longer get on or off.
- Walks (`ContinuousLeg` on foot, `TransferLeg` on foot) before the first ride and after the last are walk legs, rounded up to whole minutes; between two rides they are the transfer's walk, counted in `marginMin`, never sent as walks. A walk takes its `WalkDuration` and `BufferTime` when OJP gives them apart (a buffer, such as a check-in, is time the user cannot spend), else its whole `Duration`, which for a `TransferLeg` on this platform is the minimum time the change takes (not the wait after it), so the margin errs short. A connection with a leg by other means (a bicycle, a taxi, shuttle or check-in transfer, even one offered beside a walk), a transfer missed by more than a day, or planned times going backwards is left out, as the timeline cannot carry it. A boarding stop's live arrival sets the delay its departure starts from.
- Coordinates come from the answer's places, by stop point; `fetchedAt` is OJP's response time.

## Rate limits

| What | Key | Limit |
|:--|:--|:--|
| Asking for a code | Client address | 10 in 10 min |
| Submitting a code | Client address | 10 in 10 min, right or wrong |
| Wrong codes | Everyone | 500 in 10 min, then no code is accepted until the window ends |
| Claim polls | Client address | 150 in 10 min |
| Any request with a token | The token | 30 a minute |
| Trip searches | The user, all its devices | 10 in 10 min |
| Stop searches | The user, all its devices | 30 in 10 min |

The per-token limit is provisional: it is sized for the watch app's poll every 30 to 60 s and the face's every 5 minutes (`TOKEN_LIMIT` in `backend/src/config.ts`). Reads cost no open data calls, so it caps what one leaked or runaway token costs the backend: [`architecture.md`](architecture.md), *Open data: limits, refresh and caching*, sizes it and proposes 12 a minute, which is open for the owner; it stays 30 until then. The open data quota itself is protected by the caching rule and the backend-wide budget in that section. Searches are what call open data on a user's request, and the key allows 50 calls a minute and 20,000 a day for everyone, so each kind has its own limit per user, checked together with the token's: a search either refuses costs neither. Searches are also callers of the backend-wide budget, which #32 builds (`TRIP_SEARCH_LIMIT`, `STOP_SEARCH_LIMIT`).

Client addresses are the ones Cloudflare reports. An IPv4 address counts as it is; an IPv6 address counts as its /64, since one host usually holds a whole /64, and an IPv4-mapped IPv6 address as its IPv4 address. Many phones can share one IPv4 address behind a carrier's NAT, so the per-address limits are set well above what one person pairing needs.

## Storage

Pairing and devices live in Durable Objects with SQLite storage, as `architecture.md`'s *Storage and persistence* has it:

- **`User`**, one per user, named by the user id in its tokens: the devices, their token hashes, the per-token and per-user counters, and the watches enrolled by a redeemed code but not yet claimed. A claim turns an enrollment into a device there, in one step, so a claim cut short can simply be repeated. Its tables are created by the first device and never by a lookup or a claim, so a token naming a user that does not exist leaves nothing behind, and a user whose last device was revoked cannot come back.
- **`Pairings`**, one for the whole backend: the pairings in flight and the per-address counters. Client addresses are kept only as salted hashes, and only until their window ends; an alarm deletes ended pairings and counters.

Why Durable Objects and not KV: a code must be used once and a limit must count exactly, which takes a read and a write that no other request can come between. A Durable Object is one single-threaded instance with transactional storage, so it gives exactly that. KV is eventually consistent: a write can take 60 seconds or more to be seen elsewhere, so a code could be redeemed twice, a revoked token could keep working for a minute, and counters would undercount; Cloudflare advises against it for frequently written keys and atomic operations. The Workers rate limiting binding is approximate and counts per location. The cost is that `Pairings` is a single object: it handles on the order of a thousand requests a second, far more than pairing needs, and could be split by the code's first character if that ever changed. Durable Objects with SQLite are on the Workers Free plan too (100,000 requests and 100,000 rows written a day; [`architecture.md`](architecture.md), *Running on Cloudflare*); each authenticated request writes a row for its token's counter, and once a minute another for its device's `lastSeenAt`.
