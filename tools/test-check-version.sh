#!/bin/sh
# Tests tools/check-version.sh on made-up trees: that it passes a tree in step, and refuses each way a
# tree can be out of step. CI runs it beside the check itself, since no pull request would otherwise
# show that a refusal still refuses.
#
#   tools/test-check-version.sh
#
# Exit status 0 when every case behaves, 1 otherwise. The trees go in a temporary directory, removed
# on exit.

set -eu

check=$(cd "$(dirname "$0")" && pwd)/check-version.sh
work=$(mktemp -d "${TMPDIR:-/tmp}/check-version-test.XXXXXX")
trap 'rm -rf "$work"' EXIT

failures=0
n=0

# A tree in step at version $1: the watch app's manifest, the backend's package.json and lockfile.
tree() {
  dir="$work/$n"
  rm -rf "$dir"
  mkdir -p "$dir/watch/app" "$dir/backend"
  printf '%s\n' "$1" > "$dir/VERSION"
  cat > "$dir/watch/app/manifest.xml" <<EOF
<?xml version="1.0"?>
<iq:manifest version="3" xmlns:iq="http://www.garmin.com/xml/connectiq">
    <iq:application id="00000000-0000-0000-0000-000000000000" type="watch-app" entry="App" version="$1" minApiLevel="5.2.0">
    </iq:application>
</iq:manifest>
EOF
  printf '{\n  "name": "b",\n  "version": "%s"\n}\n' "$1" > "$dir/backend/package.json"
  printf '{\n  "name": "b",\n  "version": "%s",\n  "lockfileVersion": 3,\n  "packages": {\n    "": {\n      "name": "b",\n      "version": "%s"\n    }\n  }\n}\n' "$1" "$1" > "$dir/backend/package-lock.json"
}

# An Android app at versionName $1 and versionCode $2, Kotlin DSL.
android() {
  mkdir -p "$dir/android/app"
  printf 'android {\n    defaultConfig {\n        versionCode = %s\n        versionName = "%s"\n    }\n}\n' "$2" "$1" \
    > "$dir/android/app/build.gradle.kts"
}

# expect pass|fail "what" [text] -- runs the check on the current tree; with text, its output must
# also hold it, so a case fails for the reason it names and not for another.
expect() {
  if out=$("$check" "$dir" 2>&1); then got=pass; else got=fail; fi
  if [ "$got" = "$1" ] && [ -n "${3:-}" ] && ! printf '%s\n' "$out" | grep -qF -- "$3"; then
    echo "FAIL $2: $got as expected, but the output does not say \"$3\""
    printf '%s\n' "$out" | sed 's/^/     | /'
    failures=$((failures + 1))
  elif [ "$got" = "$1" ]; then
    echo "ok   $2"
  else
    echo "FAIL $2: expected $1, got $got"
    printf '%s\n' "$out" | sed 's/^/     | /'
    failures=$((failures + 1))
  fi
  n=$((n + 1))
}

tree 1.2.3;  expect pass "a tree in step"
tree 0.0.0;  expect pass "0.0.0, before the first release"
tree 1.99.99; expect pass "MINOR and PATCH at 99"

tree 1.2.3; sed -i.bak 's/version="1.2.3" minApiLevel/version="1.2.4" minApiLevel/' "$dir/watch/app/manifest.xml"
expect fail "the manifest's version differs"
tree 1.2.3; sed -i.bak 's/"1.2.3"/"1.2.4"/' "$dir/backend/package.json"
expect fail "package.json's version differs"
tree 1.2.3; sed -i.bak '3s/"1.2.3"/"1.2.4"/' "$dir/backend/package-lock.json"
expect fail "the lockfile's top-level version differs"
tree 1.2.3; sed -i.bak '8s/"1.2.3"/"1.2.4"/' "$dir/backend/package-lock.json"
expect fail "the lockfile's packages[\"\"].version differs"
tree 1.2.3; cp "$dir/backend/package.json" "$work/p.json"; mkdir "$dir/web"; cp "$work/p.json" "$dir/web/package.json"
sed -i.bak 's/"1.2.3"/"0.0.0"/' "$dir/web/package.json"
expect fail "the web app's package.json differs"
tree 1.2.3; printf '{"name": "b"}\n' > "$dir/backend/package.json"
expect fail "package.json without a version"

