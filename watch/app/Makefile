# The watch app's build (#16): build, sim, run, test, sideload, export, clean and help, run from
# watch/app (docs/development.md, The watch tiers). Adapted from the owner's faces (MIT): Heartrate
# Time's and Matrix Time's for the SDK path, the key, the stamp and the help, Ferrata Time's for a
# device app's phone link and its test build.
#
# CIQ_HOME and SDK_BIN are macOS defaults read from the SDK manager's own pointer, so they follow
# whichever SDK is selected there and no version is written down here; elsewhere (CI, Linux), or
# for a pinned SDK, pass SDK_BIN=/path/to/sdk/bin.
## The SDK manager's directory: SDK_BIN's default, and the devices sideload knows
CIQ_HOME ?= $(HOME)/Library/Application Support/Garmin/ConnectIQ
# Trailing slashes are stripped in the shell: the file's format is not guaranteed, and make's own
# text functions split on whitespace, which the macOS path contains (playbook, reference/build.md).
## The Connect IQ SDK's bin directory, for every target that runs the SDK locally
SDK_BIN  ?= $(shell sed -e 's:/*$$::' "$(CIQ_HOME)/current-sdk.cfg" 2>/dev/null)/bin
# The repository's root, two levels up: git and the default key are found from it. Through the
# shell, not make's abspath, which splits a path at its spaces.
ROOT := $(shell cd ../.. && pwd)
# garmin-keys/developer_key beside the main checkout, never in it: resolved through git's common
# directory, which is the main checkout's .git from any work tree, where a plain ../ would point
# inside the repository (playbook, reference/build.md). Without git, beside ROOT.
MAIN_CHECKOUT := $(shell d=$$(git -C "$(ROOT)" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) && dirname "$$d")
## The developer key every local build signs with
DEV_KEY  ?= $(or $(MAIN_CHECKOUT),$(ROOT))/../garmin-keys/developer_key
# zsh leaves the ~ of DEV_KEY=~/... unexpanded, and the path is quoted below, so expand it here:
# a leading ~/ only, anchored by a marker put in front, with subst, which unlike patsubst keeps a
# run of spaces in the path as it is.
KEY := $(subst @@KEY@@,,$(subst @@KEY@@~/,$(HOME)/,@@KEY@@$(DEV_KEY)))
## The product to build for, one of manifest.xml's
DEVICE   ?= epix2pro47mm

APP      := Jazda
MANIFEST := manifest.xml
OUTPUT   := $(APP).prg
# The phone link (source/Link.mc) is in every build but the unit tests', whose runner starts the app
# around every test: phone.jungle, last, keeps it; test.jungle, in its place for make test, leaves it
# out (playbook, reference/testing.md).
JUNGLE      := monkey.jungle;phone.jungle
TEST_JUNGLE := monkey.jungle;test.jungle
TEST_OUTPUT := test_build.prg
TEST_LOG    := test_build.log
# The device log of a sideloaded build, GARMIN/Apps/LOGS/Jazda.TXT: the watch writes the app's
# System.println lines there only if the file is already there, so make sideload creates it, empty,
# when it is not (tools/sideload.sh log).
DEVICE_LOG := $(APP).TXT
# Held in a variable so that make -n does not run the sub-make.
SUBMAKE := $(MAKE)

# The manifest's version: MAJOR.MINOR.PATCH from exactly one <iq:application> start tag, or nothing,
# which the stamp and export refuse. override, so the manifest stays the one record of it in this
# tier (docs/development.md, One version), and recipes can splice it into the shell: it is only ever
# digits and dots, or empty. Recursive, so the manifest is read only when a recipe asks.
override APP_VERSION = $(shell tr '\n\r\t' '   ' < "$(MANIFEST)" \
  | grep -oE '<iq:application[[:space:]][^>]*>' \
  | awk '{ tag = $$0 } END { if (NR == 1) print tag }' \
  | sed -nE 's/.*[[:space:]]version="((0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*))".*/\1/p')

