# Jazda

A Garmin watch companion for Swiss public transport trips, transfers included. *Jazda* is Polish for "ride".

The watch answers three questions at a glance: am I on time, where am I, and what do I do next. A watch face shows the current state in one line, a watch app shows the whole trip, Android and web companions plan it, and a small backend keeps it true with live data from [opentransportdata.swiss](https://opentransportdata.swiss/).

## Status

Design phase; the tiers are being scaffolded ([`docs/development.md`](docs/development.md)). Built first for one user's own trips, and open source from the start.

## Documents

| Document | Contents |
|:--|:--|
| [`docs/vision.md`](docs/vision.md) | The promise, the moments of a trip, priorities, scope |
| [`docs/trip-timeline.md`](docs/trip-timeline.md) | The one data object every tier renders |
| [`contract/`](contract/README.md) | The trip timeline's schema and sample timelines, shared by every tier |
| [`docs/architecture.md`](docs/architecture.md) | Tiers, communication paths, open data limits and caching, storage, compute, reliability, running on Cloudflare (limits, push, the EU jurisdiction, cost), security |
| [`docs/api.md`](docs/api.md) | The backend's HTTP interface: pairing, devices, tokens, trip search, rate limits |
| [`docs/web-app.md`](docs/web-app.md) | The web app today: pairing a watch, planning a trip and following it, the devices, where the token is kept, its tests |
| [`docs/watch-app.md`](docs/watch-app.md) | The watch app today: pairing, fetching the active trip, keeping it offline, the data's age, the placeholder screen, its log |
| [`docs/ticket-qr.md`](docs/ticket-qr.md) | Whether a ticket QR code can be shown on the watch |
| [`docs/decisions.md`](docs/decisions.md) | Decisions taken and decisions still open |
| [`docs/development.md`](docs/development.md) | Repository layout, the one version, how each tier builds and tests |

## Data

Timetable and real-time data come from the open data platform of Swiss public transport, [opentransportdata.swiss](https://opentransportdata.swiss/). Jazda is not affiliated with SBB or any transport operator.

## Licence

Copyright (C) 2026 Waclaw Kusnierczyk.

Jazda is free software, licensed under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version as a network service, you must offer its source to the service's users.

Outside contributions are not accepted yet: the contribution terms are still to be set.
