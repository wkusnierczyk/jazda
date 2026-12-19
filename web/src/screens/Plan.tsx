/**
 * Plan a trip: two stops and a time, the connections between them, and the one to follow, which
 * becomes the active trip the watch shows (`docs/api.md`, *Trip search*, *Trips*).
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { Backend } from "../backend";
import { explain } from "../errors";
import { day, delayMinutes, duration, fromSwissInput, toSwissInput } from "../format";
import type { Connection, StopMatch } from "../model";
import { summarize, type Summary } from "../timeline";
import { Message, ScreenHeader, Time } from "../ui";
import { StopField } from "./StopField";

export interface PlanProps {
  backend: Backend;
  clock: () => number;
  /** After a connection is stored and made the active trip. */
  onFollowed: () => void;
}

type When = "now" | "depart" | "arrive";

type Results =
  | { kind: "idle" }
  | { kind: "searching" }
  | { kind: "found"; connections: Connection[] }
  | { kind: "error"; message: string };

export function Plan({ backend, clock, onFollowed }: PlanProps) {
  const [from, setFrom] = useState<StopMatch | undefined>();
  const [to, setTo] = useState<StopMatch | undefined>();
  const [when, setWhen] = useState<When>("now");
  const [at, setAt] = useState(() => toSwissInput(clock()));
  const [results, setResults] = useState<Results>({ kind: "idle" });
  const [chosen, setChosen] = useState<string | undefined>();
  const [following, setFollowing] = useState(false);
  const [followError, setFollowError] = useState<string | undefined>();

  // Each search's number: an answer to a search whose stops or time have changed since is dropped.
  const generation = useRef(0);
  // Whether this screen is still shown: a follow answered after the user left it does not take them to Trip.
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const ready = from !== undefined && to !== undefined;

  /** The stops or the time changed: the connections listed no longer answer them. */
  function invalidate() {
    generation.current += 1;
    setResults({ kind: "idle" });
    setChosen(undefined);
    setFollowError(undefined);
  }

  async function search() {
    if (from === undefined || to === undefined) return;
    if (from.ref === to.ref) {
      setResults({ kind: "error", message: "Pick two different stops." });
      return;
    }
    let iso: string | undefined;
    if (when !== "now") {
      iso = fromSwissInput(at);
      if (iso === undefined) {
        setResults({ kind: "error", message: "Enter a date and a time." });
        return;
      }
    }
    invalidate();
    const mine = generation.current;
    setResults({ kind: "searching" });
    try {
      const connections = await backend.searchTrips({
        from: from.ref,
        to: to.ref,
        ...(iso === undefined ? {} : { at: iso }),
        arriveBy: when === "arrive",
      });
      if (mine === generation.current) setResults({ kind: "found", connections });
    } catch (error) {
      if (mine === generation.current) setResults({ kind: "error", message: explain(error, "trips") });
    }
  }

  async function follow() {
    if (chosen === undefined || following) return;
    setFollowing(true);
    setFollowError(undefined);
    const mine = generation.current;
    try {
      await backend.follow(chosen);
      if (mounted.current) onFollowed();
    } catch (error) {
      if (!mounted.current) return;
      setFollowing(false);
      // Changed the search since: the error is about a connection no longer listed.
      if (mine === generation.current) setFollowError(explain(error, "follow"));
    }
  }

  const changeStop = (set: (stop: StopMatch | undefined) => void) => (stop: StopMatch | undefined) => {
    set(stop);
    invalidate();
  };

  return (
    <section class="screen" aria-labelledby="plan-title">
      <ScreenHeader id="plan-title" title="Plan" />
      <div class="stack">
        <StopField backend={backend} label="From" name="from" value={from} onChange={changeStop(setFrom)} />
        <StopField backend={backend} label="To" name="to" value={to} onChange={changeStop(setTo)} />
        <fieldset class="when">
          <legend>When</legend>
          <div class="segmented">
            {(
              [
                ["now", "Leave now"],
                ["depart", "Leave at"],
                ["arrive", "Arrive by"],
              ] as const
            ).map(([value, text]) => (
              <label key={value}>
                <input
                  type="radio"
                  name="when"
                  value={value}
                  checked={when === value}
                  onChange={() => {
                    setWhen(value);
                    invalidate();
                  }}
                />
                <span>{text}</span>
              </label>
            ))}
          </div>
          {when !== "now" && (
            <label class="field">
              <span>{when === "arrive" ? "Arrive by (Swiss time)" : "Leave at (Swiss time)"}</span>
              <input
                type="datetime-local"
                name="at"
                value={at}
                onInput={(event) => {
                  setAt(event.currentTarget.value);
                  invalidate();
                }}
              />
            </label>
          )}
        </fieldset>
        <button
          type="button"
          class="primary"
          disabled={!ready || results.kind === "searching"}
          onClick={() => void search()}
        >
          {results.kind === "searching" ? "Searching…" : "Find connections"}
        </button>
        {!ready && results.kind === "idle" && (
          <p class="hint">Find each stop by name and pick it from the list, then find the connections.</p>
        )}
        {results.kind === "error" && <Message tone="bad">{results.message}</Message>}
        {results.kind === "found" && (
          <Connections
            connections={results.connections}
            chosen={chosen}
            locked={following}
            onChoose={(ref) => {
              setChosen(ref);
              setFollowError(undefined);
            }}
            nowMs={clock()}
          />
        )}
        {results.kind === "found" && results.connections.length > 0 && (
          <>
            {followError !== undefined && <Message tone="bad">{followError}</Message>}
            <button
              type="button"
              class="primary"
              disabled={chosen === undefined || following}
              onClick={() => void follow()}
            >
              {following ? "Sending…" : chosen === undefined ? "Pick a connection" : "Follow on the watch"}
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function Connections({
  connections,
  chosen,
  locked,
  onChoose,
  nowMs,
}: {
  connections: Connection[];
  chosen: string | undefined;
  /** While the one chosen is being sent: no other can be picked. */
  locked: boolean;
  onChoose: (ref: string) => void;
  nowMs: number;
}) {
  if (connections.length === 0) {
    return <Message tone="info">No connection found. Try another time, or other stops.</Message>;
  }
  return (
    <ul class="cards" aria-label="Connections">
      {connections.map((connection) => (
        <li key={connection.ref}>
          <ConnectionCard
            summary={summarize(connection.legs)}
            chosen={chosen === connection.ref}
            locked={locked}
            onChoose={() => {
              onChoose(connection.ref);
            }}
            nowMs={nowMs}
          />
        </li>
      ))}
    </ul>
  );
}

export function ConnectionCard({
  summary,
  chosen,
  locked = false,
  onChoose,
  nowMs,
}: {
  summary: Summary;
  chosen: boolean;
  locked?: boolean;
  onChoose: () => void;
  nowMs: number;
}) {
  const late = delayMinutes(summary.departs[0], summary.departs[1]);
  const when = day(summary.departs[0], nowMs);
  return (
    <button type="button" class="card connection" aria-pressed={chosen} disabled={locked} onClick={onChoose}>
      <span class="row">
        <span class="times">
          <Time pair={summary.departs} /> {"→"} <Time pair={summary.arrives} />
        </span>
        <span class="muted">
          {duration(summary.minutes)} {"·"}{" "}
          {summary.changes === 0 ? "direct" : summary.changes === 1 ? "1 change" : `${String(summary.changes)} changes`}
        </span>
      </span>
      {when !== "Today" && <span class="detail">{when}</span>}
      <span class="detail">{summary.via.join(", ")}</span>
      {summary.walkBefore !== undefined && summary.walkBefore > 0 && (
        <span class="detail">Walk {summary.walkBefore} min to the first stop</span>
      )}
      {summary.transfers.map((transfer, index) => (
        <span key={index} class={`detail transfer-${transfer.state}`}>
          Change at {transfer.at}:{" "}
          {transfer.state === "missed"
            ? "missed"
            : `${String(transfer.marginMin)} min to spare${transfer.state === "tight" ? ", tight" : ""}`}
        </span>
      ))}
      {late !== 0 && (
        <span class={`detail ${late > 0 ? "late" : "early"}`}>
          Leaves {Math.abs(late)} min {late > 0 ? "late" : "early"}
        </span>
      )}
      {summary.noLiveData.length > 0 && (
        <span class="detail muted">No live data for {summary.noLiveData.join(", ")}</span>
      )}
      {summary.broken && <span class="detail bad-text">Not possible as planned</span>}
    </button>
  );
}
