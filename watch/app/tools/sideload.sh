#!/bin/sh
# Copied from Heartrate Time (MIT, the same author). Copy a built .prg onto a USB-connected
# Garmin watch. Driven by "make sideload".
#
# The transport is MTP, not mass storage. macOS does not mount MTP devices as
# volumes, and the epix Pro (Gen 2) does not present itself as anything macOS will
# mount: with the watch attached, /Volumes stays empty and mtp-detect reports
# "Garmin EPIX Pro ... Device recognized as MTP". So the transfer goes through
# libmtp rather than cp.
#
# Four subcommands. The first two are split apart because the target has to know
# which device to build for before it builds:
#
#   detect            print the Connect IQ device id of the attached watch
#   install <prg>     replace <prg> in GARMIN/Apps, then verify what landed
#   log <name>        make sure GARMIN/Apps/LOGS/<name> exists: create it empty when
#                     it is not there, leave it as it is when it is (wkusnierczyk/garmin-heartrate-time#68)
#   wait <spec> [n]   block until a watch is connected, at most <spec> seconds,
#                     looking every n seconds (default 60)
#
# libmtp's exit statuses carry almost nothing here, so every check below reads
# the output instead: mtp-sendfile exits 0 whether it transferred the file or
# skipped it entirely, mtp-delfile exits 1 for a file that was simply not there,
# and mtp-detect exits 0 with no device attached. Measured with libmtp 1.1.23.

set -eu

# Where Connect IQ apps live on the watch. Over MTP the folder is spelled "Apps",
# not the "APPS" of the mass-storage layout.
APPS=/GARMIN/Apps

# Where a sideloaded app's System.println lines go: GARMIN/Apps/LOGS/<prg name>.TXT, and
# only if that file already exists, which nothing on the watch creates (playbook,
# reference/testing.md). The crash log, CIQ_LOG.YAML, is kept there too.
LOGS=$APPS/LOGS

# The SDK's per-device definitions, used to turn the watch's part number into a
# Connect IQ device id. Same default as the Makefile's CIQ_HOME, which passes its
# own value in.
CIQ_HOME=${CIQ_HOME:-$HOME/Library/Application Support/Garmin/ConnectIQ}

# Exit 1 for "this went wrong", exit 2 for "no watch answered", which includes a
# listing that failed or did not finish. The caller needs to tell those apart: an
# explicit DEVICE is a usable answer to a watch that cannot be identified, and no
# answer at all to a watch that is not there.
die() {
  for line in "$@"; do printf '%s\n' "$line"; done >&2
  exit 1
}

# Once the log step has sent its file, losing the watch is no longer "no watch
# answered": make sideload retries only on exit 2, and a retry that found the file it
# had just sent would report success without the check, or, with a listing that does
# not show it yet, send a second one. So after a send it exits 1, and says why.
AFTER_SEND=

die_no_watch() {
  for line in "$@"; do printf '%s\n' "$line"; done >&2
  if [ -n "$AFTER_SEND" ]; then
    printf '%s\n' "$AFTER_SEND" >&2
    exit 1
  fi
  exit 2
}

# The tool to look for is an argument because the subcommands do not all use the
# same one: the wait loop polls with mtp-detect. They ship in the same package, so
# whichever is asked about answers for libmtp as a whole.
require_libmtp() {
  tool=${1:-mtp-files}
  command -v "$tool" >/dev/null 2>&1 || die \
    "libmtp not found: $tool is not on PATH." \
    "The watch is an MTP device and macOS does not mount it as a volume, so the" \
    "transfer needs a CLI MTP client:" \
    "  brew install libmtp"
}

# Every libmtp tool prefixes its real output with one of these per folder on the
# device -- around 150 lines on a watch -- which buries everything worth reading.
quiet() {
  grep -v 'MTP extended association type' || true
}

# One listing of every file on the watch, reused by both subcommands and left in
# LISTING rather than written to stdout: the check below has to be able to end the
# run, and inside a command substitution "exit" would only end the subshell, which
# left the caller to carry on and report a second, wrong reason for the failure.
#
# mtp-files exits 0 with or without a device, so the listing itself is the signal:
# a watch that answers always has files on it. Its status still counts the other way:
# a listing that failed, or was killed on the timeout, may have printed some records
# before it stopped, and a partial listing must not pass for the watch's files (the
# install deletes and verifies by what it lists).
LISTING=

