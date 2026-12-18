// The sample timelines shared by every tier, `contract/fixtures/*.json` at the
// repository's top (docs/development.md, #10). Vite reads them when it bundles
// the tests, since the Workers runtime has no file system; the glob is empty
// until #10 commits the first fixture.
const modules = import.meta.glob<unknown>("../../contract/fixtures/*.json", {
  eager: true,
  import: "default",
});

/** Each fixture's parsed JSON, keyed by its file name. */
export const fixtures: ReadonlyMap<string, unknown> = new Map(
  Object.entries(modules).map(([path, value]) => [path.slice(path.lastIndexOf("/") + 1), value]),
);
