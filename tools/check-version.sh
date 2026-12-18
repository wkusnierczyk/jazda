#!/bin/sh
# Checks the one version (docs/development.md, One version): VERSION at the top is MAJOR.MINOR.PATCH
# with MINOR and PATCH below 100, and every tier's own version field holds the same string.
#
#   tools/check-version.sh [root]
#
# root is the repository's top, by default the directory above this script's; tools/test-check-version.sh
# passes made-up trees. The fields, each checked where its tier exists:
#
#   - watch/<tier>/manifest*.xml: version on the one <iq:application> (the app, later the face, and
#     every edition's manifest if editions come, #6); a watch tier with no manifest fails;
#   - backend/ and web/: version in package.json, and in package-lock.json, top level and
#     packages[""], when there is one: npm writes it there too, and a release that sets package.json
#     alone leaves the lockfile behind;
#   - android/: every versionName in its Gradle builds equals VERSION, every versionCode equals
#     MAJOR * 10000 + MINOR * 100 + PATCH; an android/ with neither fails.
#
# Every problem is reported in one run, then exit 1; a run that finds no field to check fails too,
# since a check that ran on nothing is not a pass. Runs on macOS and Linux: POSIX sh and python3,
# whose json and xml modules read the files, so a field is read as the tools read it, not by pattern.

set -eu

root=${1:-$(cd "$(dirname "$0")/.." && pwd)}
cd "$root" || exit 1

status=0
checked=0

fail() { echo "FAIL $*"; status=1; }
ok()   { echo "ok   $*"; checked=$((checked + 1)); }

# What python3 prints for a field, one per line; a line starting with "!" is a problem with the file.
read_field() {
  python3 - "$@" <<'PY'
import json, re, sys
import xml.etree.ElementTree as ET

kind, path = sys.argv[1], sys.argv[2]
try:
    if kind == "manifest":
        apps = [e for e in ET.parse(path).iter() if e.tag == "{http://www.garmin.com/xml/connectiq}application"]
        if len(apps) != 1:
            print(f"! {len(apps)} <iq:application> elements, not one")
        else:
            print(apps[0].get("version", "! no version attribute"))
    elif kind == "package":
        data = json.load(open(path, encoding="utf-8"))
        v = data.get("version") if isinstance(data, dict) else None
        print(v if isinstance(v, str) else "! no version string")
    elif kind == "lock":
        data = json.load(open(path, encoding="utf-8"))
        top = data.get("version") if isinstance(data, dict) else None
        inner = ((data.get("packages") or {}).get("") or {}).get("version") if isinstance(data, dict) else None
        print(top if isinstance(top, str) else "! no top-level version string")
        print(inner if isinstance(inner, str) else '! no packages[""].version string')
    elif kind == "gradle":
        text = open(path, encoding="utf-8").read()
        # Groovy and Kotlin DSL alike: versionName "x" / versionName = "x", versionCode 1 / = 1.
        for m in re.finditer(r'\bversionName\s*=?\s*(\S+)', text):
            print("name " + m.group(1).strip("\"'"))
        for m in re.finditer(r'\bversionCode\s*=?\s*(\S+)', text):
            print("code " + m.group(1))
except Exception as e:  # unreadable or malformed: a problem with the file, reported like any other
    print(f"! cannot read: {e}")
PY
}

# 1. VERSION: one line, MAJOR.MINOR.PATCH, no leading zeros, MINOR and PATCH below 100.
if [ ! -f VERSION ]; then
  echo "FAIL VERSION: missing"
  exit 1
fi
if [ "$(wc -l < VERSION | tr -d ' ')" != 1 ]; then
  echo "FAIL VERSION: must be exactly one line, ending with a newline"
  exit 1
fi
version=$(cat VERSION)
if ! printf '%s\n' "$version" | grep -qE '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]?)\.(0|[1-9][0-9]?)$'; then
  echo "FAIL VERSION: \"$version\" is not MAJOR.MINOR.PATCH with MINOR and PATCH from 0 to 99, no leading zeros"
  exit 1
fi
echo "VERSION is $version"
major=${version%%.*}
rest=${version#*.}
minor=${rest%%.*}
patch=${rest#*.}
code=$((major * 10000 + minor * 100 + patch))

# Compares what read_field printed for one field with the version it must be.
expect() { # label got want
  case $2 in
    !*) fail "$1: ${2#! }" ;;
    "$3") ok "$1 $2" ;;
    *) fail "$1 is \"$2\", not \"$3\"" ;;
  esac
}

# 2. The watch tiers.
for tier in watch/*/; do
  [ -d "$tier" ] || continue
  tier=${tier%/}
  found=
  for m in "$tier"/manifest*.xml; do
    [ -f "$m" ] || continue
    found=1
    expect "$m" "$(read_field manifest "$m")" "$version"
  done
  [ -n "$found" ] || fail "$tier: no manifest.xml"
done

# 3. The npm tiers.
for tier in backend web; do
  [ -d "$tier" ] || continue
  if [ ! -f "$tier/package.json" ]; then
    fail "$tier: no package.json"
    continue
  fi
  expect "$tier/package.json" "$(read_field package "$tier/package.json")" "$version"
  if [ -f "$tier/package-lock.json" ]; then
    lines=$(read_field lock "$tier/package-lock.json")
    where=version
    while IFS= read -r got; do
      expect "$tier/package-lock.json $where" "$got" "$version"
      where='packages[""].version'
    done <<EOF
$lines
EOF
  fi
done

# 4. The Android app: versionName and versionCode in its Gradle builds.
if [ -d android ]; then
  builds=$(find android -name 'build.gradle' -o -name 'build.gradle.kts' | sort)
  names=0
  codes=0
  for b in $builds; do
    fields=$(read_field gradle "$b")
    case $fields in "! "*) fail "$b: ${fields#! }"; continue ;; esac
    while read -r kind value; do
      [ -n "$kind" ] || continue
      if [ "$kind" = name ]; then
        names=$((names + 1))
        expect "$b versionName" "$value" "$version"
      else
        codes=$((codes + 1))
        expect "$b versionCode" "$value" "$code"
      fi
    done <<EOF
$fields
EOF
  done
  [ $names -gt 0 ] || fail "android: no versionName in a Gradle build"
  [ $codes -gt 0 ] || fail "android: no versionCode in a Gradle build"
fi

if [ $checked -eq 0 ] && [ $status -eq 0 ]; then
  fail "no version field found to check: no watch tier, backend, web or android"
fi
if [ $status -ne 0 ]; then
  echo "Version check failed: every field above must read $version (docs/development.md, One version)."
fi
exit $status