# Run a command, killed after $1 seconds. A libmtp call can hang for minutes against a
# watch that is on the bus but not yet offering MTP (seen as Garmin 091e:0003 on an epix
# Pro (Gen 2), 2026-11-11): one hung probe used up a whole 300 s wait. macOS has no
# timeout(1); perl's alarm survives the exec. A killed call exits 142 (SIGALRM) and may
# have printed part of its output, so the callers check the status as well as the output.
# Every libmtp call in this script goes through here.
bounded() {
  secs=$1; shift
  perl -e 'alarm shift; exec @ARGV or exit 127' "$secs" "$@"
}

load_listing() {
  # The status is taken before the filter: at the end of a pipe it would be the filter's.
  status=0
  raw=$(bounded 60 mtp-files 2>&1) || status=$?
  LISTING=$(printf '%s\n' "$raw" | quiet)
  if [ "$status" -ge 128 ]; then
    die_no_watch "The watch did not finish listing its files within 60 s (mtp-files was stopped)." \
                 "Reconnect the watch by USB and try again."
  elif [ "$status" -ne 0 ]; then
    die_no_watch "Listing the files on the watch failed (mtp-files exited $status)." \
                 "Reconnect the watch by USB and try again."
  fi
  case $LISTING in
    *"File ID:"*) ;;
    *) die_no_watch "No watch found: libmtp lists no files on a device." \
                    "Connect the watch by USB and try again." ;;
  esac
}

# Resolve a folder path to its object id. mtp-folders prints "<id>\t<indent><name>",
# two spaces per level of nesting, so the path is rebuilt from the indent depth
# rather than assumed. Needed because mtp-files reports a Parent ID but no folder
# names, and scoping a delete to a folder is the whole point of having it.
#
# A second argument "ci" compares regardless of case. The log's lookup uses it: the
# folder is written LOGS here and in the docs, but the watch's own spelling of it has
# not been read off the listing, and the file system there ignores case, so "Logs"
# would be the same folder, not a missing one.
#
# The id is left in FOLDER, for the reason LISTING is: a listing that failed has to end
# the run as "no watch answered", and inside a command substitution it would only end
# the subshell, leaving the caller to report the folder as missing and to advise
# creating one that is there. mtp-folders's status is taken as load_listing takes
# mtp-files's, and a listing with no folder at all is no watch either: an answering
# watch always has GARMIN.
FOLDER=

load_folder() {
  status=0
  raw=$(bounded 60 mtp-folders 2>&1) || status=$?
  if [ "$status" -ge 128 ]; then
    die_no_watch "The watch did not finish listing its folders within 60 s (mtp-folders was stopped)." \
                 "Reconnect the watch by USB and try again."
  elif [ "$status" -ne 0 ]; then
    die_no_watch "Listing the folders on the watch failed (mtp-folders exited $status)." \
                 "Reconnect the watch by USB and try again."
  fi
  folders=$(printf '%s\n' "$raw" | quiet)
  case $folders in
    *"	"*) ;;
    *) die_no_watch "No watch found: libmtp lists no folders on a device." \
                    "Connect the watch by USB and try again." ;;
  esac
  FOLDER=$(printf '%s\n' "$folders" | awk -F'\t' -v want="$1" -v ci="${2:-}" '
    NF < 2 { next }
    {
      name = $2
      depth = match(name, /[^ ]/) - 1
      sub(/^ +/, "", name)
      path[depth] = name
      full = ""
      for (d = 0; d <= depth; d += 2) full = full "/" path[d]
      if (full == want || (ci == "ci" && tolower(full) == tolower(want))) { print $1; exit }
    }')
}

# Object ids of the files named $2 directly inside folder id $1, newest last.
# Filename is read off the rest of the line rather than as a field, so a name
# containing spaces still matches; it precedes Parent ID in each record, so the
# decision waits for the parent. A third argument "ci" matches the name regardless
# of case, as load_folder does.
ids_in_folder() {
  printf '%s\n' "$LISTING" | awk -v parent="$1" -v want="$2" -v ci="${3:-}" '
    /^File ID:/ { id = $3; fname = "" }
    $1 == "Filename:" { fname = $0; sub(/^[ \t]*Filename:[ \t]*/, "", fname) }
    $1 == "Parent" && $2 == "ID:" && $3 == parent &&
      (fname == want || (ci == "ci" && tolower(fname) == tolower(want))) { print id }'
}