tree 1.100.0; expect fail "MINOR at 100"
tree 1.2.100; expect fail "PATCH at 100"
tree 1.02.3;  expect fail "a leading zero"
tree v1.2.3;  expect fail "a v in VERSION"
tree 1.2;     expect fail "two numbers, not three"
tree 1.2.3; printf '1.2.3\n1.2.3\n' > "$dir/VERSION"
expect fail "VERSION on two lines"
tree 1.2.3; printf '1.2.3' > "$dir/VERSION"
expect fail "VERSION with no newline"
tree 1.2.3; rm "$dir/VERSION"
expect fail "no VERSION"

tree 1.2.3; sed -i.bak 's|</iq:application>|</iq:application><iq:application version="1.2.3"/>|' "$dir/watch/app/manifest.xml"
expect fail "two <iq:application> elements"
tree 1.2.3; rm "$dir/watch/app/manifest.xml"
expect fail "a watch tier with no manifest"
tree 1.2.3; cp "$dir/watch/app/manifest.xml" "$dir/watch/app/manifest-premium.xml"
expect pass "a second edition's manifest in step"
sed -i.bak 's/version="1.2.3" minApiLevel/version="1.2.2" minApiLevel/' "$dir/watch/app/manifest-premium.xml"
expect fail "a second edition's manifest out of step"
tree 1.2.3; printf 'not xml' > "$dir/watch/app/manifest.xml"
expect fail "a manifest that is not XML"

tree 1.2.3; android 1.2.3 10203; expect pass "Android in step"
tree 1.2.3; android 1.2.4 10203; expect fail "Android's versionName differs"
tree 1.2.3; android 1.2.3 10204; expect fail "Android's versionCode differs from its formula"
tree 1.2.3; android 1.2.3 10203; printf 'android { }\n' > "$dir/android/app/build.gradle.kts"
expect fail "android/ with no versionName or versionCode"

tree 1.2.3; android 1.2.3 '10203;'; expect pass "Android's fields ended with a semicolon"
tree 1.2.3; android 1.2.3 '10203 + 1'; expect fail "Android's versionCode an expression"
tree 1.2.3; android 1.2.3 10203
printf 'android {\n    defaultConfig {\n        versionName "1.2.3" + suffix\n        versionCode 10203\n    }\n}\n' \
  > "$dir/android/app/build.gradle"
expect fail "Android's versionName an expression, Groovy DSL"
tree 1.2.3; android 1.2.3 10203
printf 'android {\n    defaultConfig {\n        // versionCode 10203\n        /* versionName "1.2.3" */\n    }\n}\n' \
  > "$dir/android/app/build.gradle.kts"
expect fail "Android's fields commented out"
tree 1.2.3; android 1.2.3 10203
printf 'android {\n    defaultConfig {\n        versionCode 10203 // the formula\n        versionName "1.2.3" /* VERSION */\n    }\n}\n' \
  > "$dir/android/app/build.gradle"
rm "$dir/android/app/build.gradle.kts"
expect pass "Android's fields with comments after them, Groovy DSL"

tree 1.2.3; android 1.2.3 10203
printf "android {\n    defaultConfig {\n        versionCode 10203;\n        versionName '1.2.3';\n    }\n}\n" > "$dir/android/app/build.gradle"
rm "$dir/android/app/build.gradle.kts"
expect pass "Android's versionName in single quotes, Groovy DSL"
tree 1.2.3; android 1.2.3 10203
printf "android {\n    defaultConfig {\n        versionCode 10203\n        versionName '1.2.4'\n    }\n}\n" > "$dir/android/app/build.gradle"
rm "$dir/android/app/build.gradle.kts"
expect fail "Android's versionName in single quotes, out of step"
tree 1.2.3; android 1.2.3 10203
printf 'android {\n    defaultConfig {\n        versionCode = 10203\n        versionName = "1.2.3"\n        // /*\n        versionCode = 10204\n        // */\n    }\n}\n' \
  > "$dir/android/app/build.gradle.kts"
