/**
 * The active trip, as the watch shows it: each leg in a card, the transfers coloured by how they
 * stand, and the data's age. It reads `GET /api/trips/active` as the watch app does, at the
 * `refreshAt` the backend gives, while the page is visible; reads never call open data
 * (`docs/api.md`, *Trips*). Below it, the other stored trips, to follow or delete.
 */
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { ApiError } from "../api";
import type { Backend } from "../backend";
import { explain } from "../errors";
import { ago, clock, day, delayMinutes } from "../format";
import { type RideLeg, type Timeline, TIMELINE_VERSION, type TransferLeg, type TripSummary, type WalkLeg } from "../model";
import { age, alighting, boarding, nextReadMs, phase, retryMs, rides, span, transferState } from "../timeline";
import { Confirmable, Message, platform, ScreenHeader, Time } from "../ui";

export interface TripProps {
  backend: Backend;
  clock: () => number;
  onPlan: () => void;
}

type Read = { kind: "loading" } | { kind: "none" } | { kind: "trip"; timeline: Timeline } | { kind: "failed" };

export function Trip({ backend, clock: now, onPlan }: TripProps) {
  const [read, setRead] = useState<Read>({ kind: "loading" });
  const [error, setError] = useState<string | undefined>();
  // A failed follow, stop or delete: kept apart from the reads', so a read that succeeds after it
  // does not clear it.
  const [actionError, setActionError] = useState<string | undefined>();
  const [trips, setTrips] = useState<TripSummary[]>([]);
  const [tick, setTick] = useState(() => now());
  const [busy, setBusy] = useState(false);
  // When this page began holding the trip it shows, as the watch's `got`: the age counts from it,
  // so a trip followed a moment ago is not amber for a fetch it has not had the chance to make.
  const since = useRef({ tripId: "", at: 0 });
  // Asks for a read now; `afterSuccess` when this screen's own call has just been answered, which
  // shows the backend is reachable again: it then ends a failure's backoff, unless the backend
  // asked for the wait itself (`retry-after`).
  const readNow = useRef<(afterSuccess: boolean) => void>(() => undefined);

  const loadTrips = useCallback(async () => {
    try {
      setTrips(await backend.trips());
    } catch {
      // The list is secondary; the active trip's read says what failed.
    }
  }, [backend]);

  // The read loop: one read at a time, each timed from the answer to the one before. While the
  // page is hidden a read that falls due waits, and goes out as the page shows again.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    // A function, so that the check after an await reads the flag as it is then.
    const over = () => stopped;
    let due = false;
    let failures = 0;
    let inFlight = false;
    // A read asked for while one is in flight (after following a trip): it goes out once that one
    // is answered, so the older answer is not the last word.
    let again = false;
    // After a failure, no read before its retry is due (`retry-after` included), whoever asks; after
    // a 401, none at all.
    let blockedUntil = 0;
    // Whether that wait is the backend's own `retry-after`, which nothing shortens.
    let serverWait = false;
    // The active trip of the last answer (its id, or "" for none), to re-read the stored trips when it changes.
    let lastActive: string | undefined;

    const schedule = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void go();
      }, ms);
    };

    async function go() {
      if (over()) return;
      if (inFlight) {
        again = true;
        return;
      }
      if (document.visibilityState === "hidden") {
        due = true;
        return;
      }
      due = false;
      inFlight = true;
      try {
        const answer = await backend.activeTrip();
        if (over()) return;
        failures = 0;
        blockedUntil = 0;
        serverWait = false;
        setError(undefined);
        const timeline = answer.timeline;
        // A trip shown anew, or again after none: its age counts from now at the earliest.
        if (timeline === null) since.current = { tripId: "", at: 0 };
        else if (timeline.tripId !== since.current.tripId) {
          since.current = { tripId: timeline.tripId, at: Math.floor(now() / 1000) };
        }
        const active = timeline?.tripId ?? "";
        if (lastActive !== undefined && active !== lastActive) void loadTrips();
        lastActive = active;
        setRead(timeline === null ? { kind: "none" } : { kind: "trip", timeline });
        setTick(now());
        schedule(nextReadMs(answer.refreshAt, now()));
      } catch (problem) {
        if (over()) return;
        failures += 1;
        setError(explain(problem, "read"));
        setRead((before) => (before.kind === "loading" ? { kind: "failed" } : before));
        const status = problem instanceof ApiError ? problem.status : 0;
        if (status === 401) {
          blockedUntil = Infinity;
          return;
        }
        const after = problem instanceof ApiError && problem.retryAfter !== undefined ? problem.retryAfter * 1000 : 0;
        const wait = Math.max(retryMs(failures, status), after);
        blockedUntil = now() + wait;
        serverWait = after > 0;
        schedule(wait);
      } finally {
        inFlight = false;
        if (again) {
          again = false;
          askNow(false);
        }
      }
    }

    /** A read now, unless a failure's retry is not yet due: then that retry stands (see `readNow`). */
    function askNow(afterSuccess: boolean) {
      if (afterSuccess && !serverWait && blockedUntil !== Infinity) blockedUntil = 0;
      if (over() || now() < blockedUntil) return;
      clearTimeout(timer);
      void go();
    }

    const shown = () => {
      if (document.visibilityState === "visible" && due) void go();
    };
    readNow.current = askNow;
    document.addEventListener("visibilitychange", shown);
    void go();
    void loadTrips();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [backend, now, loadTrips]);

  // The age and the phase move with the clock between reads.
  useEffect(() => {
    const id = setInterval(() => {
      setTick(now());
    }, 15_000);
    return () => {
      clearInterval(id);
    };
  }, [now]);

  async function act(work: () => Promise<void>, action: "activate" | "delete") {
    setBusy(true);
    setActionError(undefined);
    let done = false;
    try {
      await work();
      done = true;
    } catch (problem) {
      setActionError(explain(problem, action));
    }
    setBusy(false);
    readNow.current(done);
    await loadTrips();
    // The button pressed may be gone with its trip: keep the keyboard's place on the screen.
    if (done) document.getElementById("trip-title")?.focus();
  }


  const nowS = Math.floor(tick / 1000);
  const timeline = read.kind === "trip" ? read.timeline : undefined;
  const readable = timeline?.v === TIMELINE_VERSION;
  const others = trips.filter((trip) => !trip.active);

  return (
    <section class="screen" aria-labelledby="trip-title">
      <ScreenHeader id="trip-title" title="Trip">
        {readable && <AgeBadge timeline={timeline} now={nowS} since={since.current.at} />}
      </ScreenHeader>
      <div class="stack">
        {error !== undefined && <Message tone="bad">{error}</Message>}
        {actionError !== undefined && <Message tone="bad">{actionError}</Message>}
        {read.kind === "loading" && <p class="muted">Reading the trip{"…"}</p>}
        {read.kind === "none" && (
          <div class="card empty">
            <p>No trip is being followed. Plan one, and the watch shows it.</p>
            <button type="button" class="primary" onClick={onPlan}>
              Plan a trip
            </button>
          </div>
        )}
        {timeline !== undefined && !readable && (
          <Message tone="warn">This trip needs a newer version of the web app. Reload the page.</Message>
        )}
        {readable && (
          <TripView
            timeline={timeline}
            now={nowS}
            nowMs={tick}
            onPlan={onPlan}
            onStop={() =>
              void act(async () => {
                await backend.setActive(null);
              }, "activate")
            }
            busy={busy}
          />
        )}
        {others.length > 0 && (
          <OtherTrips
            trips={others}
            nowMs={tick}
            busy={busy}
            onFollow={(id) =>
              void act(async () => {
                await backend.setActive(id);
              }, "activate")
            }
            onDelete={(id) =>
              void act(async () => {
                await backend.deleteTrip(id);
              }, "delete")
            }
          />
        )}
      </div>
    </section>
  );
}

