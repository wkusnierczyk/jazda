// Rewrites the contract's fixtures from the recorded OJP answers: for each
// test/recorded/<name>.case.json, compacts test/recorded/<name>.xml into
// ../contract/fixtures/<name>.json. The fixtures are not edited by hand: change the recorded
// answer or the compaction, then run this.
//
//   npm run fixtures            rewrite them
//   npm run fixtures -- --check exit 1, writing nothing, if any would change

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { compactRecorded, formatFixture, type RecordedCase } from "../test/recorded";

const backend = join(dirname(fileURLToPath(import.meta.url)), "..");
const recordedDir = join(backend, "test", "recorded");
const fixturesDir = join(backend, "..", "contract", "fixtures");
const check = process.argv.includes("--check");

const cases = readdirSync(recordedDir)
  .filter((file) => file.endsWith(".case.json"))
  .sort();
if (cases.length === 0) {
  console.error(`no recorded cases in ${recordedDir}`);
  process.exit(1);
}

let stale = 0;
for (const file of cases) {
  const name = file.slice(0, -".case.json".length);
  const recorded = JSON.parse(readFileSync(join(recordedDir, file), "utf8")) as RecordedCase;
  const xml = readFileSync(join(recordedDir, `${name}.xml`), "utf8");
  const text = formatFixture(compactRecorded(xml, recorded));
  const target = join(fixturesDir, `${name}.json`);
  let current: string | null;
  try {
    current = readFileSync(target, "utf8");
  } catch {
    current = null;
  }
  const shown = relative(process.cwd(), target);
  if (current === text) {
    console.log(`unchanged ${shown}`);
  } else if (check) {
    console.error(`stale     ${shown}`);
    stale++;
  } else {
    writeFileSync(target, text);
    console.log(`wrote     ${shown}`);
  }
}
if (stale > 0) {
  console.error(`${String(stale)} fixture(s) differ from the recorded answers: npm run fixtures`);
  process.exit(1);
}