expect fail "a /* inside a line comment opens no block comment"
tree 1.2.3; android 1.2.3 10203
printf 'android {\n    defaultConfig {\n        versionCode = 10203\n        versionName = "1.2.3"\n        /* outer /* inner */\n        versionCode = 10204\n        */\n    }\n}\n' \
  > "$dir/android/app/build.gradle.kts"
expect pass "a nested block comment in Kotlin hides what it holds"
tree 1.2.3; android 1.2.3 10203
printf 'android {\n    defaultConfig {\n        val glob = "src/*"\n        versionCode = 10204\n        val end = "*/"\n    }\n}\n' \
  >> "$dir/android/app/build.gradle.kts"
expect fail "a comment marker inside a string is text"

tree 1.2.3; android 1.2.3 10203
printf 'android {\n    defaultConfig {\n        versionCode 10203\n        versionName "1.2.3"\n        /* a /* b */\n        versionCode 10204\n        */\n    }\n}\n' \
  > "$dir/android/app/build.gradle"
rm "$dir/android/app/build.gradle.kts"
expect fail "a block comment in Groovy does not nest"
tree 1.2.3; android 1.2.3 10203
printf 'android {\n    productFlavors {\n        create("demo") { versionCode = 99 }\n    }\n}\n' >> "$dir/android/app/build.gradle.kts"
expect fail "a versionCode inside a block on the same line" "is not alone on its line"
tree 1.2.3; android 1.2.3 10203
printf 'android {\n    defaultConfig {\n        minSdk = 26; versionName = "9.9.9"\n    }\n}\n' >> "$dir/android/app/build.gradle.kts"
expect fail "a versionName after a semicolon" "is not alone on its line"
tree 1.2.3; android 1.2.3 10203
printf 'android.defaultConfig.versionCode = 10204\n' >> "$dir/android/app/build.gradle.kts"
expect fail "a versionCode behind a dot" "is not alone on its line"
tree 1.2.3; android 1.2.3 10203
printf 'val note = "versionCode 1, versionName x"\n' >> "$dir/android/app/build.gradle.kts"
expect pass "the fields' names inside a string are text"
tree 1.2.3; mkdir -p "$dir/android/my app"; android 1.2.3 10203
mv "$dir/android/app/build.gradle.kts" "$dir/android/my app/build.gradle.kts"
expect pass "a Gradle build in a directory with a space"
sed -i.bak 's/10203/10204/' "$dir/android/my app/build.gradle.kts"
expect fail "a Gradle build in a directory with a space, out of step"

tree 1.2.3; android 1.2.3 10203
printf "android {\\n    defaultConfig {\\n        versionCode 10203\\n        versionName '1.2.3'\\n        description = '''one\\n/* two'''\\n        versionCode 10204\\n        note = '*/'\\n    }\\n}\\n" > "$dir/android/app/build.gradle"
rm "$dir/android/app/build.gradle.kts"
expect fail "a /* inside a string over several lines opens no comment, Groovy DSL" 'versionCode is "10204"'

tree 9999.0.0; expect pass "MAJOR at 9999"
tree 10000.0.0; expect fail "MAJOR at 10000"
tree 9223372036854775808.0.0; expect fail "MAJOR past the shell's integers"

tree 1.2.3; rm -rf "$dir/watch" "$dir/backend"
expect fail "no tier at all"

if [ $failures -ne 0 ]; then
  echo "$failures of $n cases failed."
  exit 1
fi
echo "All $n cases behave."