# The trip timeline's sample fixtures (contract/README.md), which the unit tests read: a test build
# cannot open files, so make test copies each into resources-fixtures/, gitignored, with a jsonData
# resource for it, whose id is the file's name with every character but a letter, a digit or _ made
# _ (no-live-data.json is Rez.JsonData.no_live_data); test.jungle adds the directory. Written into
# resources-fixtures.tmp/ and moved into place, as the stamp is.
## The contract's sample timelines, compiled into the unit tests' build
FIXTURES ?= $(ROOT)/contract/fixtures
define fixtures
@set -- "$(FIXTURES)"/*.json; test -f "$$1" || { echo "No contract fixtures, *.json, in \"$(FIXTURES)\"."; \
  echo "Pass their directory:  make $@ FIXTURES=/path/to/contract/fixtures"; exit 1; }; \
  rm -rf resources-fixtures.tmp && mkdir -p resources-fixtures.tmp/jsonData || exit 1; \
  { echo '<!-- Written by make test; see FIXTURES in the Makefile. -->'; echo '<resources>'; \
    for f in "$$@"; do name=$$(basename "$$f"); id=$$(printf '%s' "$${name%.json}" | tr -c 'A-Za-z0-9_' '_'); \
      case $$id in [0-9]*) id=_$$id ;; esac; \
      cp "$$f" "resources-fixtures.tmp/jsonData/$$name" || exit 1; \
      printf '    <jsonData id="%s" filename="jsonData/%s"/>\n' "$$id" "$$name"; done; \
    echo '</resources>'; } > resources-fixtures.tmp/fixtures.xml && \
  rm -rf resources-fixtures && mv resources-fixtures.tmp resources-fixtures
endef

## The directory export writes the bundle to
EXPORT_DIR ?= export
# monkeyc names the .prg files inside a bundle after the bundle, so it is built as <app>.iq in a
# stage and renamed after, keeping the inner names <app>.prg (wkusnierczyk/garmin-matrix-time#221).
EXPORT       = $(EXPORT_DIR)/$(APP)-$(APP_VERSION).iq
EXPORT_STAGE = $(EXPORT_DIR)/.stage

# The home screen shows the version on the watch, and with debug information on, the commit it was
# built from; an app cannot read either for itself (docs/development.md, One version). So every build
# first writes both into a string resource, STAMP, which monkey.jungle puts after resources, so that
# its AppVersion and AppCommit replace the Unknown fallbacks in resources/strings (and its Backend,
# BACKEND_URL below, the default there). As Heartrate Time's
# and Matrix Time's (playbook, reference/settings.md, An About entry).
#
# The commit is the first seven hex digits of HEAD, with -dirty when the tree differs from it (a
# tracked file changed, or a new one git does not ignore), so a build of uncommitted work cannot pass
# for the commit. safe.directory because CI's container jobs run as another user than the one owning
# the checkout. Without git it is empty, and the build fails: pass APP_COMMIT=. Recipes read it from
# their environment, as "$$APP_COMMIT", and check its shape with case, so a quote or a second line is
# refused rather than run. The stamp is written to a temporary file and renamed into place, so two
# recipes in parallel never let monkeyc read a half-written one.
STAMP_DIR := resources-stamp
STAMP     := $(STAMP_DIR)/strings/stamp.xml
GIT       := git -C "$(ROOT)" -c safe.directory="$(ROOT)"
APP_COMMIT := $(shell commit=$$($(GIT) rev-parse HEAD 2>/dev/null | cut -c1-7); \
  test -z "$$commit" || { test -z "$$($(GIT) status --porcelain 2>/dev/null)" && echo "$$commit" || \
  echo "$$commit-dirty"; })
export APP_COMMIT
# Seven lower-case hex digits, spelt out: a range such as [a-f] matches capitals too in some
# locales, macOS's among them.
HEXDIGIT := [0123456789abcdef]
HEX := $(HEXDIGIT)$(HEXDIGIT)$(HEXDIGIT)$(HEXDIGIT)$(HEXDIGIT)$(HEXDIGIT)$(HEXDIGIT)

# The backend the build talks to (docs/api.md), stamped beside the version as the string Backend, to
# which the app appends each endpoint's path. The default is the production address; a build for a
# backend run elsewhere names it, as make run BACKEND_URL=http://127.0.0.1:8787 for npm run dev in
# backend/ (the simulator then needs Settings > Use Device HTTPS Requirements off; a watch, through the
# phone, needs https). Read from the environment by the recipe, as APP_COMMIT is, and checked for its
# shape, a scheme and a host with a port or not, on one line, so nothing else reaches the stamp.
## The backend's address the build talks to: http(s)://host[:port], no path
BACKEND_URL ?= https://jazda.app
export BACKEND_URL
BACKEND_SHAPE := https?://[A-Za-z0-9.-]+(:[0-9]+)?
define stamp
@test -n "$(APP_VERSION)" || { echo "No MAJOR.MINOR.PATCH application version found in $(MANIFEST)."; exit 1; }
@test -n "$$APP_COMMIT" || { echo "No git commit to stamp into the build: build from a git checkout, or pass APP_COMMIT=."; exit 1; }
@case "$$APP_COMMIT" in $(HEX) | $(HEX)-dirty) ;; *) \
  printf 'APP_COMMIT must be seven hex digits, with -dirty or not, not "%s".\n' "$$APP_COMMIT"; exit 1 ;; esac
@printf '%s' "$$BACKEND_URL" | LC_ALL=C grep -Eqx '$(BACKEND_SHAPE)' && \
  test "$$(printf '%s' "$$BACKEND_URL" | wc -l)" -eq 0 || { \
  printf 'BACKEND_URL must be http(s)://host[:port], with no path, not "%s".\n' "$$BACKEND_URL"; exit 1; }
@mkdir -p $(dir $(STAMP)) && printf '%s\n' \
  '<!-- Written by make before every build; see STAMP in the Makefile. -->' \
  '<resources>' \
  '    <string id="AppVersion">$(APP_VERSION)</string>' \
  "    <string id=\"AppCommit\">$$APP_COMMIT</string>" \
  "    <string id=\"Backend\">$$BACKEND_URL</string>" \
  '</resources>' > $(STAMP).$$$$ && mv -f $(STAMP).$$$$ $(STAMP)
endef

# make sideload does not give up on a watch that is slow to show up: a watch just plugged in can
# take tens of seconds to offer MTP (tools/sideload.sh).
## Seconds sideload waits for a watch to appear
WAIT    ?= 300
## Seconds between sideload's looks for a watch
EVERY   ?= 5
## Attempts at detecting the watch, installing, and creating its device log
TRIES   ?= 6
## Seconds before the second attempt, doubled each time
BACKOFF ?= 5

MONKEYC   = "$(SDK_BIN)/monkeyc"
MONKEYDO  = "$(SDK_BIN)/monkeydo"
CONNECTIQ = "$(SDK_BIN)/connectiq"

# Fail with a readable message rather than "No such file or directory". Checked in the recipes, not
# at parse time, so clean, help and check-help work on a machine without an SDK.
define require_sdk
@test -x "$(SDK_BIN)/monkeyc" || { \
  echo "Connect IQ SDK not found at \"$(SDK_BIN)\"."; \
  test "$(origin SDK_BIN)" != file || echo "SDK_BIN is read from \"$(CIQ_HOME)/current-sdk.cfg\"."; \
  echo "Open the SDK manager and select an SDK, or override:"; \
  echo "  make $@ SDK_BIN=/path/to/sdk/bin"; \
  exit 1; }
endef

# Stops before monkeyc does, which answers a missing key with "Unable to load private key" and its
# whole usage text.
define require_key
@test -f "$(KEY)" || { \
  echo "No developer key at \"$(KEY)\"."; \
  echo "Pass its path:  make $@ DEV_KEY=/path/to/developer_key"; \
  exit 1; }
endef

# -w: warn, -y: private key, -d: device, -f: jungle files, -o: output. export packages every
# product in the manifest (-e, no -d) and strips debug information (-r).
BUILD_FLAGS  := -w -y "$(KEY)" -d $(DEVICE) -f "$(JUNGLE)"
# Empty for build and run; sideload sets -r: a release build, without the debug information a debug
# build keeps in the app's memory. Its .prg.debug.xml beside it maps a crash's pc only until the next
# build writes over it: keep a copy of both when a sideloaded build is worn to collect data.
RELEASE_FLAG :=
TEST_FLAGS   := -w -y "$(KEY)" -d $(DEVICE) -f "$(TEST_JUNGLE)" --unit-test
EXPORT_FLAGS := -e -r -w -y "$(KEY)" -f "$(JUNGLE)"

.PHONY: all build sim run test sideload export clean help check-help

## The default: build [DEVICE DEV_KEY]
all: build

## Build the .prg for DEVICE [DEVICE DEV_KEY]
build:
	$(require_sdk)
	$(require_key)
	$(stamp)
	@echo "Building $(APP) for $(DEVICE)..."
	@$(MONKEYC) $(BUILD_FLAGS) $(RELEASE_FLAG) -o $(OUTPUT)
	@echo "Build complete: $(OUTPUT)"

# The simulator listens on the first free port from 1234 up, so tools/sim.sh looks on 1234 to 1238,
# and monkeydo looks there by itself. The simulator is shared with other sessions: one that answers
# is used, whoever started it; one is started only when none answers; none is ever stopped here.
## Start the simulator unless one answers on ports 1234 to 1238
sim:
	$(require_sdk)
	@tools/sim.sh start $(CONNECTIQ)

## Build and load into the simulator (stays attached; Ctrl-C to stop) [DEVICE DEV_KEY]
run: build sim
	@$(MONKEYDO) $(OUTPUT) $(DEVICE)

# monkeydo exits 1 whether the suite passes or fails, so its status carries nothing: the summary
# line in the first column, "PASSED (passed=N, ...)", is the signal (playbook, reference/testing.md).
# The output streams through tee into TEST_LOG, which the gate reads, so each test's line shows as it
# starts. A run that prints nothing (no (:test) functions, or no simulator) fails too. The simulator
# is started after the test build, so a build that fails does not open it. Only one monkeydo session
# at a time: a second one hangs.
## Run the unit tests (source/tests/) in the simulator, with the contract's fixtures [DEVICE DEV_KEY FIXTURES]
test:
	$(require_sdk)
	$(require_key)
	$(stamp)
	$(fixtures)
	@echo "Building the unit tests for $(DEVICE)..."
	@$(MONKEYC) $(TEST_FLAGS) -o $(TEST_OUTPUT)
	@$(SUBMAKE) --no-print-directory sim
	@echo "Running the unit tests in the simulator..."
	@$(MONKEYDO) $(TEST_OUTPUT) $(DEVICE) -t 2>&1 | tee $(TEST_LOG); \
	  test -s $(TEST_LOG) || { \
	    echo "No tests ran: the build has no (:test) functions, or the simulator did not answer."; exit 1; }; \
	  grep -qE '^PASSED \(' $(TEST_LOG) || { echo "Unit tests did not report PASSED."; exit 1; }

# The device is read off the watch, because a .prg built for another product installs without
# complaint and fails only when the watch runs it. An explicit DEVICE (command line or environment,
# which "origin" tells from this file's default) is honoured, as in Heartrate Time:
#   - the watch is identified: DEVICE must be that product, or the run is refused;
#   - the watch answers but cannot be identified (detect exits 1): the build is for DEVICE;
#   - no watch answers (exit 2): retried, then fatal whatever DEVICE says;
#   - without DEVICE, a watch that answers but cannot be identified (exit 1) is fatal at once, with
#     detect's own message: a retry cannot change it.
# Then the device log, GARMIN/Apps/LOGS/Jazda.TXT, is created empty if it is not there; one that is
# there is left as it is. Retried only when no watch answered.
## Build for the connected watch as a release build (-r), copy it over USB, and create its device log if absent (MTP; brew install libmtp) [DEVICE DEV_KEY WAIT EVERY TRIES BACKOFF CIQ_HOME]
sideload:
	$(require_sdk)
	$(require_key)
	@tools/sideload.sh wait "$(WAIT)" "$(EVERY)" || exit 1
	@n=1; gap=$(BACKOFF); asked=; test "$(origin DEVICE)" = file || asked="$(DEVICE)"; \
	while :; do \
	  watch=$$(CIQ_HOME="$(CIQ_HOME)" tools/sideload.sh detect) && rc=0 || rc=$$?; \
	  test $$rc -ne 0 || break; \
	  if [ $$rc -ne 2 ] && [ -n "$$asked" ]; then watch=; break; fi; \
	  test $$rc -eq 2 || exit 1; \
	  test $$n -lt $(TRIES) || { echo "The watch did not answer after $(TRIES) attempts."; exit 1; }; \
	  echo "Detect attempt $$n of $(TRIES) failed; trying again in $${gap}s."; \
	  sleep $$gap; n=$$((n+1)); gap=$$((gap*2)); \
	done; \
	if [ -z "$$watch" ]; then \
	  watch=$$asked; \
	  echo "Building for DEVICE=$$watch as asked; the watch could not confirm it."; \
	elif [ -n "$$asked" ] && [ "$$watch" != "$$asked" ]; then \
	  echo "DEVICE=$$asked was asked for, but the watch is a $$watch."; \
	  echo "A .prg built for another product fails on the watch, not at install time,"; \
	  echo "so this is refused. Drop DEVICE to build for the watch."; \
	  exit 1; \
	else \
	  echo "Watch detected: $$watch"; \
	fi; \
	grep -q '<iq:product id="'"$$watch"'"/>' $(MANIFEST) || { echo "$(MANIFEST) does not list $$watch."; exit 1; }; \
	$(SUBMAKE) --no-print-directory build DEVICE=$$watch RELEASE_FLAG=-r || exit 1; \
	n=1; gap=$(BACKOFF); \
	until tools/sideload.sh install $(OUTPUT); do \
	  test $$n -lt $(TRIES) || { echo "Install failed after $(TRIES) attempts."; exit 1; }; \
	  echo "Install attempt $$n of $(TRIES) failed; trying again in $${gap}s."; \
	  sleep $$gap; n=$$((n+1)); gap=$$((gap*2)); \
	done; \
	n=1; gap=$(BACKOFF); \
	while :; do \
	  tools/sideload.sh log "$(DEVICE_LOG)" && rc=0 || rc=$$?; \
	  test $$rc -ne 0 || break; \
	  test $$rc -eq 2 || { echo "$(OUTPUT) is installed, but its device log was not created (above)."; exit 1; }; \
	  test $$n -lt $(TRIES) || { \
	    echo "$(OUTPUT) is installed, but the watch did not answer the device log step after $(TRIES) attempts."; exit 1; }; \
	  echo "Device log attempt $$n of $(TRIES) found no watch; trying again in $${gap}s."; \
	  sleep $$gap; n=$$((n+1)); gap=$$((gap*2)); \
	done

# The store bundle, every product in the manifest, signed with DEV_KEY: the store's identity for the
# app when it is the real key, a proof that the bundle builds when it is CI's throwaway one
# (docs/development.md). Named by the manifest's version: export/Jazda-0.0.0.iq.
## Build the signed .iq store bundle, every product in the manifest [DEV_KEY EXPORT_DIR]
export:
	@test -n "$(APP_VERSION)" || { echo "No MAJOR.MINOR.PATCH application version found in $(MANIFEST)."; exit 1; }
	@case "$$BACKEND_URL" in https://*) ;; *) \
	  printf 'The store bundle talks to its backend through the phone, over https only, not "%s".\n' "$$BACKEND_URL"; exit 1 ;; esac
	$(require_sdk)
	$(require_key)
	$(stamp)
	@rm -f "$(EXPORT)"
	@echo "Exporting $(EXPORT) for every product in $(MANIFEST)..."
	@rm -rf "$(EXPORT_STAGE)" && mkdir -p "$(EXPORT_STAGE)"
	@$(MONKEYC) $(EXPORT_FLAGS) -o "$(EXPORT_STAGE)/$(APP).iq"
	@mv "$(EXPORT_STAGE)/$(APP).iq" "$(EXPORT)" && rm -rf "$(EXPORT_STAGE)"
	@echo "Export complete: $(EXPORT)"

# export/, the default EXPORT_DIR, goes; a directory given as EXPORT_DIR is the caller's, and is
# left as it is, since clean cannot tell what in it export wrote.
## Remove every build output, the default export/ included
clean:
	@rm -Rf $(APP).prg $(APP)-settings.json $(APP).prg.debug.xml test_build* gen/ internal-mir/ external-mir/ \
	  export/ $(STAMP_DIR)/ resources-fixtures/ resources-fixtures.tmp/
	@echo "Clean complete."

# The help is the "## " line above each target and ?= variable; tools/make-help.py (as in Matrix
# Time) reads them out, with the values make passes in. Needs no SDK.
## List the targets and the variables
help:
	@python3 tools/make-help.py Makefile \
	  $(foreach v,$(shell python3 tools/make-help.py Makefile --variables),'$(v)=$(subst ','\'',$($(v)))')
	@test -x "$(SDK_BIN)/monkeyc" || echo "No Connect IQ SDK at SDK_BIN: the targets that run the SDK locally need one."

# Fails on a target in .PHONY, or a ?= variable, with no "## " line above it.
## Check that every target and variable has help
check-help:
	@echo "Checking the help..."
	@python3 tools/make-help.py Makefile --check
