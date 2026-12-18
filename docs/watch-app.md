# Watch app

What the watch app does today, and where in `watch/app/` it does it. Its design is in [`architecture.md`](architecture.md), *The watch's fetches and the data's age*, and the backend it talks to in [`api.md`](api.md); how it builds and tests is in [`development.md`](development.md), *The watch tiers*. The screen is a placeholder until the trip pages from the UX mock (#25).

## Pairing

On its first launch the app asks the backend for a pairing code and shows it under *Pair with code*; the status line says *Enter it in the web app*. Once a companion has submitted the code, the app collects its own token and shows the active trip. It polls for the token every `pollSeconds` the backend gives (5 s, kept between 5 and 60), never with two polls in flight ([`api.md`](api.md), *Pairing*).

- **A code expires** after 5 minutes unredeemed. The app shows it for those 5 minutes from when it came and no longer (`------` and *Getting a code* after), since a code typed after it expired is refused with a `404`, which a companion takes as a sign that someone else redeemed it. It goes on claiming until the backend answers `404`, then asks for a new code and shows it.
- **Closing the app while a code is shown** keeps the code, its claim secret and when it came, so opening it again within the claim window resumes the same pairing, showing the code for what is left of its 5 minutes; an expired one gets a new code.
- **A token the backend no longer accepts** (`401`, the watch revoked from a companion) is forgotten at once, and the app asks for a new code, under *Pair again with code*.

The token, the device id, and while pairing the code, its claim secret and its time are small stored values (`source/Store.mc`; [`architecture.md`](architecture.md), *On the watch: small values*). Each is bounded a little over the length [`api.md`](api.md) gives it (a code 16 characters, a claim secret 64, a token 128, a device id 32; the companion's label, shown but not stored, 40): an answer with a longer code, claim secret or token is a failure, and a longer device id or label is dropped. A large stored value can end the app uncatchably. The trip itself is held in memory only, until #26 stores it.

## Fetching the active trip

While the app is open it reads `GET /api/trips/active`, one request at a time, each timed from the answer before (`source/Cadence.mc`, `source/Session.mc`):

- at launch, and at once after pairing;
- after an answer, at `refreshAt` plus 15 s, but no sooner than 30 s and no later than 5 minutes after it; with a trip or with none (the backend gives `refreshAt` in every answer, now plus its idle interval of 5 minutes with no trip or after the arrival); without a usable `refreshAt` (missing, not a number, or before 2020), 5 minutes after it;
- after a failure, 30 s, then 60, 120 and 240 s for each further failure in a row, then every 5 minutes; a `429` starts at 60 s. Every status but `200` and `401` is a failure, the system's own negative codes and `Communications.UNKNOWN_ERROR` (0) included, and so is a `200` whose body is not the read's answer or whose timeline is not one the app can read;
- never while `System.getDeviceSettings().connectionAvailable` is false, which it reads every 30 s and before each request; the request due goes at the first reading that is true;
- a request with no answer after 120 s is given up as a failure, code `-10000`, and cancelled; an answer to it that still comes is dropped, as each answer carries its request's number. No wait is ever longer than 5 minutes, so a clock set back does not hold the next request up.

Closing the app stops its requests. A `200` with a usable `refreshAt` and no `timeline` key at all counts as no active trip too, in case Garmin Connect drops a key whose value is null (the simulator keeps it; a watch is not yet checked). The timeline is checked before anything reads it (`source/Trip.mc`): every field the app reads must be there and of its type, its times within the contract's (from 2020 on), or the answer is a failure; so must `refreshAt`, or it counts as absent. A timeline of a format version the app does not know shows no trip, and *Update the app*.

## The screen

| State | What it shows |
|:--|:--|
| Unpaired | *Pair with code* and the code; `------` until the backend has given one, and once it is older than 5 minutes |
| Paired, a trip | The first ride's line and direction; its expected departure, boarding stop and platform; the last ride's expected arrival and alighting stop; the number of changes; the data's age in minutes, from `fetchedAt` |
| Paired, no trip | *Jazda*, and after a pairing in this session, *Paired with* the companion's label |

Under it, the status line, when there is something to say: *Offline*, *Failed (code)* after a failure (the HTTP status, the system's negative code, or `-10000` for no answer), *Loading the trip*, *Getting a code*, *Enter it in the web app*, *No active trip*, *Update the app*. Then the version, and with *Debug info* on, the commit.

## Its log

A sideloaded build writes a line to `GARMIN/Apps/LOGS/Jazda.TXT` (created by `make sideload`) for each request it sends and each answer: the time, the status code, the status line's state, the seconds to the next request, and while pairing the code shown; a late answer it drops (to a request given up or cancelled) as `drop` and its code. Never the token, the claim secret or the trip.
