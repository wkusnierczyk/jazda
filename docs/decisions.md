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
| 2026-12-18 | `minApiLevel` 5.2.0 for the watch app and the watch face. The API levels of what the design uses, from the SDK (9.3.1): `makeWebRequest` 1.3.0; background services and temporal events 2.3.0; `Application.Storage` and `Properties` 2.4.0, with storage written from a background service 3.2.0; `WatchUi.Menu2` 3.0.0; complications 4.2.0, published by a device app and subscribed to only by watch faces; Connect IQ notifications 5.1.0. The device definition of every listed product ships Connect IQ 5.2.0, so 5.2.0 is the lowest level they all run and covers every need, notifications included; a lower one would understate what the apps need and weaken the compiler's checks. Meeting the level does not mean every API is there: where an API's SDK page, or its module's, has a list of supported devices, the API goes without a `has` check only if that list names every product of the app, as the complications and notifications modules do; otherwise it is used behind `has`. An API with no such list is taken as present on every product at its level. `System.getDisplayMode()` (5.0.0), for one, is for AMOLED and LCD screens only and does not list the fenix 7X. Nothing above 5.2.0 is used: every product is at 5.2.0, so a `has` check could never pass and the compiler may refuse the call; using one means raising `minApiLevel` or compiling the call out per product |
| 2026-12-18 | Products, from the SDK's device definitions, refining the primary and secondary targets of 2026-12-15: the epix 2 Pro in all three sizes, `epix2pro42mm` (390 px), `epix2pro47mm` (416 px, the reference) and `epix2pro51mm` (454 px), for the watch app from 0.1.0 and the face from 0.2.0. They are round AMOLED screens with the same limits (768 KB for an app, 128 KB for a face, 64 KB for a background service, a watchdog of 240,000 instructions), so one design in proportions of the screen serves all three; each size is still checked on its own (layout and rounding, and the instructions and memory its fonts and bitmaps take), since the same limits do not mean the same load. The watch app's manifest in 0.1.0 lists these three ids only. The fenix 7X, `fenix7x` (280 px, MIP, the same limits and Connect IQ level), stays out of both manifests until its layouts exist, then joins the app and the face together, with its own checks; the API level stays. Watches that share a definition come with it (`epix2pro47mm` is also the quatix 7 Pro; `epix2pro51mm` the D2 Mach 1 Pro and tactix 7 AMOLED; `fenix7x` the tactix 7, quatix 7X Solar and Enduro 2). Other products with the same screens and limits (`epix2`, `fenix7xpro`, `fenix7xpronowifi`) are left to the store listing |
| 2026-12-18 | The watch stores only small values: a trip one leg, or a run of stops of about 400 bytes, never over 600, a value, at most 32, with an index written last so that a new revision is switched to whole; a ticket as its QR payload, drawn on the watch, never as an image. Free memory is checked before every write (8,192 bytes; 4,096 for the record of a failed write). The limits were measured on an epix Pro (Gen 2): one 5,000-byte `Storage.setValue()` ended an app with about 26 KB free, 372 bytes were fine, and every call costs 14 to 18 ms. The scheme is in `architecture.md`, *On the watch: small values* |

## Open

- [ ] Contribution terms (a contributor licence agreement, or a DCO sign-off), set before accepting any outside code, so relicensing and commercial licences stay possible
- [ ] Split features between the web app and the Android app
- [ ] Read the OJP 2.0 rate limits and size the per-trip refresh interval against them
- [ ] Check coverage of the historical actual-data archive for transfer reliability
- [ ] Test a real ticket QR on the smallest epix 2 Pro the ticket page ships on (the 42 mm, if all three) before committing to the ticket feature
