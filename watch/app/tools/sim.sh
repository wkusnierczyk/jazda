#!/bin/sh
# Copied from Heartrate Time (MIT, the same author). Find the Connect IQ simulator, or start
# one. Driven by make sim, make run and make test.
#
#   start <launcher>   say which port a running simulator answers on, or start one with
#                      <launcher> (the SDK's connectiq) if none does, and wait up to 60 s
#                      for it to answer
#
# The simulator listens on the first free port from 1234 up, not on 1234 itself (playbook,
# reference/testing.md; proved on SDK 9.3.0 in Holmes Pass #23): with 1234 taken it comes up
# on 1235. A probe of 1234 alone then read a running simulator as absent, started a second
# launcher and gave up after 60 s (wkusnierczyk/garmin-heartrate-time#64). So 1234 to 1238 are probed, as Holmes Pass's
# tools/test.sh does. A listener there counts only while a simulator process runs, so that
# another service on one of the ports is not taken for a simulator when none runs.
#
# monkeydo needs no port: it looks for the simulator itself, on the same five ports, and takes
# the first on which the SDK's shell gets an answer from a simulator (SDK 9.3.0,
# monkeybrains.jar, ShellUtils.findSimulatorPort: 1234 to 1238, the first whose shell prints
# "Shell Version"); it has no option to be given one. The port printed here is for the
# reader, and is a heuristic: with a simulator on 1235 and another service on 1234 it would
# say 1234, while monkeydo still finds 1235.
#
# The simulator is shared with other sessions: one that answers is used as it is, whoever
# started it, and this script never stops one. It starts one only when none runs: one that
# runs but does not answer yet is waited for, not launched again.

set -eu

PORTS='1234 1235 1236 1237 1238'

# Where a simulator started here writes what it prints. Not the caller's stdout or stderr:
# on Linux the launcher is the simulator itself, which runs on after this script, and a
# caller capturing either (out=$(make test 2>&1)) would wait for it to exit.
LOG=${TMPDIR:-/tmp}/connectiq-simulator.log

# Both tools decide whether a simulator runs, so a missing one would read as "none
# running" and start a second simulator beside the first. macOS has both; Linux needs
# procps and netcat (playbook, reference/testing.md).
require() {
  for tool in pgrep nc; do
    command -v "$tool" >/dev/null 2>&1 || {
      echo "$tool not found: tools/sim.sh needs pgrep and nc to tell whether a simulator runs." >&2
      echo "On Linux, install procps and netcat (Debian, Ubuntu: procps netcat-openbsd)." >&2
      exit 1; }
  done
}

# The first of PORTS a simulator answers on, printed; status 1 if none.
sim_port() {
  pgrep -x simulator >/dev/null 2>&1 || return 1
  for p in $PORTS; do
    if nc -z 127.0.0.1 "$p" 2>/dev/null; then
      echo "$p"
      return 0
    fi
  done
  return 1
}

cmd_start() {
  launcher=$1
  require
  if port=$(sim_port); then
    echo "Simulator already running, on port $port."
    return 0
  fi
  if pgrep -x simulator >/dev/null 2>&1; then
    # A simulator that runs but answers on no port yet is still starting, perhaps another
    # session's: wait for it rather than launch again, which on macOS brings it to the
    # front and on Linux starts a second one.
    echo "A simulator is running but not answering yet; waiting for it." >&2
  else
    [ -x "$launcher" ] || { echo "Simulator launcher not found at $launcher." >&2; exit 1; }
    # On macOS the launcher is "open -a ConnectIQ.app" and returns at once; on Linux it
    # runs the simulator itself, so it goes to the background either way.
    echo "Starting the simulator; its output goes to $LOG." >&2
    "$launcher" </dev/null >>"$LOG" 2>&1 &
  fi
  n=0
  until port=$(sim_port); do
    n=$((n + 1))
    [ "$n" -lt 60 ] || {
      echo "Simulator did not start: nothing answered on ports $PORTS within 60 s." >&2; exit 1; }
    sleep 1
  done
  echo "Simulator ready, on port $port."
}

case ${1:-} in
  start) [ $# -eq 2 ] || { echo "usage: $0 start <launcher>" >&2; exit 2; }; cmd_start "$2" ;;
  *)     echo "usage: $0 start <launcher>" >&2; exit 2 ;;
esac
