# Decisions

## Taken

| Date | Decision |
|:--|:--|
| 2026-12-15 | Name: Jazda (Polish for "ride"); domain jazda.app |
| 2026-12-15 | Open source from the start, built for one user first; commercialising is a later decision |
| 2026-12-15 | Repositories: `jazda` (public), plus a private companion repository for preliminary design material |
| 2026-12-15 | Companions: an Android app and a web app. iOS later, built against the simulator and tested on a borrowed iPhone; until then the web app, installed to the home screen, covers planning and push alerts on iPhones |
| 2026-12-15 | The native Android app is needed for the Connect IQ Mobile SDK: sending ticket QR payloads to the watch, and instant sync while the watch app is open. Planning, saved trips, settings and alerts can live in the web app |
| 2026-12-15 | Four tiers in a star around the backend; the watch pulls from the backend directly, never depending on the companion during a ride |
| 2026-12-15 | The watch face fetches for itself; complications are published as a bonus, not relied on |
| 2026-12-15 | Alerts originate in the backend |
| 2026-12-15 | Primary target epix 2 Pro (AMOLED, 416 px); secondary fenix 7X (MIP, 280 px) |
| 2026-12-15 | Switzerland only; cross-border legs show the Swiss part and a "timetable only" note beyond |
| 2026-12-15 | Garmin work follows the owner's garmin-playbook conventions for build, test and CI |
| 2026-12-15 | The UX mock's direction is accepted; detailed comments on functionality, layouts and design to follow |
| 2026-12-15 | Licence: AGPL-3.0. Open source for private use first, with commercialisation a real later option: copyleft that also covers running the backend as a network service, so nobody can build a closed competitor on it, while the owner keeps the right to offer other licences |

## Open

- [ ] Contribution terms (a contributor licence agreement, or a DCO sign-off), set before accepting any outside code, so relicensing and commercial licences stay possible
- [ ] Split features between the web app and the Android app
- [ ] Read the OJP 2.0 rate limits and size the per-trip refresh interval against them
- [ ] Check coverage of the historical actual-data archive for transfer reliability
- [ ] Choose the minimum Connect IQ API level (System 8 for notifications)
- [ ] Test a real ticket QR on the epix before committing to the ticket feature
