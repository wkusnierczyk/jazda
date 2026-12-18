import { DurableObject } from "cloudflare:workers";
import { budget } from "./budget";
import { REFRESH, REFRESH_BACKOFF, TRIP_GRACE_MS, TRIP_KEEP_MAX_MS } from "./config";
import { type ConnectionRef, findConnection } from "./connection";
import { alertChange, idleRefreshAt, lastArrival, planRefresh, spanStart } from "./interval";
import {
  type OjpCall,
  OjpError,
  postOjp,
  problems,
  REFINE_UNKNOWN_PROBLEMS,
  tripRefineRequest,
} from "./ojp";
import { OJP_REQUESTOR_REF } from "./config";
import { type RefineTrip, writeTripResult } from "./refine";
import type { Leg, Timeline } from "./timeline";
import { compactLegs, failureCause, OjpFormatError, type OjpTrip, readTripDelivery } from "./trips";
import { descendants } from "./xml";
import type { User } from "./user";

/**
 * One stored trip: its timeline, what refreshes it, and its monitor (docs/architecture.md,
 * *Storage and persistence*; docs/api.md, *Trips*). Named by the trip's id.
 *
 * While the trip is its user's active one, the object's alarm is the trip monitor: it refreshes
 * the timeline from OJP on the adaptive interval (`planRefresh`), asking the backend-wide budget
 * first, and is the only caller of OJP for a refresh: a read never is, it returns what was stored
 * last (docs/architecture.md, *The caching rule*, 1). Every trip, active or not, is deleted with
 * all it holds after its last arrival and a grace period (`TRIP_GRACE_MS`), and never later than
 * `TRIP_KEEP_MAX_MS` after its planned arrival.
 *
 * The alarm leaves nothing behind when it returns (no timer, no unfinished promise), so the object
 * can hibernate between refreshes. An OJP failure is caught, never thrown: the last good timeline
 * stays and the next refresh backs off. A throw is for the unexpected, which Cloudflare retries.
 */

const SCHEMA = `CREATE TABLE IF NOT EXISTS trip (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  timeline TEXT NOT NULL,
  refine TEXT,
  query TEXT NOT NULL,
  planned_arrival INTEGER NOT NULL,
  active INTEGER NOT NULL,
  attempted_at INTEGER NOT NULL,
  failures INTEGER NOT NULL,
  retry_at INTEGER NOT NULL,
  pending_change INTEGER NOT NULL,
  infeasible INTEGER NOT NULL,
  active_gen INTEGER NOT NULL
)`;

interface Row extends Record<string, SqlStorageValue> {
  id: string;
  user_id: string;
  timeline: string;
  refine: string | null;
  query: string;
  planned_arrival: number;
  active: number;
  attempted_at: number;
  failures: number;
  retry_at: number;
  pending_change: number;
  infeasible: number;
  active_gen: number;
}

/** What the trip store hands a new trip. */
export interface NewStoredTrip {
  userId: string;
  timeline: Timeline;
  /** What a refresh sends back to OJP; `undefined` refreshes by searching again. */
  refine: RefineTrip | undefined;
  /** The connection, for refreshing by searching again. */
  query: ConnectionRef;
  /** The planned last arrival, Unix seconds. */
  plannedArrival: number;
  active: boolean;
  /** The user's activation generation this state comes from (`User.setActive`). */
  activeGen: number;
}

/** What a refresh got from OJP. */
type Fetched =
  | { kind: "trip"; trip: OjpTrip; respondedAt: number }
  /** OJP cannot refine the trip it was sent: refresh by searching from now on. */
  | { kind: "unrefinable" };

/** The planned last arrival of a timeline's legs, Unix seconds. */
export function plannedArrival(legs: Leg[]): number | null {
  for (let i = legs.length - 1; i >= 0; i--) {
    const leg = legs[i];
    if (leg?.kind === "ride") return leg.stops[leg.stops.length - 1]?.arr?.[0] ?? null;
  }
  return null;
}

