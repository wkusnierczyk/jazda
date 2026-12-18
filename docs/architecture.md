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
        WF["Watch face<br/>own fetch every 5 min<br/>interpolates each minute"]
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
| Watch app | All trip detail: stops, transfer, platform, sector, ticket; GPS progress; settings a wrist can handle | Active and next trip, pairing token, ticket images | Planning a trip from scratch |
| Companions | Planning, saved and recurring trips, pace, tickets, alert preferences, links to maps | Saved trips, ticket files, profile | Being required during the ride |
| Backend | API key, pairing, trip store, OJP compaction, per-trip monitoring, push | Profiles, trips until arrival plus grace period, push tokens | Holding tickets or location history |

## Communication paths

Every path the product depends on is a pull over HTTPS from a tier that is awake. Pushes are used only where the platform delivers them reliably: the phone's own notification system.

| Path | Mechanism | When it runs | Caveat |
| --- | --- | --- | --- |
| Backend → open data | OJP 2.0 (XML), SIRI-SX (XML), REST formation | On plan, on refresh, every 1–2 min per active trip | Per-key rate limits |
| Watch app → backend | `makeWebRequest`, JSON, carried by the Garmin Connect app | Every 30–60 s while open; on launch | Response size limited by watch memory, so the backend sends compact JSON only |
| Watch face → backend | Background temporal event + `makeWebRequest` | At most every 5 min | A face can only communicate from its background process |
| Watch app → watch face | Complications: a device app publishes up to four; only watch faces subscribe; a background service can publish | On each trip update | Narrow payload (value, labels, unit); [reports](https://forums.garmin.com/developer/connect-iq/f/discussion/378515/has-something-changed-in-a-recent-ciq-regarding-passing-custom-complications-to-watch-faces) of custom complications not reaching faces |
| Companion ↔ backend | HTTPS JSON | On edit; push token registration | None significant |
| Backend → user | Push to the phone, mirrored to the watch by Garmin Connect | On transfer risk, cancellation, platform change | Needs the companion installed and notifications allowed |
| Android app ↔ watch app | Connect IQ Mobile SDK messages | Only while the watch app is open | Background wake by phone message [is unreliable](https://forums.garmin.com/developer/connect-iq/f/discussion/433940/does-background-registerforphoneappmessageevent-actually-wake-a-watch-app-on-real-devices-fr265-ciq-5-2) on real devices |
| Watch → user, secondary | Connect IQ notifications (API level 5.1.0) | When the watch app or its background detects risk | They [don't enter the native notification list](https://forums.garmin.com/developer/connect-iq/f/discussion/406092/new-notifications-api/1909678) |

Two decisions follow:

1. The face fetches for itself rather than depending on the watch app. Complications are published too, so the trip can also appear on other faces, but nothing relies on them.
2. Alerts originate in the backend, because it is the only tier that is always awake. The watch-side check is a fallback for when the phone has no push token.

## Storage and persistence

The backend is the source of truth for trips and profiles; every other copy is a cache stamped with `rev` and `fetchedAt`, so any tier can tell how old its view is. Tickets are the exception: they live only on the phone and the watch.

| Tier | Store | Holds | Lifetime | If lost |
| --- | --- | --- | --- | --- |
| Backend | Durable Object per user (SQLite storage) | Profile, pace, paired devices and their token hashes, push tokens, saved trips | Until its last device is revoked | Re-pair; saved trips gone |
| Backend | One Durable Object for pairing (SQLite storage) | Pairing codes in flight, per-address counters | Minutes: a code's life, then the claim window | Pairings in flight start over |
| Backend | Durable Object per active trip | Timeline, last OJP response hash, alert state | Planned arrival plus a grace period, then deleted | Monitoring stops; watch keeps its cache |
| Backend | KV | Station names and coordinates, formation cache | Refreshed at each timetable change | Rebuilt from open data |
| Companion | Local database, encrypted | Saved and recurring trips, ticket QR payloads, settings | Until the user deletes them | Restore trips from the backend; tickets re-imported |
| Watch app | `Application.Storage` | Active and next trip, pairing token, ticket images | Trip: until arrival; ticket: until its validity ends | Re-fetch on next launch |
| Watch face | Its own `Application.Storage` (not shared with the app) | Active trip timeline only | Until arrival | Re-fetch on next background run |
| Watch app | `Properties` (editable in Garmin Connect) | Simple settings: units, alert style, default trip | Persistent | Defaults |

The watch never stores location history. GPS fixes are used for progress and discarded.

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
| Leave-in countdown | Watch | Distance to the station from the last GPS fix, divided by pace |
| Map, route preview, deep links to maps apps | Companions | Screen size and phone APIs |

The watch face does no GPS and no network work in its foreground; its `onUpdate` only reads the cached timeline and the clock.

## Reliability and graceful degradation

The rule: the watch always shows something true, and says how fresh it is. Stale data shown as live is worse than no data, because it causes a missed train.

| Failure | What the user sees | Design response |
| --- | --- | --- |
| Tunnel, no signal, phone in flight mode | Times keep counting; a data-age marker ("live 4 min ago") | Timeline cached on the watch; progress by time interpolation |
| Phone disconnected from the watch | Same as above, marker turns amber after 5 min | No dependency on the companion during the ride |
| Operator publishes no real-time for a leg | "Timetable only" on that leg | `realtime: false` per leg |
| Open data API down or rate-limited | Last known state, data age grows | Backend serves the last good timeline; backs off and retries |
| Backend down | Watch keeps the cached trip; no alerts | The watch-side risk check is the fallback |
| Connection breaks | Haptic alert, Disrupted state, next viable connection | Backend re-plans from the current position in the trip |
| Wrong train boarded | "Not on IC 8?" prompt in the watch app | GPS divergence check; offer to re-plan |
| Timetable change (mid-December each year) | Nothing, if handled | Saved recurring trips re-resolved after the change |

Alerts follow the same rule in reverse: an alert fires only on a confirmed change between two fetches, never on a single noisy value.

## Security and privacy

The only secret the system holds is the open data API key, and it never leaves the backend. Everything else is the user's movement data, which is kept briefly and never sold or analysed.

- **API key**: a Worker secret, never in this repository. Anyone running their own backend brings their own opentransportdata key. Watch and phone never see it, so a decompiled `.prg` or APK leaks nothing.
- **Identity without accounts**: the watch app shows a six-character pairing code; the companion enters it; the backend issues one bearer token per device. The watch collects its own token with a claim secret it got with the code, so the code alone, seen over someone's shoulder, never yields the watch's token. The backend stores only each token's hash. Revoking a device deletes its token. The flow and the endpoints are in [`api.md`](api.md); how the watch face pairs is open (#61).
- **Transport**: HTTPS only. Every request carries its token in the `Authorization` header, never in the URL, because URLs end up in logs.
- **Abuse limits**: per-token rate limits in the Worker protect the API key's quota; pairing is limited per client address and, for wrong codes, globally ([`api.md`](api.md), *Rate limits*).
- **Data minimisation**: trips are deleted after arrival plus a grace period; no location history is stored anywhere; logs hold no coordinates.
- **Tickets**: never sent to the backend. The Android app extracts the QR payload from the ticket PDF and sends it to the watch over the Mobile SDK link.
- **Swiss law**: travel patterns are personal data under the Swiss Federal Act on Data Protection (FADP), so a hosted public version needs a privacy notice stating what is kept and for how long.

## Sources

- [Open Journey Planner 2.0, opendata.swiss](https://ckan.opendata.swiss/perma/ojp2-0@oevch)
- [Complications, Connect IQ developer guide](https://developer.garmin.com/connect-iq/articles/core-topics/Complications.html)
- [Toybox.Complications API reference](https://developer.garmin.com/connect-iq/api-docs/Toybox/Complications.html)
- [Connect IQ SDK 8.1.0 announcement](https://forums.garmin.com/developer/connect-iq/b/news-announcements/posts/connect-iq-sdk-8-1-0-now-available)
- [Garmin forum: background phone messages on real devices](https://forums.garmin.com/developer/connect-iq/f/discussion/433940/does-background-registerforphoneappmessageevent-actually-wake-a-watch-app-on-real-devices-fr265-ciq-5-2)
- [Garmin forum: watch face communication only from background](https://forums.garmin.com/developer/connect-iq/f/discussion/6150/check-for-companionapp-from-watchface)
