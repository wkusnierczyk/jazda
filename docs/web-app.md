# The web app

The companion every phone has: an installable web app, phone-first, that pairs a watch, plans a trip and makes it the one the watch follows (#7, #23). It talks only to the backend ([`api.md`](api.md)). How it is built, served and tested is in [`development.md`](development.md), *The web app*; this page is what it does.

The screens follow the UX mock of #5 as it stood when its direction was accepted (2026-12-15); the owner's detailed comments revise them later. Each screen is its own component in `web/src/screens/`, and the logic they share (the timeline, times, errors, the pairing) is in plain modules beside them, so that a revision of one screen changes one file and its look `web/src/styles.css`.

## The screens

An unpaired browser sees only *Pair a watch*, since every other call needs a token. Once paired, three tabs at the bottom: **Trip**, **Plan** and **Settings**. Tickets is the Android app's alone (0.4.0, #7), and is not here.

| Screen | What it does | Calls |
|:--|:--|:--|
| Pair a watch | The code the watch app shows (6 characters, in either case, with spaces or hyphens), and a name for this browser, guessed from the device (`iPhone`, `Android phone`, ...) and editable: up to 40 characters that show, as the backend takes them (no invisible marks, emoji joiners or line breaks), checked before it is sent. This browser becomes the first device of a new user, with its own token | `POST /api/pairings/redeem` without a token |
| Plan | *From* and *To*: a name, then Enter or *Find*, then one of the stops listed. *When*: leave now, leave at, or arrive by a time, in Swiss time. *Find connections* lists up to five; picking one and *Follow on the watch* stores it as the active trip and opens Trip | `POST /api/stops/search`, `POST /api/trips/search`, `POST /api/trips {ref, active: true}` |
| Trip | The active trip: the walk to the first stop with the time to leave, each ride with its line, direction, delay and boarding and alighting stops and platforms, each change coloured by how it stands (enough time from 2 minutes to spare, tight at 0 or 1, missed below 0), how often it held when the backend knows. A banner when the trip no longer works as planned (a change missed, a ride cancelled, a stop not served). The data's age at the top right. *Stop following this trip*; below, the other stored trips, to follow again or delete, after a confirmation | `GET /api/trips/active`, `GET /api/trips`, `PUT /api/trips/active`, `DELETE /api/trips/{id}` |
| Settings | The paired devices, this browser marked, each with when it paired and was last seen, and *Unpair* with a confirmation that says what it does (the watch stops showing trips; this browser forgets its pairing; when it is the only browser, the watches are out of reach, so unpair them first, and each shows a new code; the last device takes the trips with it). *Pair another watch*: the pairing screen, with this browser's token, so the watch joins its user; the list is read again 5 and 15 seconds later, since the backend lists the watch only once it has claimed its token. The web app's and the server's versions | `GET /api/devices`, `DELETE /api/devices/{id}`, `POST /api/pairings/redeem` with the token, `GET /api/health` |

Walking pace (0.3.0) and alert preferences (0.2.0) join Settings later (#7).

- **Times are Swiss time**, as the stations' boards show them, whatever zone the phone is set to; a time the user enters is read in Swiss time too. A time the clocks skip in spring reads as the hour after; one they repeat in autumn as its first occurrence.
- **A delay** shows as the planned time struck through and the expected one beside it; a ride whose operator publishes no live data says *no live data* rather than *on time* ([`trip-timeline.md`](trip-timeline.md)).
- **The data's age** is *Updated N min ago*, green in the monitored span, amber there when two reads in a row would have been missed, by the watch app's thresholds (12 minutes until 15 minutes before the first departure, 5 after), counted at the earliest from when the page first showed that trip, and plain outside it ([`architecture.md`](architecture.md), *When the data counts as old*).
- **A timeline of a format version this build does not read** shows no trip and asks for a reload ([`trip-timeline.md`](trip-timeline.md), *Versions*).
- **Errors** are said by status code and call, never by the backend's message: a refused code says what it may mean (mistyped, expired, used, or redeemed by someone else first, [`api.md`](api.md), *Pairing*); a `429` or `503` says when to try again, from `retry-after`; a connection no longer offered says to search again; the 10-trip limit says to delete one under Trip.
- **A code is checked before it is sent**: 6 characters of the code's alphabet, so that a typo does not spend one of the 10 attempts allowed in 10 minutes.
- **Stops are searched once a name is entered**, never on each character typed: each search is a call to open data ([`architecture.md`](architecture.md), *The caching rule*).

## Reading the active trip

Trip reads `GET /api/trips/active` as the watch app does ([`architecture.md`](architecture.md), *The watch app*): one read at a time, the next at `refreshAt` plus 15 s, no sooner than 30 s and no later than 5 minutes after the answer; after a failure 30 s, doubled up to 5 minutes (from 60 s after a `429`, and never before `retry-after`). It reads only while the page is visible: a read that falls due while it is hidden goes out when it shows again. Following, stopping or deleting a trip asks for a read at once, after the one in flight if there is one. A failure's backoff holds it back only when the backend asked for the wait itself (`retry-after`, on a `429` or a `503`); otherwise the action's answer shows the backend is reachable again, and the backoff ends. After a `401`, no read. When the active trip changes, from here or from another device, the list of stored trips is read again. Reads never call open data, so they cost the backend nothing but a request against the token's limit.

## Pairing and the token

- **The token** is kept in IndexedDB (`web/src/token-store.ts`), never in `localStorage` or a cookie, and sent only in `Authorization: Bearer`. IndexedDB because web push (0.2.0) will need the token in the service worker, which cannot read `localStorage`: a worker renewing its push subscription tells the backend while no page is open. A browser that refuses IndexedDB (some private windows) keeps the token in memory, and the screen says it will ask for a code again next time.
- **An iPhone** in a Safari tab may clear a site's storage after 7 days without a visit; installed to the home screen, it keeps it. So a browser can find itself unpaired and ask for a code again: pair it again from the watch.
- **A `401`** to a request that carried the token means the backend no longer knows it: this browser was unpaired from another device, or its user ended. The app forgets the token at once and returns to pairing, saying why.
- **Every tab shares the stored token**, and so does the installed app. A tab forgets only the token it was refused (or unpaired) with, and deletes it from IndexedDB only if it is still the one stored, checked and deleted in one transaction: a tab late to learn its token is gone never deletes the one another tab has paired with since. A tab refused with a `401` first looks in the store: if another tab has paired since, it takes that token rather than asking for a code and pairing again over it.
- **Unpairing this browser** in Settings revokes its token and returns to pairing; unpairing the last device ends the user and deletes its trips ([`api.md`](api.md), *Devices*).

## Screens in the URL

Each screen is a fragment of the one page: `/#trip`, `/#plan`, `/#settings`, `/#pair` (pair another watch). A fragment never reaches the server, so the host serves only `/`, and needs no fallback for paths of the app's own (`assets.not_found_handling`, [`architecture.md`](architecture.md), *Serving the web app*); the back button still moves between screens.

## Content-Security-Policy

A production build carries a policy in a `<meta>` of `index.html` (`web/build/csp.ts`): the page loads only its own files and calls only its own origin, or `BACKEND_URL` when the build names one; no inline script or style, no plugin, no `<base>`, no form posted anywhere. It guards against a script slipped in through text the page shows (a stop's name, a device's label), on top of Preact's escaping. `npm run dev` has none, since Vite's development server injects inline scripts and styles.

What a `<meta>` cannot carry is the deploy's (#15): `frame-ancestors 'none'` (no other site frames the page), set as a response header with the same policy, and any reporting.

## Tests

`npm test` runs the screens and the logic in Node.js with happy-dom, against a fake of the backend's API in memory (`web/test/fake-backend.ts`), with the contract's fixtures as sample data: pairing (a code typed in either case, a code refused before it is sent, a refused code, pairing another watch), planning (stops, connections, a time in Swiss time, following one, the connection gone, the trip limit), the active trip (legs, delays, a change missed, no live data, stop following, the stored trips, a format version not read, a failed read), the devices (unpair with a confirmation, unpairing itself, a revoked token), the backend's calls one by one, the times, the timeline's phase and age, the read timing, the token store on IndexedDB (with `fake-indexeddb`) and its fallback, and the Content-Security-Policy.

The end-to-end runs are local, not in CI, since they need a browser (`npx playwright install chromium` once). Both build the app and serve the build with `vite preview`, in Chromium at a phone's width (Playwright's Pixel 7), in Swiss time:

- `npm run e2e`: every screen against the same fake backend, served on the page's own origin (`web/e2e/vite.fake.config.ts`), with the browser's clock fixed on the fixtures' day. It checks that the page logs no error, warning or policy refusal, that the pairing outlives a reload, and writes a screenshot of each screen to `web/e2e-results/screens/` (gitignored).
- `npm run e2e:backend`: pairing and the devices against the backend's own `npm run dev`, which it starts in `backend/` (whose dependencies must be installed), the test playing the watch: it asks for a code, the page redeems it, the watch claims its token, the page lists and unpairs it, and the watch's token stops working. A local backend has no open data key, so no search can run end to end; the run checks that the Plan screen says the service is unavailable. The backend serves no recorded OJP answers to a running Worker (its recordings answer its own tests only), so searching and storing a trip end to end waits for a run with the key.
