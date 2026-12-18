# Development

How the repository is laid out, how it is versioned, and how each tier builds and tests. The tiers are those of [`architecture.md`](architecture.md), with the companions split into the web app and the Android app; this page says where each lives and what runs it.

## Layout

One public repository holds every tier. Each tier is a directory with its own toolchain and is built from inside it; they share only the timeline contract, the version and, for the npm tiers, the Node.js version.

```text
jazda/
├── VERSION              the one version of the whole repository, MAJOR.MINOR.PATCH
├── CHANGELOG.md         one section per release
├── .nvmrc               the Node.js version of the npm tiers and CI
├── contract/            the trip timeline, shared by every tier (#10)
│   ├── timeline.schema.json
│   └── fixtures/        sample timelines, invented times
├── watch/
│   ├── app/             the watch app: Monkey C, its own manifest, jungle and Makefile
│   └── face/            placeholder: the watch face, not in 0.1.0
├── backend/             the Cloudflare Worker, TypeScript
├── web/                 the web app, TypeScript
├── android/             placeholder: the Android app, not in 0.1.0
├── docs/                the design and this page
└── .github/             CI (#19) and issue templates (#14)
```

- **`contract/`** is the one shared directory: the schema of the trip timeline and the sample timelines (#10). The backend's tests check that what it produces matches them; the watch's tests parse them. A Connect IQ test build cannot read files at run time, so `make test` copies the fixtures into a gitignored, test-only directory inside `watch/app/` and compiles them in; their form there (JSON resources or generated source) is #10's. A change to `contract/` changes both ends in the same pull request, and CI, which runs every tier on every push, tests both.
- **Tier-local test data** stays in the tier: open data responses in `backend/`, edited into samples with invented times and no one's real trips, the watch's own cases in `watch/app/`.
- **`watch/face/`** gets its own manifest, jungle and Makefile, with the same targets as the app's, when the face starts. Code both watch tiers would use is placed when the face starts, not before.
- **`android/`** is built with Gradle when it starts; what it does is #7's.
- No tier imports another's source. The tiers meet at the backend's HTTP interface and the timeline, and on the devices at complications (app to face) and Connect IQ Mobile SDK messages (Android app to watch app).

## One version

The repository has one version, and a release names one state of every tier, the timeline contract included.

- **Where it is written:** `VERSION` at the top, one line, `MAJOR.MINOR.PATCH`. The tag is `v` and that version, on `main`; `CHANGELOG.md` has a section `## MAJOR.MINOR.PATCH -- YYYY-MM-DD` for it.
- **How each tier carries it:** each tier's own version field holds the same string, so that each tier's tools see it; Android's `versionCode` is the one number, computed from it. A check fails CI when a field differs from `VERSION`, or the `versionCode` from its formula (#19).

  | Tier | Field |
  |:--|:--|
  | Watch app, watch face | `version` on `<iq:application>` in the tier's `manifest.xml` |
  | Backend, web app | `version` in the tier's `package.json` |
  | Android app | `versionName` in its Gradle build, and `versionCode` = `MAJOR` × 10000 + `MINOR` × 100 + `PATCH`, so `MINOR` and `PATCH` stay below 100 |

- **Who changes it:** only the release's last pull request, `[DOCS] Release as X.Y.Z`, which sets every field and adds the `CHANGELOG.md` section. Until the first release every version string reads `0.0.0`; the first scaffold to land adds `VERSION`. No field is ever ahead of the tag.
- **The watch's version is a repository record.** Neither the store nor the watch reads the manifest's `version`, and an app has no call that returns its own version: a build that shows it on the watch writes it into a string resource at build time. The store's version is free text typed at upload, and is typed exactly as `VERSION`. If editions come (#6), every edition's manifest carries the one version too.
- **The version names a state; it does not make running tiers match.** The backend is deployed when it is ready, and a watch updates from the store when it does, so tiers of different releases meet in use. The format version inside the timeline (#10) is what lets each end tell which shape it is reading.

## Build and test

Everything runs on macOS, the owner's machine. CI runs on Linux and runs the build and tests of every tier that exists (#19); a placeholder joins CI with its scaffold. Only what needs a screen, a watch, a phone or the API key stays local.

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
- **The developer key** is never in the repository: the `Makefile`'s default points outside the checkout, and `DEV_KEY=` overrides it. CI signs with a throwaway key made for the run.
- **Targets:** `build` (one product, `DEVICE=`), `sim` (start the simulator), `run` (build and run in it), `test` (the unit tests in the simulator), `sideload` (onto a watch plugged in over USB), `export` (the store bundle, every product, `monkeyc -e`), `clean`, `help`. The products are those of #8.
- **In CI** one product of each family is built, and the unit tests run under a virtual display in the owner's Connect IQ tester image (simulator and device definitions included), pinned by digest; the image is private, and its package grants this repository read access. CI also builds the store bundle, so that it never first fails on release day. The same image runs on macOS under Docker, to reproduce a CI failure.

### The npm tiers

- **Node.js** is the LTS release named in the root `.nvmrc`, which both tiers and CI use. Each tier has its own `package.json` and lockfile; CI installs with `npm ci`.
- **Scripts**, the same in both: `build` (type-check and bundle), `test`, `dev` (a local server), `lint`; the backend adds `deploy`. Tools such as Wrangler are each tier's development dependencies, run through these scripts, never installed globally.
- **The backend** runs in a local Workers runtime, not plain Node.js, for `dev` and for its tests. No test needs the open data API key: tests run on recorded sample responses. The key is a Worker secret (#15), and a local run against live data reads it from `backend/.dev.vars`, which is gitignored.
- **The web app** talks only to the backend; its framework is #18's choice.

### In CI

| Runs on | What |
|:--|:--|
| Linux runner | `npm ci`, `npm run lint`, `npm run build`, `npm test` for `backend` and `web`; the version check |
| Linux, in the tester image | `make build` for one product of each watch family; `make test` on the epix 2 Pro and the fenix 7X; `make export` |
| Linux runner, once `android/` exists | `./gradlew assembleDebug`, `./gradlew test` |
| Not in CI | the simulator's window, sideloading, the backend's deploy, anything that needs the API key |
