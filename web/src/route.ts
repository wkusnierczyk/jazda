/**
 * Which screen shows, from the URL's fragment (`#plan`). A fragment never reaches the server, so
 * every screen is served by the one page at `/`, and the host needs no fallback for paths of the
 * app's own; the browser's back button still moves between screens.
 */
import { useEffect, useState } from "preact/hooks";

export const TABS = ["trip", "plan", "settings"] as const;
export type Tab = (typeof TABS)[number];
/** The tabs, and pairing another watch, which Settings opens. */
export type Route = Tab | "pair";

export function parseRoute(hash: string): Route {
  const name = hash.replace(/^#\/?/, "");
  return name === "pair" || (TABS as readonly string[]).includes(name) ? (name as Route) : "trip";
}

export function navigate(route: Route): void {
  if (parseRoute(location.hash) !== route || location.hash === "") location.hash = route;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const changed = () => {
      setRoute(parseRoute(location.hash));
    };
    addEventListener("hashchange", changed);
    // A change between the first render and this effect fired no listener: read the fragment again.
    changed();
    return () => {
      removeEventListener("hashchange", changed);
    };
  }, []);
  return route;
}