function AgeBadge({ timeline, now, since }: { timeline: Timeline; now: number; since: number }) {
  const { seconds, tone } = age(timeline, now, since);
  return (
    <span class={`age ${tone}`}>
      <span class="dot" aria-hidden="true" />
      {seconds < 60 ? "Updated just now" : `Updated ${ago(seconds)}`}
      {tone === "old" && ", may be out of date"}
    </span>
  );
}

export function TripView({
  timeline,
  now,
  nowMs,
  onPlan,
  onStop,
  busy,
}: {
  timeline: Timeline;
  now: number;
  nowMs: number;
  onPlan: () => void;
  onStop: () => void;
  busy: boolean;
}) {
  const legs = timeline.legs;
  const all = rides(legs);
  const first = all[0];
  const last = all[all.length - 1];
  if (first === undefined || last === undefined) return null;
  const { departs, arrives } = span(legs);
  const state = phase(legs, now);
  return (
    <>
      <div class="trip-title">
        <h2>
          {boarding(first).name} {"→"} {alighting(last).name}
        </h2>
        <span class="muted">{day(departs[0], nowMs)}</span>
      </div>
      {state === "disrupted" && <Disruption timeline={timeline} onPlan={onPlan} />}
      {state === "arrived" && (
        <Message tone="ok">
          Arrived at {clock(arrives[1])}. The trip is deleted an hour after its arrival.
        </Message>
      )}
      <ol class="cards legs" aria-label="Legs">
        {legs.map((leg, index) => (
          <li key={index}>
            {leg.kind === "walk" && <WalkCard leg={leg} first={index === 0} departs={departs[1]} arrives={arrives[1]} />}
            {leg.kind === "ride" && <RideCard leg={leg} />}
            {leg.kind === "transfer" && <TransferCard leg={leg} />}
          </li>
        ))}
      </ol>
      <button type="button" class="secondary" onClick={onStop} disabled={busy}>
        Stop following this trip
      </button>
      <p class="hint">It stays stored, and can be followed again from the list of stored trips.</p>
    </>
  );
}

