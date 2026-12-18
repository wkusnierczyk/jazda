# Watch app

What the watch app does today, and where in `watch/app/` it does it. Its design is in [`architecture.md`](architecture.md), *The watch's fetches and the data's age*, and the backend it talks to in [`api.md`](api.md); how it builds and tests is in [`development.md`](development.md), *The watch tiers*. The screen is a placeholder until the trip pages from the UX mock (#25).

## Pairing

On its first launch the app asks the backend for a pairing code and shows it under *Pair with code*; the status line says *Enter it in the web app*. Once a companion has submitted the code, the app collects its own token and shows the active trip. It polls for the token every `pollSeconds` the backend gives (5 s, kept between 5 and 60), never with two polls in flight ([`api.md`](api.md), *Pairing*).

- **A code expires** after 5 minutes unredeemed. The app shows it for those 5 minutes from when it came and no longer (`------` and *Getting a code* after), since a code typed after it expired is refused with a `404`, which a companion takes as a sign that someone else redeemed it. It goes on claiming until the backend answers `404`, then asks for a new code and shows it.
- **Closing the app while a code is shown** keeps the code, its claim secret and when it came, so opening it again within the claim window resumes the same pairing, showing the code for what is left of its 5 minutes; an expired one gets a new code.
- **A token the backend no longer accepts** (`401`, the watch revoked from a companion) is forgotten at once, and the app asks for a new code, under *Pair again with code*.

The token, the device id, and while pairing the code, its claim secret and its time are small stored values (`source/Store.mc`; [`architecture.md`](architecture.md), *On the watch: small values*). Each is bounded a little over the length [`api.md`](api.md) gives it (a code 16 characters, a claim secret 64, a token 128, a device id 32; the companion's label, shown but not stored, 40): an answer with a longer code, claim secret or token is a failure, and a longer device id or label is dropped. A large stored value can end the app uncatchably. The trip has stored values of its own (*Keeping the trip*, below).

## Fetching the active trip

While the app is open it reads `GET /api/trips/active`, one request at a time, each timed from the answer before (`source/Cadence.mc`, `source/Session.mc`):

- at launch, and at once after pairing;
- after an answer, at `refreshAt` plus 15 s, but no sooner than 30 s and no later than 5 minutes after it; with a trip or with none (the backend gives `refreshAt` in every answer, now plus its idle interval of 5 minutes with no trip or after the arrival); without a usable `refreshAt` (missing, not a number, or before 2020), 5 minutes after it;
- after a failure, 30 s, then 60, 120 and 240 s for each further failure in a row, then every 5 minutes; a `429` starts at 60 s. Every status but `200` and `401` is a failure, the system's own negative codes and `Communications.UNKNOWN_ERROR` (0) included, and so is a `200` whose body is not the read's answer or whose timeline is not one the app can read;
- never while `System.getDeviceSettings().connectionAvailable` is false, which it reads every 30 s and before each request; the request due goes at the first reading that is true;
- a request with no answer after 120 s is given up as a failure, code `-10000`, and cancelled; an answer to it that still comes is dropped, as each answer carries its request's number. No wait is ever longer than 5 minutes, so a clock set back does not hold the next request up.

Closing the app stops its requests. A `200` with a usable `refreshAt` and no `timeline` key at all counts as no active trip too, in case Garmin Connect drops a key whose value is null (the simulator keeps it; a watch is not yet checked). The timeline is checked before anything reads it (`source/Trip.mc`): every field the app reads must be there and of its type, its times within the contract's (from 2020 on), or the answer is a failure; so must `refreshAt`, or it counts as absent. A timeline of a format version the app does not know shows no trip, and *Update the app*.

## Keeping the trip

The active trip is stored on the watch, so that the app shows it at once when opened, with no connection, and keeps it through tunnels, a phone out of reach or the backend down: the scheme of [`architecture.md`](architecture.md), *On the watch: small values*, as written there (`source/TripStore.mc`, the values in `source/TripValues.mc`, each write through `source/Shelf.mc`).

- **Written on each new revision, and only then.** An answer with the `tripId` and `rev` already stored rewrites the index alone, with its new `fetchedAt`: one value. A new revision, or another trip, is written whole to the set of values not in use, a walk or a transfer a value each and a ride's stops in runs of about two, and the index switches to it last, so whatever stops a write half-way (the app closed, an Out Of Memory end), the revision before stays readable whole. The transfer fixture is six values.
- **Every write is checked first**: skipped below 8,192 bytes of free memory, refused when the store is full, and a trip of more than 32 values or with a value estimated over 600 bytes is not stored. One that cannot be made stops the sequence, keeps the revision before, is recorded in `tripWrite` (with its own margin, 4,096 bytes), and is tried again at the next answer; the screen says so (below). The trip fetched is shown all the same. One exception keeps no revision: a trip too large to store that is not the one stored ends the stored one, so that the watch never shows the wrong trip (an end that cannot be written keeps its reason, and the next answer tries it all again).
- **Read back at launch**: the index, `tripWrite`, then the values of the index's generation, joined into the timeline and checked as a fetched one is; shown only while paired, but read unpaired too, since the next write continues from the stored index. A value missing or of another generation, read twice, means a torn store: no trip is shown until the next answer, which is written whole. A stored trip of a format version the app does not know shows no trip, and *Update the app*. An index that is not one (another build's) counts as none, keeping its generation when it has one, and both sets are taken as holding the most values, so the next two writes trim them. A `tripWrite` without a code is not shown, and a mark of ended on an index without the header this app writes (format version, `tripId`, `rev`, `fetchedAt`) is not trusted. The generation after 1,073,741,823 is 2 again, so the two sets still alternate and the count never overflows.
- **Ended** an hour after the last expected arrival, by the watch's clock (`Trip.GRACE`), whether or not the app has a connection: the backend keeps a trip an hour after its last arrival, and an hour leaves room for a delay the watch has not heard of in a tunnel. Checked at launch and at every wake, every 30 s at the most. The trip ended is the one shown, whether or not the store held it (its write may have failed): its header goes into the index, marked ended, with no values, and the trip is not shown or written again, whatever the backend still says of it. Also ended, marked, when the backend answers that there is no active trip (again the trip shown, or the one stored when none is shown); and ended unmarked when it refuses the token (`401`), so that the same trip is shown again once the watch is paired again. An end the store cannot write (short of memory) is tried again at every wake until it is, or until another trip is written, and a later end does not displace a marked one still waiting; the trip is not shown meanwhile. The ended trip's values stay, outside the index, until the next trip's write overwrites or trims them, as the scheme has it.

## The data's age

The trip's screen shows the data's age, the clock less `fetchedAt` in whole minutes, in amber once it counts as old (`source/Age.mc`; [`architecture.md`](architecture.md), *When the data counts as old*):

- **Only in the monitored span**, from 60 minutes before the first expected departure to the last expected arrival; before and after it, never amber, however old.
- **Amber past 12 minutes** until 15 minutes before the first departure, and **past 5 minutes** from then to the arrival.
- **The counted age** sets the colour: the clock less the latest of `fetchedAt`, the start of the current phase (the span's, or 15 minutes before the departure), `got` (when this watch first stored the trip) and the app's launch. So an app opened on an old stored trip, or a phase whose shorter threshold the data already passes as it begins, is not amber before the app has had its chance to fetch.

*Offline* shows on the status line, under the age, while `connectionAvailable` is false.

## The screen

| State | What it shows |
|:--|:--|
| Unpaired | *Pair with code* and the code; `------` until the backend has given one, and once it is older than 5 minutes |
| Paired, a trip | The first ride's line and direction; its expected departure, boarding stop and platform; the last ride's expected arrival and alighting stop; the number of changes; the data's age in minutes, from `fetchedAt`, in amber when it counts as old; and when the trip could not be stored, *Not saved*, the time, and why: *low memory*, *storage full*, *trip too large*, or *cut off* (a write that never ended, found at launch) |
| Paired, no trip | *Jazda*, and after a pairing in this session, *Paired with* the companion's label |

Under it, the status line, when there is something to say: *Offline*, *Failed (code)* after a failure (the HTTP status, the system's negative code, or `-10000` for no answer), *Loading the trip* (until the first answer, unless a stored trip is shown), *Getting a code*, *Enter it in the web app*, *No active trip*, *Update the app*. Then the version, and with *Debug info* on, the commit and the trip store's last write: `W` its writes, `D` its deletes, the milliseconds they took, and the least free memory before a write, in KB.

**The storage probe.** With *Debug info* on when the menu opens (MENU), the menu has *Storage probe* after the settings. It writes, to a key of its own, a value of two stops as the fixtures have them (349 bytes by the store's estimate) and the largest single stop the contract allows in Latin letters (514), each with the app's free memory brought down to just over the 8,192-byte margin by ballast, then deletes it, and shows for each the estimate, the free memory before the write and the time it took (`source/Probe.mc`). It is the measurement [`architecture.md`](architecture.md) asks of the watch, *On the watch: small values*: the 400- and 600-byte estimates and the margins follow what it finds. An Out Of Memory end, which no `catch` stops, closes the app; the log's last line then says which value.

## Its log

A sideloaded build writes a line to `GARMIN/Apps/LOGS/Jazda.TXT` (created by `make sideload`) for each request it sends and each answer: the time, the status code, the status line's state, the seconds to the next request, while pairing the code shown, and after a trip write that did not complete, `stored` and its code; a late answer it drops (to a request given up or cancelled) as `drop` and its code. Each write of the trip store logs its key, its milliseconds and the free memory before it (`store trip.1.0 19 ms, free 712345`), a skipped one `skipped` and the free memory, and each delete its key and milliseconds; the storage probe logs each value's estimate and free memory before writing it, and the outcome after. Never the token, the claim secret or the trip's contents.
