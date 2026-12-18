# Development

How the repository is laid out, how it is versioned, and how each tier builds and tests. The tiers are those of [`architecture.md`](architecture.md), with the companions split into the web app and the Android app; this page says where each lives and what runs it.

## Layout

One public repository holds every tier. Each tier is a directory with its own toolchain and is built from inside it; they share only the timeline contract, the version and, for the npm tiers, the Node.js version.

```text
jazda/
├── VERSION              the one version of the whole repository, MAJOR.MINOR.PATCH
├── CHANGELOG.md         one section per release
├── .nvmrc               the Node.js version of the npm tiers and CI
├── tools/               repository scripts: check-version.sh, the version check, and its tests; check-contract.mjs, the contract check
├── contract/            the trip timeline, shared by every tier (#10)
│   ├── timeline.schema.json
│   └── fixtures/        sample timelines, invented times
├── watch/
│   ├── app/             the watch app: Monkey C, its own manifest, jungle and Makefile
│   └── face/            later: the watch face, not in 0.1.0
├── backend/             the Cloudflare Worker, TypeScript
├── web/                 the web app, TypeScript
├── android/             later: the Android app, not in 0.1.0
├── docs/                the design and this page
└── .github/             CI (#19) and issue templates (#14)
```

`watch/face/` and `android/` are not created until their scaffolds; the tree shows where they go.