/** When a trip is deleted: its last arrival and the grace, capped. Milliseconds. */
export function deleteAt(legs: Leg[], planned: number): number {
  const expected = lastArrival(legs) ?? planned * 1000;
  return Math.min(
    Math.max(expected, planned * 1000) + TRIP_GRACE_MS,
    planned * 1000 + TRIP_KEEP_MAX_MS,
  );
}

/**
 * The positions a refreshed ride left out, taken from the same stop of the timeline before:
 * a refine answer need not carry the places a search's did, and a stop does not move.
 */
function keepPositions(previous: Leg[], next: Leg[]): void {
  next.forEach((leg, i) => {
    const before = previous[i];
    if (leg.kind !== "ride" || before?.kind !== "ride") return;
    leg.stops = leg.stops.map((stop, j) => {
      const was = before.stops[j];
      if (stop.lat !== undefined || was?.n !== stop.n) return stop;
      if (was.lat === undefined || was.lon === undefined) return stop;
      // In the order the compaction writes a stop's keys, so that the same stop compares equal.
      const { cancelled, ...rest } = stop;
      return {
        ...rest,
        lat: was.lat,
        lon: was.lon,
        ...(cancelled === undefined ? {} : { cancelled }),
      };
    });
  });
}

export class Trip extends DurableObject<Env> {
  private tableReady = false;

  private get sql(): SqlStorage {
    return this.ctx.storage.sql;
  }

  /**
   * Whether the trip's table exists. It is created by `create` only, never by a lookup, so an
   * id that names no trip leaves nothing behind, and a deleted trip cannot come back.
   */
  private hasTable(): boolean {
    if (!this.tableReady) {
      this.tableReady =
        this.sql
          .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'trip'")
          .toArray().length > 0;
    }
    return this.tableReady;
  }

  /** Updates the trip's row, if it was not deleted meanwhile (while awaiting OJP, say). */
  private update(set: string, ...values: SqlStorageValue[]): void {
    if (this.hasTable()) this.sql.exec(`UPDATE trip SET ${set}`, ...values);
  }

  private load(): Row | undefined {
    if (!this.hasTable()) return undefined;
    return this.sql.exec<Row>("SELECT * FROM trip").toArray()[0];
  }

  /** The row when it belongs to `userId` and has not ended. */
  private owned(userId: string, now: number): Row | undefined {
    const row = this.load();
    if (row?.user_id !== userId) return undefined;
    const legs = (JSON.parse(row.timeline) as Timeline).legs;
    return now < deleteAt(legs, row.planned_arrival) ? row : undefined;
  }

  /** Stores a new trip, as its search left it, and sets its alarm. */
  async create(trip: NewStoredTrip): Promise<void> {
    const now = Date.now();
    this.sql.exec(SCHEMA);
    this.tableReady = true;
    this.sql.exec(
      `INSERT INTO trip (id, user_id, timeline, refine, query, planned_arrival, active,
                         attempted_at, failures, retry_at, pending_change, infeasible, active_gen)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?)`,
      trip.timeline.tripId,
      trip.userId,
      JSON.stringify(trip.timeline),
      trip.refine === undefined ? null : JSON.stringify(trip.refine),
      JSON.stringify(trip.query),
      trip.plannedArrival,
      trip.active ? 1 : 0,
      now,
      trip.activeGen,
    );
    await this.schedule(now);
  }

  /** The timeline as JSON text, as stored last; `null` when there is no such trip of `userId`. */
  read(userId: string): string | null {
    return this.owned(userId, Date.now())?.timeline ?? null;
  }

