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
#     MAJOR * 10000 + MINOR * 100 + PATCH, each a literal on its own line (comments are skipped,
#     an expression fails); an android/ with neither fails.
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
        # Comments go first, so a field commented out is not read, scanned as the compilers do: a
        # comment marker inside a string ("…", '…', or a
        # triple-quoted one over several lines) is text, a // ends at the line's end, and a /* */ nests
        # in Kotlin (.kts) and not in Groovy. Each comment leaves a space, or its newlines, so the
        # lines stay apart. Beside the code, a copy with every string's contents blanked tells a
        # field's name in code from the same word in a string. Then each field in code must be a
        # literal, alone on its line (versionName "x" or 'x', versionName = "x", versionCode 1,
        # with or without a ;): one elsewhere on a line (a flavour's block, after a ;, behind a
        # dot) or with an expression is reported, never skipped and never half read.
        nests = path.endswith(".kts")
        out, blank, i, n = [], [], 0, len(text)
        def keep(piece, string=False):
            out.append(piece)
            blank.append(re.sub(r"[^\n]", " ", piece) if string else piece)
        while i < n:
            c = text[i]
            if text.startswith('"""', i) or text.startswith("'''", i):
                j = text.find(text[i:i + 3], i + 3)
                j = n if j < 0 else j + 3
                keep(text[i:j], string=True); i = j
            elif c in "\"'":
                j = i + 1
                while j < n and text[j] != c and text[j] != "\n":
                    j += 2 if text[j] == "\\" else 1
                j = min(j + 1, n)
                keep(text[i:j], string=True); i = j
            elif text.startswith("//", i):
                j = text.find("\n", i)
                i = n if j < 0 else j
            elif text.startswith("/*", i):
                depth, j = 1, i + 2
                while j < n and depth:
                    if nests and text.startswith("/*", j):
                        depth += 1; j += 2
                    elif text.startswith("*/", j):
                        depth -= 1; j += 2
                    else:
                        j += 1
                keep(" " + "\n" * text.count("\n", i, j)); i = j
            else:
                keep(c); i += 1
        for line, bare in zip("".join(out).split("\n"), "".join(blank).split("\n")):
            names = re.findall(r"\b(versionName|versionCode)\b", bare)
            if not names:
                continue
            m = re.match(r"\s*(versionName|versionCode)\b(.*)$", line)
            if len(names) > 1 or not re.match(r"\s*(versionName|versionCode)\b", bare):
                for field in names:
                    kind_out = "name" if field == "versionName" else "code"
                    print(f"{kind_out} ! {field} is not alone on its line: {line.strip()}")
                continue
            field, rest = m.group(1), m.group(2)
            literal = r"""(?:"([^"\\$]*)"|'([^'\\$]*)')""" if field == "versionName" else r"(0|[1-9][0-9]*)()"
            v = re.fullmatch(r"\s*=?\s*" + literal + r"\s*;?\s*", rest)
            kind_out = "name" if field == "versionName" else "code"
            if v:
                value = v.group(1) if v.group(1) is not None else v.group(2)
                print(f"{kind_out} {value}")
            else:
                print(f"{kind_out} ! {field} is not a literal:{rest}")
except Exception as e:  # unreadable or malformed: a problem with the file, reported like any other
    print(f"! cannot read: {e}")
PY
}

# 1. VERSION: one line, MAJOR.MINOR.PATCH, no leading zeros, MINOR and PATCH below 100. MAJOR below
# 10000 as well, so that the versionCode stays far inside Android's limit (2100000000) and inside the
# shell's arithmetic, which overflows silently in some shells and aborts in others.
if [ ! -f VERSION ]; then
  echo "FAIL VERSION: missing"
  exit 1
fi
if [ "$(wc -l < VERSION | tr -d ' ')" != 1 ]; then
  echo "FAIL VERSION: must be exactly one line, ending with a newline"
  exit 1
fi
version=$(cat VERSION)
if ! printf '%s\n' "$version" | grep -qE '^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]?)\.(0|[1-9][0-9]?)$'; then
  echo "FAIL VERSION: \"$version\" is not MAJOR.MINOR.PATCH with MAJOR from 0 to 9999, MINOR and PATCH from 0 to 99, no leading zeros"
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
  # One path per line, read whole, so a path with a space stays one path. A here-document, not a
  # pipe, so the loop runs in this shell and its counts and status survive it.
  builds=$(find android \( -name 'build.gradle' -o -name 'build.gradle.kts' \) -type f | sort)
  names=0
  codes=0
  while IFS= read -r b; do
    [ -n "$b" ] || continue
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
  done <<EOF
$builds
EOF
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
