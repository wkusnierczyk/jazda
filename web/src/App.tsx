import { useEffect, useRef, useState } from "preact/hooks";
import type { Backend, Redeemed } from "./backend";
import { navigate, type Route, useRoute } from "./route";
import { Pair } from "./screens/Pair";
import { Plan } from "./screens/Plan";
import { Settings } from "./screens/Settings";
import { Trip } from "./screens/Trip";
import type { Session } from "./session";
import { Message, type Tone } from "./ui";

export interface AppProps {
  backend: Backend;
  session: Session;
  version: string;
  /** The clock, in ms; `Date.now` but in tests. */
  clock?: () => number;
}

interface Notice {
  tone: Tone;
  text: string;
}

/** After pairing another watch, Settings reads the devices again at these delays: the watch is listed once it has claimed its token. */
const WATCH_RELOADS = [5_000, 15_000] as const;
const NO_RELOADS = [] as const;

const TITLES = { trip: "Trip", plan: "Plan", settings: "Settings", pair: "Pair another watch" } as const;

const TAB_LABELS = [
  ["trip", "Trip"],
  ["plan", "Plan"],
  ["settings", "Settings"],
] as const;

/**
 * The shell: unpaired, the pairing screen alone, since every other call needs a token; paired, the
 * screen the URL's fragment names (`route.ts`) above a bar of tabs: Trip, Plan, Settings. Each
 * screen is its own component under `screens/`, so that a change to one leaves the others be.
 */
export function App({ backend, session, version, clock = Date.now }: AppProps) {
  const [paired, setPaired] = useState(session.paired);
  const [notice, setNotice] = useState<Notice | undefined>();
  const [watchJoined, setWatchJoined] = useState(false);
  const route = useRoute();
  const shown = useRef(false);

  // A new screen: its name in the title, and focus on its heading, so that a screen reader says
  // where it now is. Not on the first screen, which the browser announces with the page.
  useEffect(() => {
    document.title = paired ? `${TITLES[route]} · Jazda` : "Pair a watch · Jazda";
    if (shown.current) document.querySelector<HTMLElement>("main h1")?.focus();
    shown.current = true;
  }, [route, paired]);

  useEffect(
    () =>
      session.subscribe((event) => {
        setPaired(session.paired);
        if (event === "expired") {
          setNotice({
            tone: "warn",
            text: "This browser is no longer paired: it was unpaired from another device. Pair it again with a code from your watch.",
          });
        }
      }),
    [session],
  );

  async function onPaired(answer: Redeemed) {
    const watch = answer.watch.label;
    if (answer.token !== undefined) {
      const kept = await session.pair(answer.token);
      setNotice({
        tone: kept ? "ok" : "warn",
        text:
          `Paired with ${watch}. The watch finishes pairing by itself within a few seconds.` +
          (kept ? "" : " This browser does not keep data after the page closes, so it will ask for a code again."),
      });
      navigate("plan");
    } else {
      setNotice({ tone: "ok", text: `${watch} joined. It finishes pairing by itself within a few seconds.` });
      setWatchJoined(true);
      navigate("settings");
    }
  }

  const banner = notice !== undefined && (
    <Message
      tone={notice.tone}
      onDismiss={() => {
        setNotice(undefined);
      }}
    >
      {notice.text}
    </Message>
  );

  if (!paired) {
    return (
      <div class="shell">
        <main>
          {banner}
          <Pair backend={backend} paired={false} onPaired={onPaired} />
        </main>
        <footer>Jazda web {version}</footer>
      </div>
    );
  }

  const tab: Route = route === "pair" ? "settings" : route;
  const go = (to: Route) => () => {
    setNotice(undefined);
    setWatchJoined(false);
    navigate(to);
  };

  return (
    <div class="shell">
      <main>
        {banner}
        {route === "trip" && <Trip backend={backend} clock={clock} onPlan={go("plan")} />}
        {route === "plan" && <Plan backend={backend} clock={clock} onFollowed={go("trip")} />}
        {route === "settings" && (
          <Settings
            backend={backend}
            clock={clock}
            version={version}
            token={() => session.token}
            reloadAfter={watchJoined ? WATCH_RELOADS : NO_RELOADS}
            onPairAnother={go("pair")}
            onUnpairedSelf={(token) => {
              if (token === undefined || token !== session.token) return;
              setNotice({ tone: "info", text: "This browser is unpaired." });
              void session.forget("unpaired", token);
            }}
          />
        )}
        {route === "pair" && <Pair backend={backend} paired onPaired={onPaired} onCancel={go("settings")} />}
      </main>
      <nav class="tabs" aria-label="Screens">
        {TAB_LABELS.map(([name, label]) => (
          <a
            key={name}
            href={`#${name}`}
            aria-current={tab === name ? "page" : undefined}
            onClick={() => {
              setNotice(undefined);
              setWatchJoined(false);
            }}
          >
            {label}
          </a>
        ))}
      </nav>
    </div>
  );
}