  /**
   * The timeline as `read` gives it, and when the watch fetches next, `refreshAt`, Unix seconds.
   * In the monitored span it is when the monitor refreshes next: the time its alarm is set for,
   * as the budget or a backoff stretched it, read from the alarm, never computed anew, so a read
   * never moves it. Before the span it is the earliest of the span's start, the idle interval
   * from now (`idleRefreshAt`) and the alarm. The alarm may be a little later than the start, a
   * minute after the trip was stored, and the watch need not wait for it; or earlier, when a
   * refresh in the span delayed the trip so that its span starts later again and a change awaits
   * the next refresh to confirm it, and the watch should not miss that. When no refresh is to
   * come (the trip is not active, or has arrived, or its next try falls at or past the arrival),
   * it is the idle interval from now.
   *
   * The caller reads this trip because the user lists it as active, with generation `gen`. A
   * trip not active, told last by an older generation, missed its start (a request cut short
   * after the listing changed): the read starts its monitor, the one write a read makes.
   */
  async readWithRefresh(
    userId: string,
    gen: number,
  ): Promise<{ timeline: string; refreshAt: number } | null> {
    const now = Date.now();
    let row = this.owned(userId, now);
    if (!row) return null;
    if (row.active !== 1 && row.active_gen < gen) {
      await this.setActive(userId, true, gen);
      row = this.owned(userId, now);
      if (!row) return null;
    }
    const idle = idleRefreshAt(now);
    const legs = (JSON.parse(row.timeline) as Timeline).legs;
    const arrival = lastArrival(legs);
    if (row.active !== 1 || arrival === null || now >= arrival) {
      return { timeline: row.timeline, refreshAt: idle };
    }
    // While the alarm runs, it is consumed: a refresh is under way, due now. An alarm at or past
    // the arrival (a backoff, the budget) is no refresh: none will run.
    const alarm = (await this.ctx.storage.getAlarm()) ?? now;
    if (alarm >= arrival) return { timeline: row.timeline, refreshAt: idle };
    const start = spanStart(legs);
    if (start !== null && now < start) {
      const earliest = Math.min(Math.ceil(start / 1000), Math.ceil(alarm / 1000), idle);
      return { timeline: row.timeline, refreshAt: earliest };
    }
    return { timeline: row.timeline, refreshAt: Math.ceil(alarm / 1000) };
  }

  /**
   * Starts or stops the monitor. Starting it refreshes at once if the trip is within its
   * monitored time and was last fetched longer ago than the interval. `gen` is the user's
   * activation generation the change comes from: one older than the trip has seen is a request
   * overtaken by a newer one, and is ignored, so two activations at once leave one monitor
   * running, the one the user lists as active. False when there is no such trip of `userId`.
   */
  async setActive(userId: string, active: boolean, gen: number): Promise<boolean> {
    const now = Date.now();
    const row = this.owned(userId, now);
    if (!row) return false;
    if (gen < row.active_gen) return true;
    if ((row.active === 1) !== active) {
      // A monitor starts afresh: what an earlier one saw is not a change to act on now.
      this.update(
        `active = ?, failures = 0, retry_at = 0, pending_change = 0, infeasible = 0,
         active_gen = ?`,
        active ? 1 : 0,
        gen,
      );
    } else {
      this.update("active_gen = ?", gen);
    }
    await this.schedule(now);
    return true;
  }

  /** Deletes the trip and everything stored for it. False when there is no such trip of `userId`. */
  async remove(userId: string): Promise<boolean> {
    const row = this.load();
    if (row?.user_id !== userId) return false;
    await this.end();
    return true;
  }

  override async alarm(): Promise<void> {
    const row = this.load();
    if (!row) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const now = Date.now();
    const legs = (JSON.parse(row.timeline) as Timeline).legs;
    if (now >= deleteAt(legs, row.planned_arrival)) {
      // The listing goes first, so the user never lists a trip that has no object behind it. If
      // the user cannot be reached, the trip (no longer served: `owned`) tries again in a minute,
      // until the longest a trip is kept; past that, the user's own alarm drops the listing.
      try {
        await this.user(row.user_id).forgetTrip(row.id);
      } catch (thrown) {
        console.error("trip listing not dropped:", thrown instanceof Error ? thrown.name : "error");
        const last = row.planned_arrival * 1000 + TRIP_KEEP_MAX_MS;
        if (now < last) {
          await this.ctx.storage.setAlarm(Math.min(now + REFRESH_BACKOFF.base, last));
          return;
        }
      }
      await this.end();
      return;
    }
    try {
      if (row.active === 1) {
        const plan = planRefresh(legs, row.attempted_at, row.pending_change === 1, now);
        if (plan && Math.max(plan.at, row.retry_at) <= now) await this.refresh(plan.urgent);
      }
    } finally {
      // Whatever the refresh did, even throw, the next alarm is set: a throw retried by
      // Cloudflare finds the trip tried, and the trip's deletion is never lost.
      await this.schedule(Date.now());
    }
  }