# The size of object id $1 in the listing, or nothing if it is not listed.
size_of() {
  printf '%s\n' "$LISTING" | awk -v want="$1" '
    /^File ID:/                                     { found = $3 }
    found == want && $1 == "File" && $2 == "size"   { print $3; exit }'
}

# How long "WAIT=1" waits. A bare 1 is the plain "yes, please wait" spelling
# rather than one second: a one-second wait is indistinguishable from no wait at
# all, so the useful reading of the value is the one taken. Five minutes is long
# enough to go and fetch the watch, and it is still bounded, which is the part
# that matters -- an unbounded poll left in a terminal is a hung build.
WAIT_DEFAULT=300

# Seconds to keep looking for a watch, resolved from the WAIT spec. Held in a
# variable rather than echoed out of a function for the same reason LISTING is:
# resolving can refuse the value, and inside a command substitution "die" would
# end only the subshell.
WAIT_SECONDS=0

# Trim the leading zeros off a digit string, because shell arithmetic reads them
# as octal: untrimmed, WAIT=010 waits 8 seconds while printing "010s", and
# WAIT=08 is not a number at all -- this /bin/sh ends the run with "value too
# great for base (error token is "08")". Both arrive the moment someone writes a
# duration with a zero in front of it, so every digit string that is going to be
# used as a number goes through here first. An all-zero string trims to "0"
# rather than to nothing.
#
# The argument must already be digits only: this trims, it does not validate, and
# a non-digit string comes back unchanged to fail at whatever arithmetic uses it.
# Both callers screen with a *[!0-9]* case first, and tell the user what to type
# instead; a new one has to do the same.
DECIMAL=0

decimal() {
  DECIMAL=$1
  while :; do
    case $DECIMAL in
      0[0-9]*) DECIMAL=${DECIMAL#0} ;;
      *)       break ;;
    esac
  done
}

resolve_wait() {
  case $1 in
    ''|0|no|false|off) WAIT_SECONDS=0 ;;
    1|yes|true|on)     WAIT_SECONDS=$WAIT_DEFAULT ;;
    *[!0-9]*)          die "WAIT=$1 is neither a number of seconds nor a yes/no." \
                           "  make sideload WAIT=1      look for up to ${WAIT_DEFAULT}s" \
                           "  make sideload WAIT=<n>    look for up to <n> seconds" ;;
    *)                 decimal "$1"; WAIT_SECONDS=$DECIMAL ;;
  esac
}

# Is there a watch on the bus? mtp-detect is the cheapest call that answers: it
# reports "No raw devices found." in about 0.2 s, where the listing load_listing
# uses takes some four seconds against the epix Pro, and the loop below can run
# its probe many times over.
#
# That one phrase is the whole test, and anything else counts as a watch. A
# libmtp that fails some other way therefore ends the wait immediately and is
# reported by the detection that follows, rather than being polled at, silently,
# for the whole budget.
watch_present() {
  # Killed on the timeout (status 142, SIGALRM) is "not yet", whatever it printed first.
  out=$(bounded 15 mtp-detect 2>&1) || [ $? -lt 128 ] || return 1
  case $out in
    ''|*"No raw devices found."*) return 1 ;;
    *)                            return 0 ;;
  esac
}