function Disruption({ timeline, onPlan }: { timeline: Timeline; onPlan: () => void }) {
  const reasons: string[] = [];
  for (const leg of timeline.legs) {
    if (leg.kind === "transfer" && leg.marginMin < 0) reasons.push(`The change at ${leg.at} is missed.`);
    if (leg.kind === "ride") {
      if (leg.cancelled === true) reasons.push(`${leg.line} is cancelled.`);
      else {
        if (boarding(leg).cancelled) reasons.push(`${leg.line} no longer stops at ${boarding(leg).name}.`);
        if (alighting(leg).cancelled) reasons.push(`${leg.line} no longer stops at ${alighting(leg).name}.`);
      }
    }
  }
  return (
    <div class="banner bad" role="alert">
      <strong>This trip no longer works as planned</strong>
      {reasons.map((reason, index) => (
        <span key={index}>{reason}</span>
      ))}
      <button type="button" class="link" onClick={onPlan}>
        Plan again
      </button>
    </div>
  );
}

function WalkCard({ leg, first, departs, arrives }: { leg: WalkLeg; first: boolean; departs: number; arrives: number }) {
  return (
    <div class="card walk">
      <span>
        Walk to {leg.to} {"·"} {leg.min} min
      </span>
      <span class="muted">
        {first ? `leave by ${clock(departs - leg.min * 60)}` : `there at ${clock(arrives + leg.min * 60)}`}
      </span>
    </div>
  );
}

function RideCard({ leg }: { leg: RideLeg }) {
  const on = boarding(leg);
  const off = alighting(leg);
  const late = delayMinutes(on.dep[0], on.dep[1]);
  let status: { text: string; tone: string };
  if (leg.cancelled === true) status = { text: "cancelled", tone: "bad" };
  else if (!leg.realtime) status = { text: "no live data", tone: "muted" };
  else if (late > 0) status = { text: `+${String(late)} min`, tone: "late" };
  else if (late < 0) status = { text: `${String(-late)} min early`, tone: "early" };
  else status = { text: "on time", tone: "ok" };
  return (
    <div class={`card ride${leg.cancelled === true ? " cancelled" : ""}`}>
      <div class="row">
        <strong>
          {leg.line} to {leg.dir}
        </strong>
        <span class={`status ${status.tone}`}>{status.text}</span>
      </div>
      <StopRow name={on.name} pl={on.pl} pair={on.dep} live={leg.realtime} cancelled={on.cancelled} />
      <StopRow name={off.name} pl={off.pl} pair={off.arr} live={leg.realtime} cancelled={off.cancelled} />
    </div>
  );
}

function StopRow({
  name,
  pl,
  pair,
  live,
  cancelled,
}: {
  name: string;
  pl: string | undefined;
  pair: readonly [number, number];
  live: boolean;
  cancelled: boolean;
}) {
  return (
    <div class="row stop">
      <span>
        {name}
        {platform(pl)}
        {cancelled && <span class="bad-text"> {"·"} not served</span>}
      </span>
      <Time pair={pair} live={live} />
    </div>
  );
}

const STATE_WORDS = { ok: "Enough time", tight: "Tight", missed: "Missed" } as const;

function TransferCard({ leg }: { leg: TransferLeg }) {
  const state = transferState(leg);
  const platforms =
    leg.fromPl !== undefined && leg.toPl !== undefined
      ? ` · Pl ${leg.fromPl} → Pl ${leg.toPl}`
      : platform(leg.toPl);
  return (
    <div class={`card transfer state-${state}`}>
      <div class="row">
        <strong>
          Change at {leg.at}
          {platforms}
        </strong>
        <strong class="state">{STATE_WORDS[state]}</strong>
      </div>
      <span class="detail">
        {state === "missed"
          ? `Short by ${String(-leg.marginMin)} min`
          : `${String(leg.marginMin)} min to spare after the walk`}
      </span>
      {leg.heldPct !== undefined && <span class="detail">Held on {leg.heldPct} % of recent days</span>}
    </div>
  );
}

function OtherTrips({
  trips,
  nowMs,
  busy,
  onFollow,
  onDelete,
}: {
  trips: TripSummary[];
  nowMs: number;
  busy: boolean;
  onFollow: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <section class="stack" aria-labelledby="other-trips">
      <h2 id="other-trips" class="section">
        Other stored trips
      </h2>
      <ul class="cards">
        {trips.map((trip) => {
          const departs = Math.floor(Date.parse(trip.departsAt) / 1000);
          const arrives = Math.floor(Date.parse(trip.arrivesAt) / 1000);
          return (
            <li key={trip.id} class="card other-trip">
              <div class="row">
                <strong>
                  {trip.from} {"→"} {trip.to}
                </strong>
                <span class="muted">{day(departs, nowMs)}</span>
              </div>
              <span class="detail">
                {clock(departs)} {"→"} {clock(arrives)}
              </span>
              <Confirmable
                label="Delete"
                name={`Delete the trip ${trip.from} to ${trip.to}`}
                question="Delete this trip? It cannot be brought back; plan it again instead."
                confirm="Delete"
                danger
                busy={busy}
                onConfirm={() => {
                  onDelete(trip.id);
                }}
                before={
                  <button
                    type="button"
                    class="secondary"
                    disabled={busy}
                    onClick={() => {
                      onFollow(trip.id);
                    }}
                  >
                    Follow
                  </button>
                }
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