  /** Sets the alarm for the next refresh, or for the deletion when none comes before it. */
  private async schedule(now: number): Promise<void> {
    const row = this.load();
    if (!row) return;
    const legs = (JSON.parse(row.timeline) as Timeline).legs;
    let next = deleteAt(legs, row.planned_arrival);
    if (row.active === 1) {
      const plan = planRefresh(legs, row.attempted_at, row.pending_change === 1, now);
      if (plan) next = Math.min(next, Math.max(plan.at, row.retry_at));
    }
    if ((await this.ctx.storage.getAlarm()) !== next) await this.ctx.storage.setAlarm(next);
  }

  /**
   * One refresh: the budget asked, OJP called once, the timeline stored with `rev` raised if
   * anything but `fetchedAt` changed. Every failure is caught and backs off.
   */
  private async refresh(urgent: boolean): Promise<void> {
    // The user's listing is what is active: a monitor a lost request failed to stop, or of a
    // user since deleted, stops itself here before it spends anything.
    const before = this.load();
    if (!before) return;
    if (!this.ojpCall(Date.now())) {
      // Nothing to call with: no budget spent, and the next try backs off.
      console.warn("trip refresh failed: no API key configured");
      this.failed(Date.now());
      return;
    }
    let listed: { id: string | null; gen: number };
    try {
      listed = await this.user(before.user_id).activeTrip();
    } catch (thrown) {
      console.error("user unreachable:", thrown instanceof Error ? thrown.name : "error");
      this.failed(Date.now());
      return;
    }
    if (listed.id !== before.id) {
      // Stopped only if no activation reached the trip while the user was asked.
      if (this.hasTable()) {
        this.sql.exec(
          "UPDATE trip SET active = 0, pending_change = 0, infeasible = 0 WHERE active_gen = ?",
          before.active_gen,
        );
      }
      return;
    }
    // The checks the alarm made before calling here are made again after the budget answers;
    // a unit the budget counted for a call those then stop is the price of not asking twice.
    let verdict;
    try {
      verdict = await budget(this.env).take(urgent ? "urgent" : "routine");
    } catch (thrown) {
      console.error("budget unreachable:", thrown instanceof Error ? thrown.name : "error");
      this.failed(Date.now());
      return;
    }
    // The clock and the trip as they are now, after the budget answered: the trip may have been
    // deleted, stopped or tried meanwhile, and the minute between calls counts from the call.
    const now = Date.now();
    const row = this.load();
    if (row?.active !== 1 || now - row.attempted_at < REFRESH.urgent) return;
    // Nor past the arrival, if the budget took that long.
    const stored = (JSON.parse(row.timeline) as Timeline).legs;
    if (planRefresh(stored, row.attempted_at, row.pending_change === 1, now) === null) return;
    if (!verdict.allowed) {
      // Stretched, not failed: the next try is when the budget has room again.
      this.update("retry_at = ?", now + verdict.retryAfterSeconds * 1000);
      return;
    }
    // Stamped right before the call: an alarm run again meanwhile finds the trip just tried.
    this.update("attempted_at = ?", now);
    const call = this.ojpCall(now);
    let fetched: Fetched | null;
    try {
      if (!call) throw new OjpError("unavailable", "no API key configured");
      const refine = row.refine === null ? null : (JSON.parse(row.refine) as RefineTrip);
      fetched = refine
        ? await this.refine(call, refine)
        : await this.search(call, JSON.parse(row.query) as ConnectionRef);
    } catch (thrown) {
      if (!(thrown instanceof OjpError || thrown instanceof OjpFormatError)) throw thrown;
      console.warn("trip refresh failed:", failureCause(thrown));
      this.failed(Date.now());
      return;
    }
    if (fetched === null) {
      console.warn("trip refresh: the connection is no longer offered");
      this.failed(Date.now());
      return;
    }
    if (fetched.kind === "unrefinable") {
      console.warn("trip refresh: OJP cannot refine the trip; searching from now on");
      this.update("refine = NULL");
      return;
    }
    let legs: Leg[];
    try {
      legs = compactLegs(fetched.trip);
    } catch (thrown) {
      if (!(thrown instanceof OjpFormatError)) throw thrown;
      console.warn("trip refresh failed:", failureCause(thrown));
      this.failed(Date.now());
      return;
    }
    this.store(fetched, legs);
  }