# Block until a watch answers, or until the budget runs out. Every look and the
# time spent so far are printed, so a run left in a terminal says what it is
# doing rather than sitting silent for minutes.
cmd_wait() {
  resolve_wait "$1"
  [ "$WAIT_SECONDS" -gt 0 ] || return 0

  # Trimmed the same way, and only then tested for zero: "00" is not the string
  # "0", so a literal test lets it through, and "sleep 00" turns the loop below
  # into a busy one that probes the USB bus thousands of times a minute.
  given=${2:-60}
  case $given in
    *[!0-9]*) every=0 ;;
    *)        decimal "$given"; every=$DECIMAL ;;
  esac
  [ "$every" -gt 0 ] || die "The polling interval must be a positive number of seconds," \
                            "and EVERY=$given is not."

  require_libmtp mtp-detect

  start=$(date +%s)
  deadline=$((start + WAIT_SECONDS))
  echo "Waiting up to ${WAIT_SECONDS}s for a watch to be connected..."
  while :; do
    if watch_present; then
      echo "Watch connected after $(($(date +%s) - start))s."
      return 0
    fi
    now=$(date +%s)
    [ "$now" -lt "$deadline" ] || break
    # Nap what is left of the budget when that is less than a full interval, so
    # the last look lands on the deadline rather than short of it.
    nap=$every
    [ $((now + nap)) -le "$deadline" ] || nap=$((deadline - now))
    # Said before the nap rather than after it, so each line announces the wait
    # it is about to sit through instead of reporting one that has just ended --
    # which would put a "still waiting" immediately above "Watch connected".
    echo "No watch yet after $((now - start))s of ${WAIT_SECONDS}s; looking again in ${nap}s."
    sleep "$nap"
  done

  die_no_watch "No watch was connected within ${WAIT_SECONDS}s." \
               "Connect the watch by USB and try again, or allow longer:" \
               "  make sideload WAIT=<seconds>"
}

