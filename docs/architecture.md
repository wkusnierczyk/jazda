# Architecture

Four tiers form a star around the backend, not a chain. The watch reaches the backend on its own, through the Garmin Connect app, so a closed or killed companion app never blinds the watch.

## Tiers

```mermaid
flowchart TB
    OD["opentransportdata.swiss<br/>OJP 2.0 trips, SIRI-SX disruptions<br/>formation, historical actual data"]
    BE["Backend (Cloudflare Worker)<br/>holds the API key, pairs devices, stores trips<br/>compacts OJP XML into the timeline JSON<br/>one monitor per active trip<br/>detects transfer risk, sends push alerts"]
    CO["Companions (Android app, web app)<br/>plan and save trips; pace, settings, tickets<br/>receive push alerts; not needed while riding"]
    GC["Garmin Connect app<br/>carries all watch HTTP<br/>mirrors phone alerts"]
    subgraph Watch["Watch (epix 2 Pro, fenix 7X)"]
        WA["Watch app<br/>pulls trip from backend<br/>GPS progress, all pages<br/>publishes complications"]
        WF["Watch face<br/>own fetch, every 5 min<br/>at the backend's pace<br/>interpolates each minute"]
    end
    OD <-->|"HTTPS, API key here only"| BE
    CO <-->|"trips, settings, push"| BE
    GC <-->|"all watch requests"| BE
    WA <--> GC
    WF <--> GC
    WA -->|complications| WF
    CO -.->|"Mobile SDK messages, Android only,<br/>only while the watch app is open"| WA
```

Solid lines are the paths the product depends on. The dashed link is a speed-up: instant sync, and ticket transfer, when the Android app and the watch app are both open.

| Tier | Owns | Keeps | Never does |
| --- | --- | --- | --- |
| Watch face | The one-line glance: next action, its time, delay, progress bar | The active trip's compact timeline | GPS tracking; talking to the companion |
| Watch app | All trip detail: stops, transfer, platform, sector, ticket; GPS progress; settings a wrist can handle | Active trip (the next one too, later), pairing token, ticket QR payloads | Planning a trip from scratch |
| Companions | Planning, saved and recurring trips, pace, tickets, alert preferences, links to maps | Saved trips, ticket files, profile | Being required during the ride |
| Backend | API key, pairing, trip store, OJP compaction, per-trip monitoring, push | Profiles, trips until arrival plus grace period, push tokens | Holding tickets or location history |

## Communication paths

Every path the product depends on is a pull over HTTPS from a tier that is awake. Pushes are used only where the platform delivers them reliably: the phone's own notification system.