  /** The refreshed timeline, stored if the trip was not deleted or replaced meanwhile. */
  private store(fetched: { trip: OjpTrip; respondedAt: number }, legs: Leg[]): void {
    const row = this.load();
    if (!row) return;
    const before = JSON.parse(row.timeline) as Timeline;
    keepPositions(before.legs, legs);
    const changed = JSON.stringify(legs) !== JSON.stringify(before.legs);
    const timeline: Timeline = {
      v: 1,
      tripId: before.tripId,
      rev: changed ? before.rev + 1 : before.rev,
      fetchedAt: fetched.respondedAt,
      legs,
    };
    // A trip OJP could not refine stays refreshed by searching; one it refined takes the newest
    // answer's model, or keeps its own when the answer left something out.
    const refine =
      row.refine === null || fetched.trip.refine === undefined
        ? row.refine
        : JSON.stringify(fetched.trip.refine);
    // An infeasible trip (OJP's `Infeasible`: a transfer that cannot be made) has no field in
    // the timeline; a refresh that newly shows one is still a change an alert would act on.
    const infeasible = fetched.trip.infeasible;
    this.update(
      "timeline = ?, refine = ?, failures = 0, retry_at = 0, pending_change = ?, infeasible = ?",
      JSON.stringify(timeline),
      refine,
      alertChange(before.legs, legs) || (infeasible && row.infeasible !== 1) ? 1 : 0,
      infeasible ? 1 : 0,
    );
  }

  /** A refresh failed: the next one waits, longer for each failure in a row. */
  private failed(now: number): void {
    const row = this.load();
    if (!row) return;
    const failures = row.failures + 1;
    const wait = Math.min(REFRESH_BACKOFF.max, REFRESH_BACKOFF.base * 2 ** (failures - 1));
    this.update("failures = ?, retry_at = ?", failures, now + wait);
  }

  private async refine(call: OjpCall, refine: RefineTrip): Promise<Fetched> {
    const root = await postOjp(call, tripRefineRequest(call, writeTripResult(refine)));
    const codes = problems(root);
    if (
      codes.some((code) => REFINE_UNKNOWN_PROBLEMS.has(code)) ||
      descendants(root, "UnknownLegRef").length > 0
    ) {
      return { kind: "unrefinable" };
    }
    const delivery = readTripDelivery(root, "OJPTripRefineDelivery");
    const trip =
      delivery.trips.find((t) => t.id === refine.resultId) ?? delivery.trips[0];
    if (!trip) {
      const why = codes.join(", ") || `${String(delivery.skipped.length)} trips skipped`;
      throw new OjpError("unavailable", `OJP refined nothing: ${why}`);
    }
    return { kind: "trip", trip, respondedAt: delivery.respondedAt };
  }

  private async search(call: OjpCall, query: ConnectionRef): Promise<Fetched | null> {
    const found = await findConnection(call, query);
    return found && { kind: "trip", trip: found.trip, respondedAt: found.respondedAt };
  }

  private ojpCall(now: number): OjpCall | null {
    const apiKey = this.env.OJP_API_KEY;
    if (typeof apiKey !== "string" || apiKey === "") return null;
    return { apiKey, requestorRef: OJP_REQUESTOR_REF, now: new Date(now) };
  }

  private user(userId: string): DurableObjectStub<User> {
    return this.env.USERS.get(this.env.USERS.idFromName(userId));
  }

  /** Deletes everything: the row, and the alarm. */
  private async end(): Promise<void> {
    this.tableReady = false;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
}

/** The `Trip` object of a trip id. */
export function trips(env: Env, tripId: string): DurableObjectStub<Trip> {
  return env.TRIPS.get(env.TRIPS.idFromName(tripId));
}