cmd_detect() {
  require_libmtp

  # GarminDevice.xml carries the part number, which is the only identifier on the
  # watch that maps cleanly onto a Connect IQ device id. Its object id is not
  # fixed, so it is looked up by name.
  #
  # The names libmtp itself reports are not usable for this. They come from its own
  # USB device table, which names a hardware family rather than a Connect IQ
  # product, and nothing maps one to the other: a fenix 7X Solar is announced as
  # "Garmin Euduro 2" -- Enduro 2 is a genuine sibling of that family, sharing both
  # the USB product id and the fenix7x device definition, but the spelling is
  # libmtp's own typo. The part number in this file, 006-B3907-00, resolves to
  # fenix7x with no guessing at all.
  load_listing
  id=$(printf '%s\n' "$LISTING" | awk '
    /^File ID:/                                    { found = $3 }
    $1 == "Filename:" && $2 == "GarminDevice.xml"  { print found; exit }')
  [ -n "$id" ] || die \
    "GARMIN/GarminDevice.xml is not on the watch, so the device cannot be identified." \
    "Name the device yourself and the detection is skipped:" \
    "  make sideload DEVICE=<device>"

  # A full template with the X's last: "mktemp -t sideload" works on macOS only, where -t
  # takes a prefix. GNU mktemp wants at least three consecutive X's in the last component.
  tmp=$(mktemp "${TMPDIR:-/tmp}/sideload.XXXXXX") || die "Could not create a temporary file."
  trap 'rm -f "$tmp"' EXIT
  # Bounded like the probes: a watch that goes away after the listing would otherwise hang
  # here for good, and the caller's retries would never be reached. A read that was stopped
  # may have left part of the file, so it is refused rather than parsed.
  status=0
  bounded 60 mtp-getfile "$id" "$tmp" >/dev/null 2>&1 || status=$?
  [ "$status" -lt 128 ] || die "Reading GarminDevice.xml off the watch did not finish within 60 s."
  [ -s "$tmp" ] || die "Could not read GarminDevice.xml off the watch."

  # There is exactly one <Model> element, so the anchor is unambiguous. The plain
  # <PartNumber> is not: the file carries some 140 more of them, belonging to maps
  # and other installed content.
  part=$(sed -n 's|.*<Model><PartNumber>\([^<]*\)</PartNumber>.*|\1|p' "$tmp")
  [ -n "$part" ] || die "GarminDevice.xml has no <Model><PartNumber>."

  # Part numbers are unique across the SDK's device definitions -- 151 of them
  # across the 89 devices installed when this was written, no collisions -- so a
  # plain match over compiler.json names the device without parsing the JSON.
  [ -d "$CIQ_HOME/Devices" ] || die \
    "No device definitions at $CIQ_HOME/Devices, so part number $part cannot be looked up." \
    "Point CIQ_HOME at the SDK manager's directory, the one that holds Devices/:" \
    "  make sideload CIQ_HOME=/path/to/ConnectIQ" \
    "Or name the device yourself, which skips the detection:" \
    "  make sideload DEVICE=<device>"
  matches=$(grep -l -F "$part" "$CIQ_HOME"/Devices/*/compiler.json 2>/dev/null || true)
  count=$(printf '%s' "$matches" | grep -c . || true)
  case $count in
    1) ;;
    0) die "The watch reports part number $part, which matches no device definition in" \
           "  $CIQ_HOME/Devices" \
           "Download that device in the SDK manager. Or name it yourself, which" \
           "skips the detection entirely:" \
           "  make sideload DEVICE=<device>" ;;
    *) die "Part number $part matches more than one device definition:" "$matches" ;;
  esac

  basename "$(dirname "$matches")"
}

cmd_install() {
  prg=$1
  [ -f "$prg" ] || die "No such file: $prg"
  require_libmtp

  base=$(basename "$prg")
  size=$(wc -c < "$prg" | tr -d ' ')

  # The listing is loaded before anything else so that an absent watch is reported
  # as an absent watch, rather than as the missing Apps folder it would otherwise
  # look like a moment later.
  load_listing

  # Everything below is scoped to this one folder. Resolving it first also turns a
  # watch with no Apps folder into a refusal here, before anything is deleted or
  # sent, rather than into the silent skip mtp-sendfile would answer with.
  load_folder "$APPS"
  apps=$FOLDER
  [ -n "$apps" ] || die \
    "$APPS does not exist on the watch, so there is nowhere to install to." \
    "Connect a watch that runs Connect IQ apps."

  # Sending does not overwrite: the watch adds a second object under the same name
  # and leaves the first in place, one more on every transfer, so the old copies go
  # first. They are matched on folder as well as name -- deleting every object that
  # merely shares the basename would reach unrelated files elsewhere on the watch,
  # and a wrongly named build would then destroy one of them.
  #
  # They are deleted by object id rather than by path, because deleting by path
  # resolves the name to whichever handle the device lists first, and that one can
  # be stale -- "Found a bad handle" -- while the file itself stays put. Deleting
  # the oldest id removes the file and every alias of it at once, which is why the
  # rest of the loop is expected to fail and its failures are ignored. What is not
  # ignored is the result: the folder is re-read afterwards, and anything still
  # standing stops the run rather than being papered over with a duplicate.
  old=$(ids_in_folder "$apps" "$base")
  if [ -n "$old" ]; then
    printf '%s\n' "$old" | while read -r id; do
      bounded 60 mtp-delfile -n "$id" >/dev/null 2>&1 || true
    done
    load_listing
    still=$(ids_in_folder "$apps" "$base")
    [ -z "$still" ] || die \
      "Could not remove the copy of $base already on the watch." \
      "Sending now would leave two files of that name. Disconnect the watch," \
      "reconnect it and try again."
  fi

  # mtp-sendfile resolves its destination as an object that already exists, so a
  # full destination path is refused -- "Parent folder could not be found" -- for
  # a file that is not on the watch yet. Naming the folder works instead, and the
  # name on the watch is then the local basename. That refusal exits 0 like every
  # other outcome, so the new object id is what says the transfer happened.
  # Bounded too, generously: a .prg is a few hundred kilobytes and goes over in seconds. A
  # transfer that was stopped prints no new id, and is reported as failed just below.
  out=$(bounded 300 mtp-sendfile "$prg" "$APPS" 2>&1 | quiet)
  newid=$(printf '%s\n' "$out" | sed -n 's/^New file ID: \([0-9][0-9]*\)$/\1/p')
  if [ -z "$newid" ]; then
    printf '%s\n' "$out" >&2
    die "Transfer failed: $base is not on the watch."
  fi

  # Verify rather than trust: read the size back off the watch and compare. A
  # short file means the transfer stopped partway, and a half-written .prg fails
  # on the watch rather than at install time, so it is removed instead of left.
  load_listing
  landed=$(size_of "$newid")
  if [ "$landed" != "$size" ]; then
    bounded 60 mtp-delfile -n "$newid" >/dev/null 2>&1 || true
    die "Transfer of $base was incomplete: $size bytes sent, ${landed:-nothing} on the watch." \
        "The partial copy has been removed. Reconnect the watch and try again."
  fi

  echo "Installed $base ($size bytes) to $APPS."
}

# The device log of a sideloaded app (wkusnierczyk/garmin-heartrate-time#68). The watch writes an app's System.println
# lines to GARMIN/Apps/LOGS/<prg name>.TXT only if that file is already there, and a day
# of measurements once ran without it and logged nothing. So make sideload calls this
# after installing the app (Jazda: every sideload).
#
# A log that is there is left exactly as it is, whatever its size: it holds what the
# build logged so far, and sending would not replace it anyway but add a second object
# of the same name (as for the .prg above). It is looked for regardless of case, so
# that one created by hand as "jazda.txt" is not doubled either. Only when
# there is none is an empty file sent, and then checked: one object of that name in
# the folder, of 0 bytes.
cmd_log() {
  name=$1
  case $name in
    ''|*/*) die "The log's name must be a file name, not \"$name\"." ;;
  esac
  require_libmtp
  load_listing

  load_folder "$LOGS" ci
  logs=$FOLDER
  [ -n "$logs" ] || die \
    "$LOGS does not exist on the watch, so the device log $name cannot be created there." \
    "Create the folder, and an empty $name in it, with an MTP client (OpenMTP, for one)."

  have=$(ids_in_folder "$logs" "$name" ci)
  if [ -n "$have" ]; then
    count=$(printf '%s\n' "$have" | grep -c .)
    first=$(printf '%s\n' "$have" | head -n 1)
    if [ "$count" -eq 1 ]; then
      echo "The device log $LOGS/$name is on the watch already ($(size_of "$first") bytes); left as it is."
    else
      # Not tidied up, and not a failure: the build logs to one of them either way, which
      # one is not known, and deleting the wrong one would lose what it logged.
      # shellcheck disable=SC2086 # split on purpose: the ids, one per line, on one line
      echo "Warning: the device log $LOGS/$name is on the watch $count times (object ids" $have");" \
           "left as they are. Keep one, with an MTP client."
    fi
    return 0
  fi

  # mtp-sendfile names the file on the watch after the local file, and takes the folder
  # as its destination (see cmd_install), so the empty file is made under that name in a
  # directory of its own. A full template, as in cmd_detect.
  dir=$(mktemp -d "${TMPDIR:-/tmp}/sideload.XXXXXX") || die "Could not create a temporary directory."
  trap 'rm -rf "$dir"' EXIT
  : > "$dir/$name"

  # mtp-sendfile resolves the folder's path itself. Should it not find the folder spelled
  # $LOGS where the lookup above found it only regardless of case, it refuses, prints no
  # new id, and that is reported below; nothing is sent elsewhere. From here on every
  # failure is a failure, never "no watch" (AFTER_SEND, above): make sideload does not
  # retry it.
  AFTER_SEND="The empty $name may have been sent before this: look at $LOGS with an MTP client before running again."
  out=$(bounded 60 mtp-sendfile "$dir/$name" "$LOGS" 2>&1 | quiet)
  newid=$(printf '%s\n' "$out" | sed -n 's/^New file ID: \([0-9][0-9]*\)$/\1/p')
  if [ -z "$newid" ]; then
    printf '%s\n' "$out" >&2
    die "Could not create the device log: $LOGS/$name is not on the watch." \
        "Create an empty $name in $LOGS by hand with an MTP client (OpenMTP, for one)."
  fi

  load_listing
  now=$(ids_in_folder "$logs" "$name" ci)
  count=$(printf '%s\n' "$now" | grep -c . || true)
  landed=$(size_of "$newid")
  [ "$count" -eq 1 ] && [ "$landed" = 0 ] || die \
    "The device log was sent, but the watch now lists $count file(s) named $name in $LOGS," \
    "and ${landed:-nothing} bytes under the new object id $newid, where one empty file was meant." \
    "Nothing was deleted: look at $LOGS with an MTP client."

  echo "Created the device log $LOGS/$name, empty: the build's System.println lines go there."
}

case ${1:-} in
  detect)  cmd_detect ;;
  install) [ $# -eq 2 ] || die "usage: $0 install <prg>"; cmd_install "$2" ;;
  log)     [ $# -eq 2 ] || die "usage: $0 log <name>"; cmd_log "$2" ;;
  wait)    [ $# -ge 2 ] && [ $# -le 3 ] || die "usage: $0 wait <spec> [interval]"
           cmd_wait "$2" "${3:-}" ;;
  *)       die "usage: $0 detect | install <prg> | log <name> | wait <spec> [interval]" ;;
esac