- **`contract/`** is the one shared directory: the schema of the trip timeline and the sample timelines (#10, [`contract/README.md`](../contract/README.md)). The backend's compaction writes them from recorded OJP answers in `backend/test/recorded/`: its tests fail when its output differs from what is committed, and `npm run fixtures` in `backend/` rewrites them; they are not edited by hand. The watch's tests parse them. A Connect IQ test build cannot read files at run time, so `make test` copies the fixtures into a gitignored, test-only directory inside `watch/app/` and compiles them in as `jsonData` resources, one per fixture. A change to `contract/` changes both ends in the same pull request, and CI, which runs every tier on every push, tests both. `tools/check-contract.mjs` checks the fixtures against the schema, with Node.js and one package, Ajv: `cd tools && npm ci && npm run check-contract`.
- **Tier-local test data** stays in the tier: open data responses in `backend/`, edited into samples with invented times and no one's real trips, the watch's own cases in `watch/app/`.
- **`watch/face/`** gets its own manifest, jungle and Makefile, with the same targets as the app's, when the face starts. Monkey C both watch tiers use then goes in a directory of its own under `watch/`, which both jungles read; not before.
- **`android/`** is built with Gradle when it starts; what it does is #7's.
- No tier imports another's source. The tiers meet at the backend's HTTP interface and the timeline, and on the devices at complications (app to face) and Connect IQ Mobile SDK messages (Android app to watch app).

## One version

The repository has one version, and a release names one state of every tier, the timeline contract included.

- **Where it is written:** `VERSION` at the top, one line, `MAJOR.MINOR.PATCH`. The tag is `v` and that version, on `main`; `CHANGELOG.md` has a section `## MAJOR.MINOR.PATCH -- YYYY-MM-DD` for it.
- **How each tier carries it:** each tier's own version field holds the same string, so that each tier's tools see it; Android's `versionCode` is the one number, computed from it. `tools/check-version.sh` fails CI when a field differs from `VERSION`, when `MINOR` or `PATCH` is 100 or more (or `MAJOR` 10000 or more), or when the `versionCode` differs from its formula (#19); Android's two fields are read as literals on lines of their own, comments skipped, and an expression in their place fails. It checks the npm tiers' lockfiles too, whose `version` npm writes from `package.json`, and fails when it finds no field at all; it runs on macOS and Linux with `sh` and `python3`, from anywhere in the checkout. `tools/test-check-version.sh` runs it on made-up trees, in step and out of step, so that a refusal that stopped refusing shows.

  | Tier | Field |
  |:--|:--|
  | Watch app, watch face | `version` on `<iq:application>` in the tier's `manifest.xml` |
  | Backend, web app | `version` in the tier's `package.json` |
  | Android app | `versionName` in its Gradle build, and `versionCode` = `MAJOR` × 10000 + `MINOR` × 100 + `PATCH`, so `MINOR` and `PATCH` stay below 100; Android arrives after 0.1.0, so the code is at least 100 |

- **Who changes it:** only the release's last pull request, `[DOCS] Release as X.Y.Z`, which sets every field and adds the `CHANGELOG.md` section. Until the first release every version string reads `0.0.0`; the first scaffold to land adds `VERSION`. No other pull request changes a version field.
- **The watch's version is a repository record.** Neither the store nor the watch reads the manifest's `version`, and an app has no call that returns its own version: a build that shows it on the watch writes it into a string resource at build time. Every release sets every manifest, but uploads to the store only the watch tiers that changed since their last upload: a listing's version is the release that last shipped it. That version is free text typed at upload, and is typed exactly as `VERSION`. If editions come (#6), every edition's manifest carries the one version too.
- **The version names a state; it does not make running tiers match.** The backend is deployed when it is ready, and a watch updates from the store when it does, so tiers of different releases meet in use. The format version inside the timeline (#10) is what lets each end tell which shape it is reading.

## Build and test

Everything runs on macOS, the owner's machine. CI runs on Linux and runs the build and tests of every tier that exists (#19); a later tier joins CI with its scaffold. Only what needs a screen, a watch, a phone or a credential stays local.

| Tier | Toolchain | Build | Test | Local only |
|:--|:--|:--|:--|:--|
| `watch/app` | Connect IQ SDK, `make` | `make build` | `make test` | `make sim`, `make run`, `make sideload` |
| `backend` | Node.js, npm, Wrangler | `npm run build` | `npm test` | `npm run dev`; `npm run deploy`, the owner's |
| `web` | Node.js, npm | `npm run build` | `npm test` | `npm run dev` |
| `watch/face` | as `watch/app`, when the face starts | | | |
| `android` | Gradle | `./gradlew assembleDebug` | `./gradlew test` | installing on a phone |

Each command runs from the tier's directory.

### The watch tiers

- **The SDK** is the one the SDK manager has selected: the `Makefile` reads its path from `~/Library/Application Support/Garmin/ConnectIQ/current-sdk.cfg` and never pins a version. Elsewhere, `SDK_BIN=<sdk>/bin` is given on the command line.
- **The developer key** is never in the repository: the `Makefile`'s default is `garmin-keys/developer_key` beside the main checkout (found through git, so it holds in a work tree too), and `DEV_KEY=` overrides it. CI signs with a throwaway key made for the run.
- **Targets:** `build` (one product, `DEVICE=`), `sim` (start the simulator), `run` (build and run in it), `test` (the unit tests in the simulator), `sideload` (onto a watch plugged in over USB), `export` (the store bundle, every product, `monkeyc -e`), `clean`, `help`, `check-help`. The products are those of #8.
- **The watch app's files** (#16), in `watch/app/`: `manifest.xml`; `monkey.jungle` (strict typing, `project.typecheck = 3`, and `base.sourcePath = source`), followed by one of two: `phone.jungle` in every build but the unit tests', `test.jungle` in the unit tests' build (`monkey.jungle` alone does not build: a build outside `make`, or an editor's, names `monkey.jungle;phone.jungle`); `source/`, with the tests in `source/tests/`; `resources/`; `tools/` (`sim.sh`, `sideload.sh`, `make-help.py`, copied from the owner's MIT faces); `design/launcher-icon.svg`, the placeholder icon's source. `make help` lists every target and variable.
- **The version on the watch:** every `make build`, `test` and `export` first writes the manifest's `version` and the commit (seven hex digits, `-dirty` for uncommitted work) into `watch/app/resources-stamp/strings/stamp.xml`, gitignored, whose strings replace the `Unknown` fallbacks in `resources/strings`. A build without git takes `APP_COMMIT=` on the command line. The stamp stays until `make clean`, so a build outside `make` shows the last `make` build's version and commit, whatever its own code: `make clean` first. The home screen shows the version; with the *Debug info* setting on, the commit too.
- **The backend's address** is stamped beside them, as the string `Backend`: `BACKEND_URL`, `https://jazda.app` by default, which the app appends each endpoint's path to. A build for a backend run elsewhere names it, `http(s)://host[:port]` with no path, anything else refused: `make run BACKEND_URL=http://127.0.0.1:8787` for `npm run dev` in `backend/`, with the simulator's *Settings > Use Device HTTPS Requirements* off. A watch reaches it through the phone, which needs `https`; a sideload gets no settings, so its address is the build's. `make export` takes `https` only. As with the version, a build outside `make` keeps the last `make` build's address until `make clean`.
- **Settings:** each one is a property in `resources/properties/properties.xml`, on the phone's screen in `resources/settings/settings.xml`, and in the app's own menu on the watch, opened with MENU (a long press of UP on the epix 2 Pro), since a sideload gets no settings from the phone. A device app offers its settings itself: the SDK calls `getSettingsView` only for watch faces and data fields, though the app gives it too. The one setting so far is *Debug info*, off by default.
- **The unit tests' build leaves out the phone link.** The test runner starts the app around every test, and a transmit or a repeating timer started there hangs the simulator. So the phone link's functions are written twice, `(:phone)` and a `(:nophone)` twin that does nothing; `phone.jungle` excludes the twins from every build but the unit tests', `test.jungle` the real ones from `make test`'s. A test checks that the unit tests' build has the twins. What the link decides (what to send, when, and what an answer means) is `source/Session.mc`, which has no timer or request of its own, so the tests drive it with made-up answers and the fixtures; `source/Fetcher.mc`, `(:phone)`, holds the one timer and sends the requests.
- **Locally, the desktop simulator runs the owner's watch only**, `epix2pro47mm`, `make test`'s default: it takes the screen's focus each time it loads a device. The other products are built with `make build DEVICE=<product>`, and their tests run in the tester image, in CI or under Docker.
- **The contract's fixtures in the watch's tests:** `make test` copies `contract/fixtures/*.json` into `watch/app/resources-fixtures/`, gitignored, with a `jsonData` resource for each, named after its file with every character but a letter, a digit or `_` made `_` (`no-live-data.json` is `Rez.JsonData.no_live_data`), and `test.jungle` adds the directory; `FIXTURES=` names another directory. A test checks that the three fixtures there now are in the build and are timelines at the top, by name: a fixture added later is compiled in, and checked once a test names it. `TripTest` and `SessionTest` read them with the code that reads a fetched timeline ([`watch-app.md`](watch-app.md)).
- **`make sideload`** reads the product off the watch over MTP (`brew install libmtp`), installs a release build (`-r`), and creates the empty device log `GARMIN/Apps/LOGS/Jazda.TXT` when it is not there: without it a sideloaded app's `System.println` lines are lost.
- **The tester image**, the owner's Connect IQ image with the simulator and the device definitions, runs the watch jobs in CI under a virtual display. It is pinned by digest and private: its package grants this repository read access. The same image runs on macOS under Docker, to reproduce a CI failure.
- **The signed store bundle**, signed with the real developer key, is built outside CI's pushes and pull requests; whether by the owner or by a release workflow on the tag is decided with the first store upload (#56). CI's `make export`, signed with its throwaway key, only proves the bundle builds.

### The npm tiers

- **Node.js** is the LTS release named in the root `.nvmrc` (26 at first), which both tiers and CI use. Each tier has its own `package.json` and lockfile; CI installs with `npm ci`.
- **Scripts**, the same in both: `build` (type-check and bundle), `test`, `dev` (a local server), `lint`; the backend adds `deploy`, `types`, `fixtures` and `live-search`. Tools such as Wrangler are each tier's development dependencies, run through these scripts, never installed globally.
- **The backend** runs in a local Workers runtime, not plain Node.js, for `dev` and for its tests. No test needs the open data API key: tests run on recorded sample responses, every call to OJP is answered by the test itself, and `vitest.config.ts` binds a fake key that wins over any `.dev.vars` or environment variable (a test checks it). The key is the Worker secret `OJP_API_KEY` (#15), named in `wrangler.jsonc`'s `secrets.required` so `wrangler types` types it; the tests and `wrangler dev` warn that it is missing, which is expected. A local run against live data reads it from a file outside the checkout (*The live check*, below); `backend/.gitignore` lists `.dev.vars` and `.env` from the first commit all the same.
- **The backend's toolchain**, every development dependency pinned to an exact version in `backend/package.json`:
  - Wrangler for `dev`, `deploy` and the bundle; `build` bundles with `wrangler deploy --dry-run --outdir dist`, which needs no account.
  - Vitest with `@cloudflare/vitest-plugin`, which runs the tests inside the local Workers runtime (workerd), configured from `wrangler.jsonc`.
  - TypeScript in strict mode, type-checked by `build`. The Worker's and the runtime's types are generated into `worker-configuration.d.ts` by `npm run types` (`wrangler types`); the file is not committed, and `build` and `lint` generate it first.
  - ESLint with `typescript-eslint`'s strict type-checked rules for `lint`. TypeScript stays on 6.0 until `typescript-eslint` supports 7.
- **The contract fixtures in the backend's tests** are read when the tests are bundled (`backend/test/fixtures.ts`), since the Workers runtime has no file system, and so are the recorded OJP answers they come from (`backend/test/recorded-files.ts`).
- **Recorded OJP answers**, `backend/test/recorded/`: for each fixture, `<name>.xml`, an OJP 2.0 `TripDelivery` with the chosen trip and another, and `<name>.case.json`, what the backend knows beside it (the chosen `TripResult`, `tripId`, `rev`, the user's pace, each transfer's `heldPct`); `location/` holds a `LocationInformationRequest` answer for the stop search, and `refine/` a `TripRefineRequest` answer for the transfer trip, as the trip monitor's refresh gets it. They are written by hand in the shape of the platform's answers (the OJP 2.0 XSD, `github.com/VDVde/OJP`, and the platform's published examples), with invented stops, references, lines and times, and validate against that XSD (`xmllint --noout --schema OJP.xsd <file>` in a clone of it), as do the requests the backend sends. A live answer, once there is a key, may replace one only after it is edited into a sample the same way: invented names, references and times, no one's real trip. The tests that store trips use the recordings moved from 2026-03-12 to 2037-03-12 (`backend/test/ojp.ts`): workerd runs a Durable Object's alarm on its real clock, whatever a test's fake one says, so an alarm set from a trip's times in the past would fire by itself; in 2037 they lie in the future and run only when a test runs them (`runDurableObjectAlarm`). The tests compact each recording into its fixture (`test/compact.test.ts`); `npm run fixtures` rewrites the fixtures from them, `npm run fixtures -- --check` fails when one would change. The scripts in `backend/scripts/` run in Node.js through `tsx`.
- **The XML parser** is saxes, pinned, a strict streaming parser in plain JavaScript with one dependency, which runs in workerd and in Node.js alike. The Worker feeds it the answer a chunk at a time, keeps only the elements it reads (`backend/src/xml.ts`), refuses an answer over 4 MB, and refuses any DTD entity. The Workers Free plan allows 10 ms of CPU a request (#13; [`architecture.md`](architecture.md), *Running on Cloudflare*): on the Mac, saxes reads a 74 KB trip answer from the platform's published recordings (not `backend/test/recorded/`) in 0.35 ms and a 244 KB one in 1.1 ms (3.5 ms for the first, cold), as fast as `txml` and two to seven times faster than `fast-xml-parser`, and unlike `txml` it checks that the XML is well formed and reads a stream.
- **The live check**, `npm run live-search -- "<from>" "<to>" [<ISO 8601 time>]` in `backend/`: one stop search for each name and one trip search between the best matches, against the real OJP 2.0 API, printing the connections and the first one's timeline as JSON, which `npm run check-contract -- <file>` in `tools/` then checks. It reads the key from `~/.config/jazda/ojp-api-key`, or the file `JAZDA_OJP_KEY_FILE` names: one line, `chmod 600`, outside the checkout (a file inside the repository is refused). Its requests say `jazda_test` as their requestor, the Worker's `jazda_prod`. Its output is live timetable data: keep it outside the repository, or in `.dev/scratchpad/`. It needs the key (#15); the tests never do.
- **`backend/wrangler.jsonc` holds no account id, route or secret**: those are #15's, and `npm run deploy` stays the owner's local command. `GET /api/health` answers with the status and the version and nothing else; the other endpoints are in [`api.md`](api.md). The Durable Objects (`User`, `Pairings`, `Trip`, `Budget`) are declared in `wrangler.jsonc` with their SQLite migrations; the local runtime and the tests run them without an account.
- **The web app** talks only to the backend; its framework is #18's choice.

### In CI

One workflow, [`.github/workflows/ci.yml`](../.github/workflows/ci.yml), runs on every push to `main` and to a `dev-*` release branch and on every pull request; a newer push to the same branch or pull request cancels the run it supersedes. It holds no secret: no API key, no Cloudflare credentials, no developer key. Its token reads the repository, and the watch jobs' token also pulls the tester image.

| Job | Runs on | What |
|:--|:--|:--|
| `changes` | Linux runner | whether a pull request changes more than documentation (below) |
| `contract` | Linux runner, Node.js of `.nvmrc` | `npm ci` and `npm run check-contract` in `tools/` |
| `version` | Linux runner | `tools/test-check-version.sh`, then `tools/check-version.sh` |
| `backend` | Linux runner, Node.js of `.nvmrc` | `npm ci`, `npm run lint`, `npm run build`, `npm test` in `backend/`; Wrangler's banner and metrics off, nothing deployed |
| `watch-app products` | Linux runner | reads the products from `watch/app/manifest.xml`, the one list of them, for the two jobs below |
| `watch-app` | Linux, in the tester image | `make check-help`; `make build` for every product of the manifest, one after another; `make export`, checking that it stamps the version and a clean commit |
| `watch-app tests (<product>)` | Linux, in the tester image, under a virtual display | `make test`, one job per product of the manifest; the fenix 7X joins with it ([`decisions.md`](decisions.md), 2026-12-18) |
| not in CI | | the simulator's window, sideloading, the signed store bundle, the backend's deploy and its Cloudflare credentials, anything that needs the API key |

- **Documentation alone**: a pull request whose every changed file is under `docs/` or a `*.md` at the top runs `contract` and `version` only, since its code is the base's, which the push that moved the base built and tested; `contract` still runs, as it reads `docs/trip-timeline.md`. A push to `main` or `dev-*` runs everything. An empty diff counts as code.
- **A later tier joins with its scaffold**, in its own pull request: the web app (#18) by adding `web` to the npm tiers' matrix, which runs the same four commands in `web/`; the watch face by the watch-app jobs again for `watch/face`; the Android app by a job running `./gradlew assembleDebug` and `./gradlew test` on the runner.
- **The tester image** is pinned by digest, the tag in a comment beside it; the watch jobs pin the same one and are bumped together. It carries every tool the jobs use, so they install nothing: each checks that its tools are there and names a missing one. The image is a private package, so the repository needs read access to it, granted once in the package's settings (*Manage Actions access*); without it the pull fails with `403 Forbidden`.
- **A fork's pull request** runs the jobs on the runner only: it cannot pull the private image, so the watch jobs are skipped for it.
- **Actions** are pinned to commit SHAs, the release in a comment beside each.