| Path | Mechanism | When it runs | Caveat |
| --- | --- | --- | --- |
| Backend → open data | OJP 2.0 (XML), SIRI-SX (XML), REST formation | On plan; each active trip's monitor every 1, 2 or 5 min by an adaptive interval, never on a read (*Open data: limits, refresh and caching*) | Per-key rate limits |
| Watch app → backend | `makeWebRequest`, JSON, carried by the Garmin Connect app | Only while open: on launch, then after each of the monitor's refreshes, 30 s to 5 min apart; nothing while no connection is up (*The watch's fetches and the data's age*) | Response size limited by watch memory, so the backend sends compact JSON only |
| Watch face → backend | Background temporal event + `makeWebRequest` | Every 5 min, all day, at the pace the backend sets with `refreshAt`: never sooner than 5 min after the last run, never later than 30 (*The watch's fetches and the data's age*) | A face can only communicate from its background process |
| Watch app → watch face | Complications: a device app publishes up to four; only watch faces subscribe; a background service can publish | On each trip update | Narrow payload (value, labels, unit); [reports](https://forums.garmin.com/developer/connect-iq/f/discussion/378515/has-something-changed-in-a-recent-ciq-regarding-passing-custom-complications-to-watch-faces) of custom complications not reaching faces |
| Companion ↔ backend | HTTPS JSON | On edit; push token registration | None significant |
| Backend → user | Push to the phone, mirrored to the watch by Garmin Connect | On transfer risk, cancellation, platform change | Needs the companion installed and notifications allowed |
| Android app ↔ watch app | Connect IQ Mobile SDK messages | Only while the watch app is open | Background wake by phone message [is unreliable](https://forums.garmin.com/developer/connect-iq/f/discussion/433940/does-background-registerforphoneappmessageevent-actually-wake-a-watch-app-on-real-devices-fr265-ciq-5-2) on real devices |
| Watch → user, secondary | Connect IQ notifications (API level 5.1.0) | When the watch app or its background detects risk | They [don't enter the native notification list](https://forums.garmin.com/developer/connect-iq/f/discussion/406092/new-notifications-api/1909678) |

Two decisions follow:

1. The face fetches for itself rather than depending on the watch app. Complications are published too, so the trip can also appear on other faces, but nothing relies on them.
2. Alerts originate in the backend, because it is the only tier that is always awake. The watch-side check is a fallback for when the phone has no push token.

## Open data: limits, refresh and caching

Every call to opentransportdata.swiss counts against a per-key limit, and the backend's one key per API is shared by every user. This section sizes the trip monitor's refresh against those limits and sets the rule that keeps everything else off them. How often the watch fetches from the backend, and when its data counts as old, follows from it: *The watch's fetches and the data's age*, below.

### The limits

Each API has a key of its own (the platform's page on keys: "Pro API kann nur ein Schlüssel bezogen werden", only one key can be obtained per API), and every limit is per key, so OJP 2.0, the formation service and SIRI-SX each have a budget of their own. All the keys are Worker secrets (*Security and privacy*). Read on 2026-12-18 from the platform's *Limits and costs* page:

| API | Per minute | Per day | What Jazda uses it for |
|:--|--:|--:|:--|
| OJP 2.0: every request type (`TripRequest`, `TripRefineRequest`, `TripInfoRequest`, `LocationInformationRequest`) shares one budget | 50 | 20,000 | Planning, stop search, refreshing a trip |
| Train Formation Service | 50 | 20,000 | Sectors and coach positions |
| SIRI-SX unplanned | 2 | 3,000 | Not in 0.1.0 (*Situations*, below) |
| SIRI-SX planned | 10 an hour | 48 | Not in 0.1.0 |

These are the free limits of every registered key; the page's OJP limits are valid from 2023-01-01, its SIRI-SX ones from 2026-06-30. Above them the page offers OJP at CHF 500 a month (2,500 a minute, 1,000,000 a day) and CHF 1,000 a month (5,000 a minute, 2,000,000 a day), and says the limits "can be exceeded, but then costs will be incurred"; the terms of use (section 4) add that a user who exceeds them repeatedly may be put on a paid contract. Neither page says what a refused call returns, so the backend treats a `429`, a `5xx` and a body such as `{"error": "Rate limit exceeded"}` (the platform's GTFS-RT page documents that one) alike: it backs off and keeps the last good state.

The terms of use (no version or date on the page; read 2026-12-18) bear on Jazda in three places:

- **Attribution** (5.1): "The URL opentransportdata.swiss must be cited as the source for raw data". Where Jazda shows it, and in what words, is open for the owner ([`decisions.md`](decisions.md)).
- **Freshness** (5.2): the data "must be updated regularly and at the same frequency as the underlying raw data". The monitor refreshes most often where a change matters (*The refresh interval*), and the data age the watch shows (`fetchedAt`) says how old the data is. Live data changes all the time, so how this clause reads for it is open for the owner with the attribution.
- **The key** (3) "can be withdrawn or blocked", in particular if section 5 is not kept. Nothing in the terms restricts caching, public or commercial use, and they give no guarantee that the data is up to date or correct (7).

### What one monitored trip costs

A trip's monitor (the alarm of the active trip's `Trip` Durable Object, *Storage and persistence*) refreshes it with **one `TripRefineRequest` per refresh, for the whole trip**. It sends back the `Trip` from the earlier answer (the platform's cookbook names the trip id, `TimetabledTime` and `siri:StopPointRef` as the essentials) with no `RefineLegRef`, so that every leg is refined (where the service can refine it, the cookbook adds), with `IncludeSituationsContext` false, as #20's `TripRequest` has it (the schema's default is true): nothing reads situations until the alerts do (#32), and they cost answer size and CPU. It asks for no leg projections or track sections either, which are what make an answer large. The cookbook gives the request for exactly this, "um sich ändernde Ankunfts- und Abfahrtszeiten abzufragen" (to query changing arrival and departure times). It refreshes the trip, it does not plan it again: the answer can say the trip broke (`Cancelled`, `Infeasible`, `NotServicedStop` in the OJP schema; `EstimatedQuay` beside `PlannedQuay` for a platform change), and the monitor checks for that on every refresh. Which of these the Swiss service fills on a refine, and whether it sends situations once they are asked for, is to be seen on a live answer (#15's key).

| Per trip | Calls |
|:--|--:|
| Planning: the `TripRequest` of the search, a re-plan now and then | 1 to 3 OJP |
| Monitoring: one `TripRefineRequest` a refresh, from 60 minutes before the first departure to the last arrival | about 42 OJP for a direct ride of 30 minutes (below) |
| Formation, per train and day, shared (*The caching rule*) | 2 to 4, on the formation key |
| Situations: none asked for in 0.1.0; once the alerts read them (#32), the `PtSituation`s that come in the OJP answers | 0 extra |

### The refresh interval

**Adaptive**:

- **5 min** from the trip's activation, but no earlier than 60 minutes before its first departure, to 15 minutes before it. Before that, the trip stands as its search or last refresh left it, with its data age.
- **60 s** in a decision window, where a change makes the user act: the 10 minutes before the first departure; from 10 minutes before the arrival at a transfer to the departure from it; the 10 minutes before the alighting. Also, from 15 minutes before the first departure to the arrival, while the last refresh shows a delay of 2 minutes or more at the trip's next departure, transfer or alighting, until one shows less. And at any time while the trip is monitored, after a refresh that shows a change an alert would act on (a cancellation, a stop no longer served, an infeasible trip, a platform change) until the next refresh confirms or clears it, so that the confirmation by two fetches an alert waits for (#32) comes a minute later at most.
- **120 s** at every other time from 15 minutes before the first departure to the last arrival; **none** after it.

The windows start at 10 minutes and may grow to 15 once live trips show what they miss. A direct ride of 30 minutes costs about 42 calls: 9 at 5 min in the 45 minutes up to 15 minutes before its departure, then 10 in the window before its departure, 10 in the one before its alighting, and about 13 at 120 s for the 25 minutes between and before. Windows grown to 15 minutes would add about 5. A transfer with a wait of `w` minutes adds about 5 + `w` calls to the same riding time: the 10 minutes before its arrival at 60 s instead of 120 s, and the wait itself at 60 s; about 15 for a 10-minute wait.

**How many users each interval fits**, with two direct rides a day of 30 minutes each, refreshed every 5 minutes from 60 to 15 minutes before departure (9 calls) and at the interval shown for the 45 minutes from there to arrival, and the budget at 90 % of the key, the share of urgent refreshes (in a decision window, under a delay of 2 minutes or more, or confirming a change) (below: 45 a minute, 18,000 a day; routine refreshes stop at 80 %), the rest kept for planning and retries:

| Refresh | Calls a user a day | Users within the day's limit | Users within the minute's limit* |
|:--|--:|--:|--:|
| 60 s | 108 | about 165 | about 100 |
| 120 s | 63 | about 285 | about 170 |
| Adaptive, about 42 a trip | 83 | about 215 | about 130 |

\* If a quarter of a day's trips start in its busiest hour, about 0.375 × N trips are in their last 45 minutes at once, each making one call an interval, and as many again in the 45 minutes before, at one call in 5 minutes. The adaptive figure takes the average rate of those last 45 minutes without delays, about 0.72 calls a minute. Trips that crowd into their windows together raise it, and so do delays, which come at rush hour too: with delays everywhere, the adaptive interval costs what 60 s does, about 100 users. **The per-minute limit binds first, at rush hour.**

For 0.1.0, one user's two trips a day cost about 83 calls for refreshes and a few for planning, 0.4 % of the day's limit, and refreshes never come more than one a minute. **Past about 130 users** at the adaptive cadence (100 at 60 s, 170 at 120 s, from the per-minute figures) the free key no longer carries a monitor per trip. The budget can stretch refreshes further, trading away the freshness the watch shows; how far that is acceptable is the owner's call with the rest. At 60 s, 1,000 users would be about 108,000 calls a day, over 5 times the limit. Whether a public version goes there, and how, is open for the owner ([`decisions.md`](decisions.md)). The ways out: share refreshes by vehicle journey (`TripInfoRequest` per `JourneyRef` and `OperatingDayRef`, one call for every user on the same train), the CHF 500 tier, or GTFS-RT (one feed for the whole country, but large, and its trip ids must be matched to OJP's).

### The caching rule

1. **Only the trip monitor's alarm calls OJP to refresh.** A read by the watch app, the face or a companion returns what the monitor stored last, and never causes a fetch, so reads cost no OJP calls however often they come. A companion's "refresh now" is not built in 0.1.0 (#75 left it out); when it is, it brings the monitor's alarm forward, as the budget allows, but never to sooner than 60 s after the last refresh, and before 15 minutes ahead of the first departure at most once a trip, only once the 5-minute phase has begun. So a trip is never refreshed more than once a minute, and would cost at most one call more than the 60 s row (above) counts.
2. **What has no user in it is fetched once and shared.** Formation per `evu`, `trainNumber` and `operationDate`, in KV (*Storage and persistence*), fetched at activation and about 10 minutes before boarding; situations, when SIRI-SX comes (below); later, refreshes per vehicle journey.
3. **One budget for the whole backend.** A single Durable Object counts the calls made with each key, and every caller asks it before calling. Urgent refreshes (in a decision window, under a delay of 2 minutes or more, or confirming a change) may use 90 % of the OJP key's limits (45 a minute and 18,000 a day), routine refreshes 80 % (40 a minute and 16,000 a day; `OJP_BUDGET` in `backend/src/config.ts`), and formation fetches, when they come, 90 % of the formation key's; planning (a trip search, a stop search, a trip stored, a re-plan) comes first and may use all of the OJP key's limits. The counts are over a rolling minute and a rolling 24 hours, never laxer than the platform's day, which its pages do not define. When the budget runs short, routine refreshes are stretched first, then those within a decision window; planning is never stretched or queued behind refreshes. Only when the key's own limit is reached does planning wait: a user's search is refused with `503` and `retry-after`, as #20 answers OJP's own `429` (the service is short, not the user over a limit, which is `429`), and an automatic re-plan moves to the monitor's next alarm, the trip shown with its data age meanwhile. On a `429` or `5xx` from the platform: exponential backoff, the last good timeline kept, and the data age left to grow. The budget costs the backend too: a Durable Object request and a row written for each call it counts, so 18,000 refreshes a day would take 18 % of the Workers Free plan's 100,000 of each, besides each monitor's own alarm and writes. At one user's under 90 a day (83 refreshes and a little planning) it is nothing; past that, the plan is *Running on Cloudflare*'s, and the counts can be kept in memory and written in batches.
4. **Station search is not an OJP call per keystroke.** The companion asks for stops when a name has been entered, not on each character typed, and each user's searches have limits of their own (#20, which adds the search endpoints to [`api.md`](api.md)). A station list in KV can take stop search off OJP altogether later.
5. **Situations.** For 0.1.0, none are read: the requests ask for none (`IncludeSituationsContext` false), and no SIRI-SX poller is built. When the alerts read them (#32), the `PtSituation`s in the OJP answers come first. When a poller is built (alerts on disruptions not tied to a refresh), it is one poller for the whole backend, matching each situation to the active trips' stops and lines: the unplanned feed at most once a minute (1,440 of its 3,000 a day), the planned one twice a day. Its feed is one XML of every situation in Switzerland, of a size not documented, so it is measured against the Worker's CPU limit first (*Running on Cloudflare*, *CPU against the OJP answers*).

Who builds it: the monitor, with this interval and the budget, and serving reads from what the monitor stored, are #22's (built in #75); the alerts that act on what the monitor sees are #32's. #20's searches are callers of the budget too.

A token's reads cost no OJP calls once rule 1 holds; what does (a search, a re-plan, a refresh brought forward) has the budget, and searches have per-user limits (#20). So the per-token limit (`TOKEN_LIMIT`, [`api.md`](api.md), *Rate limits*) mostly caps what a leaked or runaway token's accepted requests cost the backend: the rows they write, of the Workers Free plan's 100,000 a day, and the work behind them (*Running on Cloudflare*). It does not cap the requests themselves: one refused with `429` still costs a Worker request and a Durable Object request, and request volume is sized in *Running on Cloudflare*, *What it costs a month*. Each accepted request writes its token's counter row, and a device's `lastSeenAt` once a minute, so at 30 a minute a token's accepted requests come to 43,200 (43 % of the 100,000 requests a day) and write 44,640 rows (45 %). 12 a minute is proposed: 17,280 requests (17 %) and 18,720 rows (19 %), still 6 times the watch app's fastest fetch, one every 30 s (*The watch's fetches and the data's age*). It is open for the owner, and the constant stays until then.

## The watch's fetches and the data's age

The watch app and the face each fetch the active trip for themselves (*Communication paths*), and nothing they read changes faster than the trip monitor refreshes it (*The refresh interval*): a read between two refreshes returns the same `rev` and `fetchedAt`, so a fetch timed faster than the refreshes is a request for nothing. So the backend sets the watch's pace: every answer to the watch's read says when to fetch next, `refreshAt`, which in the monitored span is the monitor's next refresh and outside it an idle interval the backend chooses. Each tier times its fetches by it, within bounds of its own, and judges the data age (the clock less `fetchedAt`, [`trip-timeline.md`](trip-timeline.md)) against what its own cadence allows.

**The monitored span** is when the monitor refreshes a trip: from its activation, but no earlier than 60 minutes before the first departure, to the last arrival (*The refresh interval*). The watch does not know when a trip was activated, so where it needs the span it takes it from the stored trip's expected times: from 60 minutes before the first departure to the last arrival.

A fetch is a request the Garmin Connect app carries for the watch, over Bluetooth to the phone and on from there; `makeWebRequest` also works over Wi-Fi on a watch that has it (SDK 9.3.1, `Toybox.Communications`), which is not relied on. What a fetch costs the watch's battery, and the phone's, is not measured: the only battery figure for a device app is a game at a 50 ms timer, about 6 % an hour on the epix Pro (Gen 2) (garmin-playbook, `reference/performance.md`, *A device app's memory and battery on the watch*). #36 measures the cadence set here.

### What the watch reads

The watch's read of the active trip is #22's ([`api.md`](api.md)). Beside the timeline, the watch expects from it:

- **`refreshAt`**, in every answer: when to fetch next, in Unix seconds like the timeline's times: an exception to [`api.md`](api.md)'s ISO 8601, as the timeline's times are, since the watch reads it as a 32-bit `Number`.
  - In the monitored span, the monitor's next refresh: the time its alarm is set for, as the budget or a backoff may have stretched it (*The caching rule*, 3).
  - Before the span, the earlier of the span's start and now plus the **idle interval**, or the monitor's next refresh if it comes sooner: a refresh in the span may delay the trip so that its span starts later again, with a change awaiting the next refresh's confirmation.
  - After the last arrival (or when the monitor's next try falls at or past it, so that none will run), and with no active trip, now plus the idle interval.

  The idle interval is 5 minutes (`IDLE_INTERVAL_MS` in `backend/src/config.ts`). It lives in the backend so that it can be lengthened later, at night or if #36 finds a battery cost, without a watch release.
- **No active trip as an answer**, a `200` with no trip and a `refreshAt`, not an error status: the watch may not be handed an error's body ([`api.md`](api.md), *Conventions*), and it must tell "no trip" from a failure.

`makeWebRequest` hands its callback the status code and the body, never the headers (SDK 9.3.1, `Toybox.Communications`), so `refreshAt` must be in the body; for the same reason the watch never sees a `429`'s `retry-after`. It stays out of the timeline: it changes with every refresh and says nothing about the trip, so the contract and the trip the watch stores are unchanged.

### The watch app

The app fetches only while it is open (in 0.1.0 it has no background service; a watch-side risk check in one, *Communication paths*, is later work), one request at a time, each timed from the answer to the one before:

| After | The next fetch |
|:--|:--|
| The launch | At once |
| An answer, with or without a trip | At `refreshAt` plus 15 s, the time a refresh takes to land (an OJP call gives up after 10 s, *Durable Objects*), but no sooner than 30 s and no later than 5 minutes after the answer |
| An answer without a usable `refreshAt` (missing, not a number, or outside the timeline's times, before 2020) | 5 minutes after it |
| A failure: a negative code, a `5xx`, a `429` | 30 s after it, then 60 s, 120 s and 240 s after each further failure in a row, then every 5 minutes until an answer comes. A `429` starts at 60 s |
| A `401` | None: the token is no longer valid, and the app pairs again ([`api.md`](api.md), *Pairing*) |
| Any other status (`400`, `403`, `404`, `413`, ...) | As a failure, above |

**No connection, no request.** While open, the app reads `System.getDeviceSettings().connectionAvailable` (API level 3.0.0) every 30 s and before each fetch: it says whether any communication channel is up, Bluetooth to the phone or Wi-Fi, and reading it costs no request. While it is false the app sends nothing, and it sends the fetch that is due at the first reading that is true, within 30 s of the connection's return.

A fetch that comes before the refresh has landed gets the same `fetchedAt` and a `refreshAt` already past, so the 30 s floor times the next one. With the app open from 15 minutes before a direct ride of 30 minutes to its arrival, it fetches about once a refresh, about 33 times (*The refresh interval*) and a few more where it came too early, against 90 at a fixed 30 s. It never fetches more than twice a minute. Once the trip has arrived the monitor stops, and `refreshAt` is the idle interval from the read, so the app fetches every 5 minutes for as long as it stays open (the 5-minute bound holds if the backend lengthens the idle interval), which shows the next trip once one is made active. With no active trip it does the same. Closing the app stops its fetches.

### The watch face

The face fetches only from its background service, woken by a temporal event: one registered at a time, a `Moment` (once) or a `Duration` (repeated), never sooner than 5 minutes after the last one, and a `Moment` earlier than that throws `InvalidBackgroundTimeException` (SDK 9.3.1, `Toybox.Background`). A 2-hour event ran on the dot all night on an epix Pro (Gen 2) (garmin-playbook, `reference/storage.md`, *The background service*). A run makes one request and exits: two in one run lowered how large an answer the service could take (#11).

**Every 5 minutes, all day, at the backend's pace** (the owner's decision, [`decisions.md`](decisions.md), 2026-12-18). Each run registers the next as a `Moment`. `L` below is `Background.getLastTemporalEventTime()`, the time the current run was triggered:

| After | The next run |
|:--|:--|
| An answer, with or without a trip | At `refreshAt`, but no sooner than `L` plus 5 minutes and no later than `L` plus 30 |
| An answer without a usable `refreshAt`, a failure, or no answer | `L` plus 5 minutes |

So, as the backend sets `refreshAt` today:

- **In the monitored span** `refreshAt` is the monitor's next refresh, 1 to 5 minutes away, so the face runs every 5 minutes, just after a refresh where the runs fall that way. Where they do not, they need not catch up: at the span's start `refreshAt` is the monitor's first refresh, so the face's run comes as it starts and gets the data before it, and while the monitor refreshes every 5 minutes (until 15 minutes before the first departure) the face's runs, 5 minutes apart, can keep coming just before each refresh lands, so its data is up to 5 minutes older than it need be, within the amber thresholds (*When the data counts as old*). Once the monitor refreshes every 1 or 2 minutes, each run gets data at most that old. A refresh the backend stretches past `L` plus 5 (a backoff, the budget) delays the face to it, up to `L` plus 30.
- **Outside it** (no active trip, a trip whose span has not begun, a trip arrived) `refreshAt` is the idle interval, 5 minutes from the read, so the face runs about every 5 minutes (a few seconds more, since it counts from the read, not from `L`); before the span, no later than its start, as far as the 5-minute floor allows.
- **About 288 fetches a day.** A trip made active at short notice, or changed outside its span, reaches the face within 5 minutes, its leave-in countdown with it; after a gap in the connection the face catches up within 5 minutes, since a failure is followed by a run 5 minutes later.
- **The backend can slow it down** without a watch release, by lengthening the idle interval (at night, or if #36 finds a battery cost); the face's 30-minute bound keeps a slowed or a wrong `refreshAt` from stopping it for long.

Why every 5 minutes rather than only around trips (about 120 fetches a day, and every 15 minutes between trips): the cost difference is negligible (*What it costs a month*: about $10 against $7.50 a month for 1,000 users on Workers Paid); a trip made active at short notice reaches the face within 5 minutes instead of up to 15; and the face catches up within 5 minutes after a gap. The face does not learn the user's habits (fetching faster around the times the user usually travels): that would mean keeping past departure times.

**Who registers.** A one-off `Moment` that is never followed by another stops the face's fetches for good, so every path leaves one registered:

- **The service, first thing in each run**, registers the run that follows a failure, `L` plus 5 minutes, before it makes its request. A run the system ends mid-request (a service may be ended at any time, and after 30 s; SDK 9.3.1, *Background Services*), or a request that never answers, still leaves a next run. Once the answer comes, the service registers the time computed from `refreshAt` in its place, and then calls `Background.exit()`.
- **The face, in its foreground only** (`getInitialView()` and `onExitSleep()`, not `AppBase.onStart()`, which runs in the service's process too), checks `Background.getTemporalEventRegisteredTime()`, a call that makes no request. When none is registered or a registered `Moment` has passed (a new install, a lost registration, a run ended before its first statement), it registers a run: at once, or at `L` plus 5 minutes if that is later. A wrist raise repairs a broken chain, not only a restart.
- **Whether a background service may call `registerForTemporalEvent`** the SDK's API pages do not say. Its *Background Services* page registers one in `AppBase.initialize()`, marked `:background`, which runs in the service's process too: a hint that it may, not a proof. So #31 checks it first, in the simulator and on the watch. If it may not, the face registers one repeating `Duration` of 5 minutes from its foreground instead, once: the same cadence, without the backend's pace, so the idle interval then cannot slow it down.

### When the data counts as old

The data age is always shown (*Reliability and graceful degradation*). It turns amber only in the monitored span, when the trip is expected to be live, and only once the counted age has passed what one missed fetch can leave on that tier and in that phase, so that amber means at least two in a row were missed. One missed is routine (a tunnel, a phone a moment out of range); two are worth a look. Before the span the trip stands as it was planned or last refreshed, and its age is shown plain, never amber.

**The counted age** is the clock less the latest of: `fetchedAt`; the start of the current phase in the table below; `got`, when the watch first stored this trip (*On the watch: small values*); and, in the watch app, its launch. The age shown is still the clock less `fetchedAt`; only the colour uses the counted one. So a trip activated within its span, whose first answer may still carry its search's `fetchedAt`, a phase whose shorter threshold the data's age already passes as it begins, or an app opened on an old stored trip, is not amber before the tier has had its chance to fetch.

| Tier and phase | Age in normal use | One fetch missed leaves | Amber past |
|:--|:--|:--|:--|
| Watch app, from 60 to 15 minutes before the first departure: a refresh every 5 minutes, read 15 s after | Up to about 5.5 min | Up to about 10.5 min | 12 min |
| Watch app, from 15 minutes before the first departure to the arrival: a refresh every 60 or 120 s, read 15 s after | Up to about 2.5 min | Up to about 4.5 min | 5 min |
| Watch face, from 60 to 15 minutes before the first departure: a refresh every 5 minutes and a fetch every 5, which need not fall just after it | Up to about 10 min | Up to about 15 min | 16 min |
| Watch face, from 15 minutes before the first departure to the arrival: a fetch every 5 minutes (the backend's next refresh is normally within 2), of data up to 2 minutes old | Up to about 7 min | Up to about 12 min | 13 min |

The face's thresholds are higher than the app's because its runs, 5 minutes apart at the least and not always just after a refresh, set its age more than the backend's interval does; each has a minute in hand over what one miss leaves, for a refresh's landing and the trip through the phone (the app's have 0.5 and 1.5 minutes). The countdowns, times and phase keep running from the stored trip whatever its age: the age says how far to trust them.

**What "offline" shows.**

- **The watch app**: "Offline" beside the data age from the first reading of `connectionAvailable` that is false (within 30 s) until one that is true; the age turns amber by the table.
- **The face**: the same, from its foreground: it reads `connectionAvailable` once a minute, when the minute it draws changes, never on every update, so the mark comes and goes within a minute and costs no storage. What one `getDeviceSettings()` call costs a face's update is not measured; #31 measures it, and reading it less often is the fallback.
- **Any other failure** (the backend down, open data down, a timeout) shows only the age growing, amber in time: the user can do nothing about it but trust the times less.

## Storage and persistence

The backend is the source of truth for trips and profiles; every other copy is a cache stamped with `rev` and `fetchedAt`, so any tier can tell how old its view is. Tickets are the exception: they live only on the phone and the watch.

| Tier | Store | Holds | Lifetime | If lost |
| --- | --- | --- | --- | --- |
| Backend | Durable Object per user (SQLite storage) | Profile, pace, paired devices and their token hashes, push tokens, saved trips | Until its last device is revoked | Re-pair; saved trips gone |
| Backend | One Durable Object for pairing (SQLite storage) | Pairing codes in flight, per-address counters | Minutes: a code's life, then the claim window | Pairings in flight start over |
| Backend | `Trip`, a Durable Object per stored trip (SQLite storage); its alarm is the monitor while the trip is active | Timeline, the OJP `Trip` that a refresh sends back, the monitor's state (its last try, failures in a row, a change awaiting confirmation) | An hour after its last arrival, the later of the planned and the expected one, and 24 hours after the planned one at most, then deleted | Monitoring stops; watch keeps its cache |
| Backend | `Budget`, one Durable Object for the open data budget (SQLite storage) | The calls made with each key over the last minute and 24 hours | Rolling: older counts are dropped | Counting starts over; the platform's own limits still hold |
| Backend | KV | Station names and coordinates, formation cache | Refreshed at each timetable change | Rebuilt from open data |
| Companion | Local database, encrypted | Saved and recurring trips, ticket QR payloads, settings | Until the user deletes them | Restore trips from the backend; tickets re-imported |
| Watch app | `Application.Storage`, in small values (below) | Active trip (the next one too, later), pairing token and device id (a pairing code and its claim secret while pairing), ticket QR payloads | Trip: until an hour after its last expected arrival ([`watch-app.md`](watch-app.md), *Keeping the trip*); ticket: until its validity ends | Re-fetch on next launch |
| Watch face | Its own `Application.Storage` (not shared with the app), in small values (below) | Active trip timeline only | Until arrival | Re-fetch on next background run |
| Watch app | `Properties` (editable in Garmin Connect) | Simple settings: units, alert style, default trip | Persistent | Defaults |

The watch never stores location history. GPS fixes are used for progress and the leave-in countdown, and discarded.

### On the watch: small values

`Application.Storage` does not take a large value safely. On an epix Pro (Gen 2) 47 mm with Connect IQ 6.0.4, one `Storage.setValue()` of a 5,000-byte value ended the app with an Out Of Memory error, which no `catch` stops, with about 26 KB free; a 372-byte value was fine. The documented limit of 32 KB a value is not the one that bites. A call costs about 18 ms a `setValue` and 14 ms a `getValue`, whatever the size, so reads and writes are budgeted by count. (Measured with Heartrate Time, [#15 there](https://github.com/wkusnierczyk/garmin-heartrate-time/issues/15); recorded in the owner's garmin-playbook, `reference/storage.md`.)

So every value the watch stores is a few hundred bytes at most, free memory is checked before every write, and a trip switches from one revision to the next whole. The watch app's trip and ticket keys (the pairing, #24, adds a few short values besides: `token`, `device`, and while pairing `pairCode`, `pairSecret` and `pairAt` (when the code came), each string at most 128 characters; [`watch-app.md`](watch-app.md), *Pairing*); the face's own store (#31) has the same trip keys, and `tripRepair`. In 0.1.0 the watch stores only the active trip; a next trip, when the app keeps one, has the same scheme under its own index, `next`.

| Key | Value | Size |
|:--|:--|:--|
| `trip` | The index: `v`, `tripId`, `rev` and `fetchedAt` from the timeline; `got`, when this store first held this `tripId`, and `spanFrom` and `spanTo`, the monitored span as the watch takes it (60 minutes before the first expected departure; the last expected arrival), for *The watch's fetches and the data's age*; `g`, the generation, raised by one at each switch to new legs and never reset while the app is installed; `n`, how many values generation `g` has (0: no trip, and the header is the ended trip's, below); `m`, how many the other set may still hold | about 130 bytes |
| `trip.<s>.<i>` | Value `i` (from 0) of set `s`, where the set in use is `g` mod 2: one leg as the contract has it, plus `g` and `leg` (its index in `legs`). A ride's stops are split into runs, one value each, every run repeating the ride's own fields | 55 to 280 bytes for the [fixtures](../contract/fixtures/); about 510 at the most (below) |
| `tripWrite` | Why a write did not complete: `code`, `g` (the generation it was writing), `rev`, `at`, `free`. Absent after a write that did | under 80 bytes |
| `tripRepair` | The face's store only (#31): its request to write the trip whole, the `g` of an index it found torn (*Reading*) | a number |
| `tickets` | The tickets: `[slot, until, label]` each, at most four, a `label` of at most 32 characters (the Android app shortens it) | under 350 bytes |
| `ticket.<k>` | The QR payload in ticket slot `k` (0 to 3), a `ByteArray` of at most 360 bytes; an SBB ticket's is about 330 ([`ticket-qr.md`](ticket-qr.md)) | up to 360 bytes |

A stored leg is a `Dictionary` with the contract's field names, so the code that parses a fetched timeline reads a stored one too. **A run** takes stops while the value's estimate stays within 400 bytes, and at least one: the estimate is 100 bytes for the ride's own fields and 110 a stop, for the numbers, names and punctuation, plus the UTF-8 bytes of `line`, `dir` and each stop's `n` and `pl` (`String.toUtf8Array()`). That is two stops of the fixtures (about 280 bytes as JSON; three would be about 360, at the edge of the 372 proven), and one stop when names are long. The contract limits names by characters, not bytes: Swiss names are Latin letters, at most two bytes each in UTF-8, so a single stop with every string at its longest is about 510 bytes, rare, a third over what was proven, a tenth of what crashed. A value estimated over 600 bytes, which only longer characters can make, is not stored: the trip is `tooLarge`. **These thresholds are not settled**: the 372 bytes proven were a `ByteArray`, while a stored leg is a `Dictionary` with string keys, arrays and floats, sized here as JSON. How large it is serialised, and how much memory `setValue` needs at its peak to serialise it, are not measured. #26 writes the fixtures' two-stop value and the worst single stop as dictionaries on the watch, near the margin, and the 400 and 600 follow. A trip has at most 32 values, a constant that #11's size budget may change; a timeline that needs more is not stored.

**Free memory.** Before every `setValue`, `System.getSystemStats().freeMemory` must be at least 8,192 bytes, or the write is skipped. It is Heartrate Time's margin, which has held on the watch for 372-byte values: over 13 times the largest value stored here (600 bytes), where the crash showed that a write can need more than five times its value's size (5,000 bytes did not fit in 26 KB), and still within reach of the face's background service, which had 38 KB of its 64 KB free after a JSON response of a few KB. `tripWrite` and `tripRepair` have a margin of their own, 4,096 bytes: `tripWrite` is written when a value could not be, so under the same margin it would never be written. #26 logs the free memory at each write on the watch, and the margins follow what it finds.

**Writing a timeline.** `I` is the stored index, held in memory. With none stored, `I` is `g` 0, `n` 0, `m` 0: that happens only on a new install, whose store is empty, since the index is never deleted. Every write below is checked: one that is skipped for memory, or throws (`StorageFullException`), stops the sequence there, is recorded in `tripWrite` (`lowMemory`, `full`), and leaves `trip` and `I` as they were, but for a bound raised in step 4. The next fetch writes again.

1. A timeline whose `tripId` `I` marks `ended`: write nothing, and stop. The same `tripId`, `rev` and `v` as `I`, with values stored (`n` above 0), and no repair asked for: write `trip` with the new `fetchedAt`, then delete any `tripWrite`, since the store now holds the latest revision, and stop. One value, the usual case.
2. Split the timeline into its values, `n'` of them. More than 32, or a value estimated over 600 bytes: write none of it. If its `tripId` is not `I`'s, first end the stored trip (below), so that the watch shows no trip rather than another one. Then record `tooLarge`.
3. Record `writing` in `tripWrite`, with `g'` = `I.g` + 1. A write that never ends (the uncatchable Out Of Memory, or the app ended) leaves it behind, and the next start shows it.
4. `s'` is the set of `g'`, the one not in use. If `n'` is more than `I.m`, write `trip` as it is but with `m` = `n'`, and `I.m` with it, before any value: the bound must cover whatever a failed write leaves.
5. Write each value to `trip.<s'>.<i>`, tagged `g'`. `trip` is untouched, so readers keep the old revision whole.
6. Delete `trip.<s'>.<i>` for `i` from `n'` to `I.m` − 1, the tail of an older or a failed write.
7. Switch: write `trip` with the new header, `g'`, `n'` and `m` = `I.n`, and make it `I`. The header's `got` is `I.got` when the `tripId` is `I`'s, else the clock; `spanFrom` and `spanTo` come from the new timeline (step 1 keeps all three). It is one value, so a reader sees the old trip or the new one, never a mix.
8. Delete `tripWrite`, and a `tripRepair`.

The old set stays as it is: the next revision overwrites it and step 6 trims it, so deleting it at once would cost a call a value for nothing. **When the trip ends** (arrival plus the grace period, by the watch's clock) or the backend has none, the same sequence runs from step 3 with no values: `n'` 0, a new generation, the tail of its set trimmed, and `trip` switched to `n` 0 with `m` = `I.n`, so the old trip's values stay within the bound until the next write trims them. The index is never deleted, so a generation is never switched to twice; a write retried after a failure writes `I.g` + 1 again, and never goes beyond it, since `I.g` + 2 is the set in use. The header of an `n` 0 index is the ended trip's (`tripId`, `rev`, `fetchedAt`). When the trip ended by the watch's clock, it has `ended` set: step 1 then refreshes nothing, and a timeline with that `tripId` is not written again, so a later `rev` of a trip past its arrival cannot bring it back. When the backend has none, a trip too large replaced it (step 2), or the watch app's token is refused (`401`), `ended` is not set, since a companion may make the same trip active again ([`api.md`](api.md), `PUT /api/trips/active`): step 1 needs a stored trip (`n` above 0), so that trip is then written whole. A new revision of the transfer fixture (six values) costs about 150 ms of writes; what a `deleteValue` costs is not measured yet (#26).

**Who writes.** One writer for the trip keys of each store. In 0.1.0 the watch app, in its fetch's callback, from the timeline it has just parsed and keeps in memory. From #31, the face's background service writes the face's store, and the face itself writes only its `tripRepair`. The scheme fits the service's 64 KB: it builds one value at a time from the parsed timeline, without a second copy of the trip, checks the margin before each, and a skipped write is retried by the next run, 5 minutes later (up to 30 if the backend sets a slower pace), while the face shows the previous revision whole with its data age growing.

**Reading.**

- Storage is read at start and, in the face (#31), in `onStorageChanged()`; never in `onUpdate()` or when a page is drawn. The trip is held in memory, and the app does not read back its own writes.
- At start: `trip` and `tripWrite`, then the `n` values, each of which must carry the index's `g`; values with the same `leg` join their stops. 14 ms a value: the transfer fixture's eight reads about 112 ms, the most a trip can need (34) about 476 ms, once. A `v` the app does not know shows no trip and says the app needs updating.
- A value missing, or tagged with another `g`, means the writer moved on during the read: the face's service runs beside the face, and `onStorageChanged()` comes as the values are written. Read `trip` again and start over, once. If that fails too, the store is torn: keep the trip already in memory, if any, with its data age (with none, show no trip), and ask for a repair. The app forgets `I`'s `tripId` and `rev`, so that its next fetch skips step 1; the face writes `tripRepair` with the torn index's `g`, and the service skips step 1 while `tripRepair` names the index's `g` (an older one it deletes). The reader never deletes the index: a revision written meanwhile stays usable.
- The face gets `onStorageChanged()` after the service writes, perhaps once a value: the playbook counted 16 calls for 16 runs, which does not tell the two apart, and #31 checks. Each call reads `trip` and `tripWrite` (28 ms), and the values only when `g` differs from the one in memory (`n` 0: the trip has ended); a run that only refreshes `fetchedAt` costs one call.
- `tripWrite` is shown, beside the data age, until a write completes: what failed and when. A `writing` whose `g` is the index's is stale (the switch happened, step 8 did not) and is ignored; a `writing` is shown only when found at start, since in `onStorageChanged()` it is a write under way.

**Tickets** use four slots, so that whatever an interrupted write leaves is bounded and reused. A new ticket goes into a slot no entry of `tickets` names: its payload first, the list last. An expired ticket leaves the list first, then its payload is deleted. A payload an interruption leaves sits in a free slot, and the next ticket there overwrites it. A fifth ticket, with all four slots taken, is refused, and the Android app says so.

## Compute placement

Heavy and network-bound work runs in the backend; anything that must change every second or survive a tunnel runs on the watch, from the cached timeline.

| Computation | Runs on | Why there |
| --- | --- | --- |
| Trip search and re-planning | Backend (OJP) | Needs the network and the API key |
| XML to compact JSON ([`trip-timeline.md`](trip-timeline.md); deltas by `rev`: #37) | Backend | Keeps watch payloads small enough for its memory |
| Transfer margin with personal pace (`marginMin`) | Backend | Backend alerts on it and sends it in the timeline; the watch reads it, since new expected times only come from the backend, with a new margin |
| Transfer reliability (`heldPct`) | Backend, nightly batch | Needs historical arrival data |
| Phase, next stop, ETA, countdowns | Watch, every minute or second | Must work offline and cost no network |
| Position along the line | Watch app (GPS) | Snap the fix to the leg's stop sequence; fall back to time interpolation in tunnels |
| Wrong-train detection | Watch app | GPS moving away from the planned line for several fixes in a row |
| Leave-in countdown from the planned walk | Watch face and watch app | The first ride's expected departure less the walk's planned minutes: the timeline and the clock only, no position (*The leave-in countdown*, below) |
| Leave-in countdown from where the user is | Watch app, from its own GPS fix | Only an app can start the GPS; a face reads a last known fix of unknown age (below) |
| Map, route preview, deep links to maps apps | Companions | Screen size and phone APIs |

The watch face does no GPS and no network work in its foreground; its `onUpdate` only reads the timeline held in memory and the clock, never storage (*On the watch: small values*, above).

### The leave-in countdown

"Leave in 8 min" answers the Before moment ([`vision.md`](vision.md)): when to set off for the first departure. A countdown from where the user is needs a fresh position, and a watch face cannot get one:

- **A face reads the last known fix, and cannot ask for one.** `Position.getInfo()` is open to a face with the `Positioning` permission; `Position.enableLocationEvents()`, which starts the GPS, is for device apps and widgets only, and `Toybox.Sensor` is closed to faces (SDK 9.3.1: *Manifest and Permissions*, the permissions table and its footnotes; `Toybox.Position`). The last known fix is whatever the GPS last produced, in an activity or in the watch app, perhaps hours ago: `info.when` is its time, and "no position" can read as null, or as 180, 180 or 0, 0 (garmin-playbook, `reference/storage.md`, *Where the watch is*).
- **The face's background service does no better.** It belongs to the face, so it cannot call `enableLocationEvents()` either. Whether it may call `Position.getInfo()` is not documented, and it would read the same last known fix.
- **The watch app cannot hand the face a fix or a countdown through storage.** Each app's `Application.Storage` is its own (*Storage and persistence*, above). The one path between them is a complication, which nothing relies on (*Communication paths*, above). The app's own GPS probably refreshes the last known fix the face reads, but that is not measured, and it ages from the moment the app closes.
- **`Position.Info.accuracy` is a class, not a distance**: `QUALITY_NOT_AVAILABLE`, `QUALITY_LAST_KNOWN` ("based on the last known GPS fix", whatever its age), `QUALITY_POOR` (a 2-D fix), `QUALITY_USABLE` (3-D, marginal HDOP), `QUALITY_GOOD`. No threshold in metres can be set on it, on a face or in the app.

So the countdown is computed in two ways, and the face uses only the first.

**From the planned walk: the face, and the app when it has no fresh fix.** The timeline already carries what it needs: a trip that starts with a walk has its `min`, the walk's length at the user's pace ([`trip-timeline.md`](trip-timeline.md)), and the first ride's boarding stop has its expected departure, the second time of `dep`.

- Leave at = that departure less `min` minutes, rounded down to a whole minute. It changes only with a new revision of the trip, so it is computed when one is read and kept in memory.
- Leave in = leave at less the clock, in whole minutes rounded down, recomputed on every `onUpdate`. A face's per-update work counts about 17 times in always-on on the epix Pro (Gen 2), which updates a face about 1,000 times an hour (garmin-playbook, `reference/performance.md`, *Every face: measured and published*); one subtraction is negligible even so, and the number is never older than one update.
- Every rounding errs towards leaving early, the safe error. That needs the backend to round a walk's `min` up, which the contract does not say yet; #20, which writes it, settles it.

What the face shows:

- **A leave-in of 1 to 60 minutes**: "Leave in 8 min". The face's countdown is always this one, so it carries no "planned" marker, and it shows no position and no fix age: it is true from where the trip was planned.
- **A leave-in over 60 minutes** (rounded down), such as a trip saved in the morning for the evening: the time to leave ("Leave 18:05"), not a count of minutes; with the day when it is not today. The layout is #31's.
- **A leave-in of 0 or less** (so never "Leave in 0 min"), **or no walk first** (or a `min` of 0): the departure itself (platform, time, delay, minutes to it).
- **A Disrupted trip** ([`trip-timeline.md`](trip-timeline.md), *Phase*): no leave-in at all, whatever disrupts it, a later transfer predicted missed included. The trip as planned no longer holds, and the Disrupted state says what now ([`vision.md`](vision.md)).

The countdown is only as fresh as the timeline: the face's data age, with its amber thresholds (*When the data counts as old*), applies to it as to every time it shows.

Why only the planned walk on the face: a countdown that jumps between two methods, as some other app's GPS happens to have run or not, would be harder to read than one that is always the planned walk. The backend could send the leave time instead, but the face derives it from two fields it already has, and a countdown from where the user is would need the watch's position sent to the backend, against the data minimisation of *Security and privacy*.

**From where the user is: the watch app, while it is open.** The app starts the GPS itself (`enableLocationEvents`, continuous, as for ride progress) and takes a fix only when it is fresh and three-dimensional. It does so whether or not the trip starts with a walk:

| Rule | Threshold | Why |
|:--|:--|:--|
| Accuracy | `QUALITY_USABLE` or `QUALITY_GOOD` | A 2-D fix (`QUALITY_POOR`) and a stored one (`QUALITY_LAST_KNOWN`) are not a position now |
| Age | `info.when` at most 60 s before the clock; a fix with no `when` or no `position` does not qualify | A walker covers about 80 m a minute, about a minute of the countdown, its own unit: an older fix errs by more than the countdown can show. In a station hall or underground the events stop or degrade, and the age rule catches it |
| Coordinates | The boarding stop has `lat` and `lon` | They are optional in the contract; without them there is nothing to measure to |
| At the stop | Within 100 m of the boarding stop, once: it latches, until a new revision changes the boarding stop | The leave-in has ended: the app shows the departure. Latched, so that jitter at the edge, or a station larger than its one coordinate, does not switch it back |

With such a fix:

- The walk = the great-circle distance from the fix to the boarding stop, times a detour factor of 1.3 for streets that do not run straight, divided by the user's pace. The slack = the expected departure less the walk less the clock; the leave-in is the slack in whole minutes, rounded down, labelled as from here.
- 1.3 and 100 m are starting values, not measured. #41 checks them: the walk computed at the trip's origin should match the walk's `min`, which checks 1.3 and the pace; the 100 m radius is checked at stations of different sizes.
- Without such a fix, or when the fix stops qualifying, the app shows the planned countdown, as the face does, labelled as planned, and switches back when a fix qualifies. How long a value from here is held across a short gap, so that fixes dropping in and out under a station roof do not flip the label, is #41's to calibrate with the thresholds.
- Both countdowns follow the face's display rules above: over 60 minutes the time to leave, at 0 or less the departure, nothing when Disrupted. One addition from here: a slack below 0 (unrounded), with the user not yet at the stop, means the user is late, and the app shows the departure with how late the user will be at this pace, in whole minutes rounded up ("2 min late at your pace"). The wording is #41's.
- The fix is used and discarded, like every other (*Storage and persistence*).

The position-based countdown needs the user's pace in metres a minute, which the timeline does not carry: a walk has only its minutes. The pace cannot be recovered from a walk's length either, since `min` is rounded to whole minutes, may be 0, and a trip that starts with a ride has no walk. So #41 adds an explicit, positive pace, from the personal pace of #40, and decides where it lives. In the timeline's header it would join the four fields every leg shares and the stored index `trip` holds (*On the watch: small values*), a profile edit would raise every active trip's `rev` and rewrite both stores whole, and the face's store would carry a value only the app uses; a pace sent to the app alone (its settings, or a profile answer from the backend) has none of that. Without a pace the app shows only the planned countdown. Nothing else is missing: the planned countdown uses only fields the contract has, and the face needs no coordinates for it, so its fetch may leave them out (#11).

## Reliability and graceful degradation

The rule: the watch always shows something true, and says how fresh it is. Stale data shown as live is worse than no data, because it causes a missed train.

| Failure | What the user sees | Design response |
| --- | --- | --- |
| Tunnel, no signal, phone in flight mode | Times keep counting; a data-age marker ("live 4 min ago"), amber once two fetches in a row are missed (*When the data counts as old*) | Timeline cached on the watch; progress by time interpolation |
| Phone disconnected from the watch, and no Wi-Fi | Same as above, with "Offline" beside the marker; amber past 5 min in the watch app near and on the ride, past 13 or 16 min on the face (*When the data counts as old*) | No dependency on the companion during the ride; the app sends nothing while no connection is up |
| Operator publishes no real-time for a leg | "Timetable only" on that leg | `realtime: false` per leg |
| Open data API down or rate-limited | Last known state, data age grows | Backend serves the last good timeline; backs off and retries |
| Backend down | Watch keeps the cached trip; no alerts | The watch-side risk check is the fallback |
| Connection breaks | Haptic alert, Disrupted state, next viable connection | Backend re-plans from the current position in the trip |
| Wrong train boarded | "Not on IC 8?" prompt in the watch app | GPS divergence check; offer to re-plan |
| Timetable change (mid-December each year) | Nothing, if handled | Saved recurring trips re-resolved after the change |

Alerts follow the same rule in reverse: an alert fires only on a confirmed change between two fetches, never on a single noisy value.

## Running on Cloudflare

The backend is one Worker with Durable Objects (*Storage and persistence*). This section sets what Cloudflare's limits and prices mean for it, on the Workers Free plan and on Workers Paid: CPU against the OJP answers, the Durable Objects, push, the EU jurisdiction, the monthly cost and how the web app is served. Every figure was read on 2026-12-18 from Cloudflare's documentation (*Sources*); the research behind it is #13's. Which plan to run on is open for the owner ([`decisions.md`](decisions.md)).

### The two plans

| | Workers Free | Workers Paid |
|:--|:--|:--|
| Price | $0 | $5 a month for the account, the minimum charge, which includes what is below |
| Worker requests | 100,000 a day, reset at 00:00 UTC | 10 million a month, then $0.30 a million |
| CPU an invocation | 10 ms | 30 s by default, up to 5 min |
| CPU billed | none | 30 million ms a month, then $0.02 a million ms |
| Subrequests an invocation (an OJP call, a push) | 50 | 10,000 by default, configurable higher |
| Memory an isolate | 128 MB | 128 MB |
| Durable Object requests, alarm invocations included | 100,000 a day | 1 million a month, then $0.15 a million |
| Durable Object duration | 13,000 GB-s a day | 400,000 GB-s a month, then $12.50 a million GB-s |
| SQLite rows read | 5 million a day | 25 billion a month, then $0.001 a million |
| SQLite rows written; each `setAlarm()` is one | 100,000 a day | 50 million a month, then $1.00 a million |
| SQLite stored | 5 GB for the account | 5 GB-month, then $0.20 a GB-month |

The Free plan has only SQLite-backed Durable Objects, which is the kind the backend uses (`new_sqlite_classes` in `backend/wrangler.jsonc`).

**Past a limit.**

- **CPU**: an isolate has "some built-in flexibility" for a Worker that runs over "infrequently"; otherwise the caller gets Error 1102, "Worker exceeded resource limits", and the logs show the outcome `exceededCpu`.
- **Free's Worker requests**: Error 1027 for every request after the 100,000th of the day (or, on a route set to fail open, the request bypasses the Worker, which for an API with no origin behind it is no better).
- **Free's Durable Object limits**: "further operations on your Durable Objects may fail with an error".
- Free's daily limits reset at 00:00 UTC, which is 01:00 in Switzerland in winter and 02:00 in summer. Nothing is billed, and nothing degrades in between: a limit reached at 17:00 takes the backend down for the evening's trips. The watch keeps its cached trip with its data age growing (*Reliability and graceful degradation*), and no alert comes.

**Where Cloudflare's pages disagree**, the stricter reading is taken:

1. **A Durable Object's CPU on Free.** The Durable Objects limits page gives "30 seconds (default) / configurable to 5 minutes" with no figure for Free, and on the same page says that Durable Objects "have the same per invocation CPU limits as any Workers do", which on Free is 10 ms. Taken: 10 ms on Free, for a request to an object and for its alarm alike. (The Workers limits page gives 10 ms on Free for a Cron Trigger, and no CPU figure for an alarm.)
2. **One object's storage on Free.** The limits table gives 10 GB an object with no figure for Free (its footnote limits a Free account to 5 GB in all, which holds besides); the FAQ on the same page says "10 GB on Workers Paid, or 1 GB on the Free plan". Taken: 1 GB an object on Free, within the account's 5 GB. It does not bind: a user is a few KB, a trip some 50 KB.

### CPU against the OJP answers

Waiting on `fetch()` is not CPU time, so of a refresh or a search only reading the answer, compacting it into the timeline and storing it count. No Cloudflare or OJP page gives an answer's size. From a Swiss example answer in the OJP 2.0 repository (VDVde/OJP, `TR_07_response_Delemont_normal.xml`, sample data): about 0.5 KB an intermediate stop, 0.6 KB with live times, and about 1.5 KB of service and boarding and alighting a ride. So, estimated:

- a `TripRefineRequest` for one trip of two rides of 15 stops each, the monitor's refresh: **about 25 KB**;
- a `TripRequest` of 5 results with situations: **about 140 KB**; a large one, such as six trips of four rides with ten situations, **about 315 KB**.

Leg projections and track sections would multiply these, and stay off (*What one monitored trip costs*).

The parser is #70's choice, not decided here: saxes 6.0.0, a strict streaming parser in plain JavaScript (Workers have no `DOMParser`), fed the answer a chunk at a time, capped at 4 MB (`OJP_MAX_RESPONSE_BYTES`), and skipping the subtrees nothing reads ([`development.md`](development.md)). #70 measured it on the owner's Mac on two of the platform's published example answers, of 74 KB and 244 KB (not the hand-written fixtures in `backend/test/recorded/`, which are 15 to 25 KB): 0.35 ms for 74 KB and 1.1 ms for 244 KB warm, 3.5 ms for a first parse. Cloudflare's machines are slower than the Mac, and the compaction and the store come on top, so these are a lower bound.

| Work | Free (10 ms) | Paid (30 s) |
|:--|:--|:--|
| A refresh, about 25 KB | Fits with room | Fits |
| A search, about 140 to 315 KB | Fits warm by #70's figures; a first parse in a fresh isolate is the tight case | Fits |
| SIRI-SX, every situation in Switzerland in one XML of a size not documented | Not if it is megabytes | Fits; measured before a poller is built (*The caching rule*, 5) |

**To measure at the first deploy** (#15), from the CPU time each invocation has in Workers Logs (`observability` is on in `backend/wrangler.jsonc`):

1. The CPU of a refresh (the monitor's alarm: parse, compact, store) and of a trip search, separately, first and warm. An `exceededCpu` outcome on either is a finding.
2. The real size of a refine and of a search answer, for a trip with two transfers at rush hour.
3. Durable Object duration (GB-s) per user per day, from the dashboard: the uncertain line of the cost (*What it costs a month*).
4. The CPU of a push: a few native crypto calls, expected well under 1 ms, not measured.
5. Whether `jurisdiction("eu")` works on the plan deployed (*The EU jurisdiction*).

### Durable Objects

Every object is SQLite-backed: `User`, `Pairings`, a `Trip` for each stored trip, whose alarm is its monitor while it is active, and `Budget`, the open data budget (*Storage and persistence*).

- **Duration** is billed for the object's 128 MB "regardless of actual usage", while it runs, and while it waits on I/O: a pending operation such as an outbound `fetch()` keeps an object in memory for up to 15 minutes. An idle object **eligible for hibernation** hibernates 10 s after its last request or event and is not billed. It is eligible when no `setTimeout` or `setInterval` callback is set, no I/O or promise passed to `waitUntil()` is unfinished and no outbound connection is open, no request is in progress, and it does not use the WebSocket standard API. An idle object that is not eligible stays billed until it is evicted, 70 to 140 s after its last request or event. So:
  - a monitor's alarm refreshes, stores, sets its next alarm and returns, leaving no timer or promise behind;
  - every OJP call has a timeout, so that a hung answer cannot hold an object, billed, for 15 minutes: #70's client gives up after 10 s (`OJP_TIMEOUT_MS`), and the monitor's refresh (#22) calls through it;
  - no object holds a WebSocket. The watch cannot open one, and the companions poll or get a push.
- **Alarms.** An object has one alarm at a time, and a new `setAlarm()` replaces the one set: so one monitor a trip, which sets its next alarm after each refresh at the interval of *The refresh interval*. An alarm runs at least once, and a handler that throws is retried up to 6 times, with exponential backoff from 2 s. Two rules follow:
  - **The refresh is idempotent.** An alarm that runs twice, or that finds the last refresh less than 60 s old, stores nothing new and makes no OJP call, and only makes sure its next alarm is set: a trip is still never refreshed more than once a minute (*The caching rule*, 1).
  - **An OJP failure is not a throw.** The handler catches it, keeps the last good timeline and sets its next alarm by the caching rule's backoff, which the budget counts. A throw would have Cloudflare call again 2 s later, then 4, 8 and so on: faster than any interval, and outside the budget. A throw is for the unexpected.
- **Requests to one object**: a soft limit of 1,000 a second. Ample for `Pairings`, and for the budget, which every OJP call asks first: at 1,000 users, about one a second on average.
- **Free's daily limits** that a busy day reaches first are the 100,000 Durable Object requests and the 100,000 rows written, which every token counter, `lastSeenAt`, stored timeline, alarm and budget count takes (*The caching rule*, 3, and the per-token limit below it).

### Push

The backend sends the alerts (*Communication paths*) through two channels. Both work in a Worker with its Web Crypto, which has ECDSA and ECDH on P-256, HKDF, AES-GCM and RSASSA-PKCS1-v1_5, so no native module is needed. Each push is one subrequest; an Android push needs one more for its access token when the one cached in the sending object has expired, so at most hourly an object. Free allows 50 subrequests an invocation.

- **The web app**: Web Push (RFC 8030). The Worker identifies itself with VAPID (RFC 8292), an ES256 JWT (ECDSA on P-256) signed for the origin of each push service, and encrypts the payload in the `aes128gcm` content coding (RFC 8291): ECDH on P-256 against the subscription's `p256dh` key, HKDF with its `auth` secret, then AES-128-GCM. The backend keeps one VAPID key pair, its private key a Worker secret, and each subscription (`endpoint`, `p256dh`, `auth`) in its user's `User` object. On iPhones, browser push reaches only a web app added to the home screen.
- **The Android app**: Firebase Cloud Messaging's HTTP v1 API. The Worker mints an OAuth access token from a service-account key (an RS256 JWT, RSASSA-PKCS1-v1_5) and reuses it for the hour it lives, cached in the object that sends the push. The service-account key is another Worker secret.

**Payloads carry no route.** A Web Push payload is encrypted end to end, but the push service (Google's, Mozilla's, Apple's) still sees the endpoint, the timing and the size; a Firebase message is readable by Google. So a payload says what happened ("transfer at risk", "platform changed") and the trip's opaque id, and the app fetches the rest from the backend. The privacy notice names the push services.

### The EU jurisdiction

A Durable Object can be created in a jurisdiction, from a subnamespace: `env.USERS.jurisdiction("eu").idFromName(userId)`. It then "only run[s] and store[s] data within" the EU. The jurisdictions are `eu`, `us` and `fedramp`; there is no Swiss one, and the page does not say where Switzerland falls.

- **What it covers**: the objects and their SQLite storage, so the profile, devices and push subscriptions in `User`, the trip timelines in the monitors, the pairing codes and the budget.
- **What it does not**:
  - The Worker in front, which runs in the data centre nearest the caller (for Swiss users, mostly in Switzerland). Workers "may still access Durable Objects constrained to a jurisdiction from anywhere in the world".
  - Each `DurableObjectId`, which "will be logged outside of the specified jurisdiction for billing and debugging purposes". Workers Logs and analytics are not mentioned, so they are taken as not covered either (an inference, not the page's words). So the logs carry no trip or personal data, with a jurisdiction or without one (*Security and privacy*).
  - KV, which holds no user data (station names, formation).
  - The push services (*Push*).
- **Without it**, an object is created near the first request for it: for Swiss users almost always in Europe, but not guaranteed, a trip created abroad for one. A `locationHint` such as `weur` is "a best effort and not a guarantee".
- **Ids depend on it.** The same name gives one id inside a jurisdiction and another outside it, and objects "do not currently change locations after they are created". The backend names its objects (`idFromName(userId)` and `idFromName("pairings")` in `backend/src/api.ts`), so moving to `eu` later means migrating every `User` object (the trip monitors, `Pairings` and the budget hold minutes or hours of state, and can be left to end or start over), or every user pairing again. **It is decided before 0.1.0 has users** ([`decisions.md`](decisions.md)); adopting it is then a change to `users()` and `pairings()` in `backend/src/api.ts`, and to wherever the monitors' and the budget's ids are made.
- **Cost**: neither the Durable Objects pricing page nor the Workers pricing page mentions a surcharge, and neither they nor the data location page say whether a jurisdiction is available on the Free plan. Checked at the first deploy. Between Switzerland and an EU data centre, the latency added is a few milliseconds at most (estimated, not measured).
- **The FADP** (for the owner, not legal advice): personal data may go abroad to the states the Federal Council lists as adequate (Annex 1 of the Data Protection Ordinance), or elsewhere with safeguards such as data protection clauses. The EU states are on the list. The USA has been since 15 September 2024, for organisations certified under the Swiss-US Data Privacy Framework, which Cloudflare states it is (to be checked on the framework's list). So the jurisdiction is not what makes the backend lawful, but it lets the privacy notice say "stored in the EU" without conditions, with what it does not cover said beside it.

### What it costs a month

Per user a day, with the watch's fetches of *The watch's fetches and the data's age*:

- two direct trips of 30 minutes, refreshed at the adaptive interval: about 83 refreshes (*The refresh interval*), each an alarm and a call to the budget;
- the watch app open for 45 minutes around each trip (the 15 before its departure and the 30 of the ride), fetching after each refresh: about 35 requests a trip, 70 a day;
- the face, every 5 minutes all day: 288 requests;
- the web app: about 20 requests.

That is about 378 Worker requests a day. A month is 30 days below.

| | One user | 1,000 users |
|:--|--:|--:|
| Worker requests | about 11,300 | about 11.3 million |
| Durable Object requests: two a Worker request (the `User` that authorises it, the object it reads), two a refresh (the alarm, the budget) | about 27,700 | about 27.7 million |
| Rows written: a token counter a request, a `lastSeenAt` at most once a minute, and a timeline, an alarm and a budget count a refresh | about 30,000 | about 30 million |
| Durable Object duration: about 1 s a refresh waiting on OJP, about 50 ms a read of each of two objects | about 450 GB-s (15 a day) | about 450,000 GB-s |
| Worker CPU, at about 1.5 ms a request (not measured) | about 17,000 ms | about 17 million ms |
| **Workers Free** | **$0**: about 1 % of the tightest daily limit, the rows written | **Not possible**: about 378,000 Worker requests a day against 100,000 |
| **Workers Paid** | **$5**, the minimum | **about $10**: $5, Worker requests $0.40, Durable Object requests $4.00, duration $0.70; CPU, rows read and written, and storage within what is included |

- **The face's fetches** are the largest share, 288 of the 378 requests a day. Fetching only around trips (about 120 a day, every 15 minutes between trips) would have cost about $7.50 a month at 1,000 users instead of $10, a difference the owner judged negligible (*The watch face*). It matters more to the Free plan, whose rows written carry about 100 users with the face every 5 minutes (about 150 around trips), fewer than the free OJP key's 130 (*The refresh interval*); and to the watch's and the phone's batteries, which #36 measures. Lengthening the backend's idle interval (`IDLE_INTERVAL_MS`) is how the share would be cut, without a watch release.
- **Duration is the uncertain line.** If objects did not hibernate (a timer left set, say), each request would hold its object for 70 to 140 s, about 100 s on average: the `User` object for each of the face's fetches, and it and the monitor throughout a trip. With the face fetching every 5 minutes, that is about 5,000 GB-s a user a day, up to about 9,000 if each read held a second object too. One user would still fit Free's 13,000 a day and Paid's included 400,000 a month, but 1,000 users would cost about $2,000 to $3,400 a month. Measured with one user first (*CPU against the OJP answers*, item 3).
- **For 1,000 users, Cloudflare is not the cost**: the open data is. The free OJP key carries about 130 users at the adaptive interval (*The refresh interval*).

### Serving the web app

Proposed with the web app's scaffold (#18), set up with the first deploy (#15); open for the owner ([`decisions.md`](decisions.md)). **The backend's Worker serves the web app too, as static assets**: `web/dist`, the web app's build, named as the Worker's `assets` directory in `backend/wrangler.jsonc`, with the API's paths sent to the Worker first (`assets.run_worker_first`, `/api/*`). Not done yet: `backend/wrangler.jsonc` names no assets, and nothing is deployed.

- **One origin for the page and its API.** The web app calls `/api/...` on the host that served it (`BACKEND_URL` unset, [`development.md`](development.md), *The web app*), so the backend needs no CORS, and no request is preceded by a preflight. Across origins, every request with a token or a JSON body would be, a second Worker request each time the browser's cache of it (`access-control-max-age`, at most 2 hours in Chrome) has expired. Whichever host the owner picks for the web app (`jazda.app` or `app.jazda.app`, #7) is one more route to the same Worker; the web app's build names no host, and the watch keeps calling its own `BACKEND_URL`.
- **Static assets cost nothing**: "Requests to static assets are free and unlimited"; only the API's requests run the Worker. A missing file falls to the Worker as well, which answers `404` for any path that is not the API. The web app's screens are fragments of the one page (`/#plan`, [`web-app.md`](web-app.md)), which never reach the server, so no fallback is needed; screens with paths of their own would need `assets.not_found_handling` to serve them `index.html`.
- **Its own origin, for the Android wrapper later** (0.4.0, #7): a Trusted Web Activity needs `/.well-known/assetlinks.json` on the web app's origin, which is one more static file in `web/public/`.
- **Not Cloudflare Pages**: a second project, deployed apart from the Worker, on an origin of its own (`*.pages.dev`, or a custom host) that would call the backend across origins, so with CORS and its preflights.
- **One deploy**: `npm run build` in `web/`, then `npm run deploy` in `backend/`. The two tiers keep their own builds and tests; the backend takes the web app's output, never its source.

### The plan

Free carries one user by volume, under 2 % of each daily limit. Against it: 10 ms of CPU is close for a search on a first parse, and likely too little for SIRI-SX if its feed is megabytes (not polled in 0.1.0); a Free limit, once reached, fails until 01:00 or 02:00 Swiss time, in the middle of a trip day; and whether the EU jurisdiction works on Free is not documented. **Recommended: develop on Free, and run the deployment the owner rides with on Workers Paid, $5 a month, from 0.1.0.** It is open for the owner ([`decisions.md`](decisions.md)).

The design needs no change for Paid. Whatever the plan, it holds to these:

- the monitors stay eligible for hibernation, and every OJP call has a timeout;
- the alarm's refresh is idempotent, and an OJP failure is caught, not thrown;
- logs carry no trip or personal data;
- push payloads carry no route;
- the jurisdiction is chosen before there are users.

## Security and privacy

The system's secrets are the backend's: the open data API keys and the push credentials, and none of them leaves the backend. Everything else is the user's movement data, which is kept briefly and never sold or analysed.

- **API key**: a Worker secret, never in this repository. Anyone running their own backend brings their own opentransportdata key. Watch and phone never see it, so a decompiled `.prg` or APK leaks nothing.
- **Push credentials**: the VAPID private key that signs web pushes and the Firebase service-account key that mints the Android app's access tokens (*Push*), Worker secrets too, never in this repository. Anyone running their own backend makes their own; the web app gets only the VAPID public key, which is not a secret.
- **Identity without accounts**: the watch app shows a six-character pairing code; the companion enters it; the backend issues one bearer token per device. The watch collects its own token with a claim secret it got with the code, so the code alone, seen over someone's shoulder, never yields the watch's token. The backend stores only each token's hash. Revoking a device deletes its token. The flow and the endpoints are in [`api.md`](api.md); how the watch face pairs is open (#61).
- **Transport**: HTTPS only. Every request carries its token in the `Authorization` header, never in the URL, because URLs end up in logs.
- **Abuse limits**: per-token rate limits in the Worker cap what a leaked token costs the backend; the API key's quota is protected by the caching rule and the backend-wide budget (*Open data: limits, refresh and caching*); pairing is limited per client address and, for wrong codes, globally ([`api.md`](api.md), *Rate limits*).
- **Data minimisation**: trips are deleted after arrival plus a grace period; no location history is stored anywhere; logs hold no coordinates, and no trip or personal data, since Cloudflare's logs are taken as not covered by a jurisdiction and each object's id is logged outside it (*The EU jurisdiction*); push payloads carry no route (*Push*).
- **Tickets**: never sent to the backend. The Android app extracts the QR payload from the ticket PDF and sends it to the watch over the Mobile SDK link; the watch stores the payload, never an image, and draws the code itself ([`ticket-qr.md`](ticket-qr.md)).
- **Swiss law**: travel patterns are personal data under the Swiss Federal Act on Data Protection (FADP), so a hosted public version needs a privacy notice stating what is kept, for how long and where. Where depends on the EU jurisdiction, which is open for the owner (*The EU jurisdiction*).

## Sources

- [Open Journey Planner 2.0, opendata.swiss](https://ckan.opendata.swiss/perma/ojp2-0@oevch)
- opentransportdata.swiss, read 2026-12-18: [Limits and costs](https://opentransportdata.swiss/en/limits-and-costs/) (no date on the page; the OJP limits valid from 2023-01-01, SIRI-SX's from 2026-06-30), [Terms of use](https://opentransportdata.swiss/en/terms-of-use/) (no version or date), [How to access the APIs with keys](https://opentransportdata.swiss/en/howto-access-apis/) (one key per API), the cookbook's [TripRefineRequest 2.0](https://opentransportdata.swiss/cookbook/open-journey-planner-ojp-landing-page/ojptriprefinerequest-2-0/) and [GTFS-RT](https://opentransportdata.swiss/en/cookbook/gtfs-rt/) pages
- The OJP 2.0 schema, [VDVde/OJP](https://github.com/VDVde/OJP): `OJP_Trips.xsd` (a trip's `Cancelled` and `Infeasible`, `RefineLegRef`, the refine's parameters), `OJP_JourneySupport.xsd` (a service's `Cancelled`, `NotServicedStop`, `IncludeSituationsContext`), `OJP_PlaceSupport.xsd` (`PlannedQuay`, `EstimatedQuay`)
- #12 (the research behind *Open data: limits, refresh and caching*) and #13 (the research behind *Running on Cloudflare*)
- Cloudflare, read 2026-12-18 (each page's own last-modified date in brackets): [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) (2026-12-17), [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) (2026-12-08), [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) (2026-12-11), [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/) (2026-11-13), [Durable Object lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/) (2026-10-30), [Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/) (2026-11-18), [Data location](https://developers.cloudflare.com/durable-objects/reference/data-location/) (2026-06-26), [Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/) (2026-11-21); read 2026-12-19: [Static assets: billing and limitations](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/), [Static assets: routing with a Worker script](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)
- Web Push: [RFC 8030](https://www.rfc-editor.org/rfc/rfc8030), [RFC 8291](https://www.rfc-editor.org/rfc/rfc8291) (message encryption), [RFC 8292](https://www.rfc-editor.org/rfc/rfc8292) (VAPID)
- The OJP 2.0 example answer the sizes are estimated from: [VDVde/OJP, `examples/functions/trip/TR_07_response_Delemont_normal.xml`](https://github.com/VDVde/OJP/blob/master/examples/functions/trip/TR_07_response_Delemont_normal.xml)
- FDPIC, [Cross-border transfer of personal data](https://www.edoeb.admin.ch/en/cross-border-transfer-of-personal-data) (read 2026-12-18, no date on the page); the list of adequate states is Annex 1 of the [Data Protection Ordinance](https://www.fedlex.admin.ch/eli/cc/2022/568/en)
- [Complications, Connect IQ developer guide](https://developer.garmin.com/connect-iq/articles/core-topics/Complications.html)
- [Toybox.Complications API reference](https://developer.garmin.com/connect-iq/api-docs/Toybox/Complications.html)
- [Connect IQ SDK 8.1.0 announcement](https://forums.garmin.com/developer/connect-iq/b/news-announcements/posts/connect-iq-sdk-8-1-0-now-available)
- [Garmin forum: background phone messages on real devices](https://forums.garmin.com/developer/connect-iq/f/discussion/433940/does-background-registerforphoneappmessageevent-actually-wake-a-watch-app-on-real-devices-fr265-ciq-5-2)
- [Toybox.Application.Storage API reference](https://developer.garmin.com/connect-iq/api-docs/Toybox/Application/Storage.html)
- [Toybox.Background API reference](https://developer.garmin.com/connect-iq/api-docs/Toybox/Background.html) (temporal events: one at a time, 5 minutes apart, a `Moment` or a `Duration`), [Toybox.Communications](https://developer.garmin.com/connect-iq/api-docs/Toybox/Communications.html) (`makeWebRequest`'s callback gets the code and the body, over Bluetooth or Wi-Fi) and [Toybox.System.DeviceSettings](https://developer.garmin.com/connect-iq/api-docs/Toybox/System/DeviceSettings.html) (`connectionAvailable`), SDK 9.3.1
- [Heartrate Time #15](https://github.com/wkusnierczyk/garmin-heartrate-time/issues/15), where the limits of *On the watch: small values* were measured on an epix Pro (Gen 2) 47 mm; recorded in the owner's garmin-playbook (`reference/storage.md`, `reference/performance.md`)
- [Toybox.Position API reference](https://developer.garmin.com/connect-iq/api-docs/Toybox/Position.html) and [Manifest and Permissions](https://developer.garmin.com/connect-iq/core-topics/manifest-and-permissions/), on who may start the GPS and what a fix's `when` and `accuracy` say (SDK 9.3.1)
- [Garmin forum: watch face communication only from background](https://forums.garmin.com/developer/connect-iq/f/discussion/6150/check-for-companionapp-from-watchface)
