import type { RecordedCase } from "./recorded";

// The recorded OJP answers (test/recorded/) and the fixtures' text, read by Vite when it bundles
// the tests, since the Workers runtime has no file system.

function byName<T>(modules: Record<string, T>, suffix: string): Map<string, T> {
  return new Map(
    Object.entries(modules).map(([path, value]) => [
      path.slice(path.lastIndexOf("/") + 1, -suffix.length),
      value,
    ]),
  );
}

/** Each recorded answer's XML, by name (`transfer` for `transfer.xml`). */
export const recordedXml = byName(
  import.meta.glob<string>("./recorded/*.xml", { eager: true, query: "?raw", import: "default" }),
  ".xml",
);

/** Each recorded case, by name. */
export const recordedCases = byName(
  import.meta.glob<RecordedCase>("./recorded/*.case.json", { eager: true, import: "default" }),
  ".case.json",
);

/** Each fixture's text as committed, by name (`transfer` for `transfer.json`). */
export const fixtureTexts = byName(
  import.meta.glob<string>("../../contract/fixtures/*.json", {
    eager: true,
    query: "?raw",
    import: "default",
  }),
  ".json",
);
