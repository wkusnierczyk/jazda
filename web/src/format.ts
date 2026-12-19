/**
 * Times as the screens show them. Every trip is in Switzerland, so its times are shown in Swiss
 * time, as the stations' boards show them, whatever zone the phone is set to; a time the user
 * enters is read in Swiss time too.
 */

export const ZONE = "Europe/Zurich";

const clockFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const dayFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: ZONE,
  weekday: "short",
  day: "numeric",
  month: "short",
});

const partsFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** `06:42`, Swiss time, from Unix seconds. */
export function clock(seconds: number): string {
  return clockFormat.format(seconds * 1000);
}

/** The Swiss calendar date of an instant, `YYYY-MM-DD`. */
function swissDate(ms: number): string {
  return swissWallTime(ms).slice(0, 10);
}

/** The calendar day after `YYYY-MM-DD`: by the calendar, not 24 hours on, which a change of the clocks would miss. */
function nextDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** The Swiss wall time of an instant, `YYYY-MM-DDTHH:mm:ss`. */
function swissWallTime(ms: number): string {
  const parts: Record<string, string> = {};
  for (const part of partsFormat.formatToParts(ms)) parts[part.type] = part.value;
  const get = (type: string) => parts[type] ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}`;
}

/** `Today`, `Tomorrow`, or `Thu 12 Mar`: the Swiss day of `seconds`, seen from `nowMs`. */
export function day(seconds: number, nowMs: number): string {
  const date = swissDate(seconds * 1000);
  if (date === swissDate(nowMs)) return "Today";
  if (date === nextDate(swissDate(nowMs))) return "Tomorrow";
  return dayFormat.format(seconds * 1000);
}

/** `45 min`, `1 h`, `1 h 39 min`. */
export function duration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${String(m)} min`;
  const rest = m % 60;
  return rest === 0 ? `${String(Math.floor(m / 60))} h` : `${String(Math.floor(m / 60))} h ${String(rest)} min`;
}

/** Whole minutes from `planned` to `expected`, rounded; negative when early. */
export function delayMinutes(planned: number, expected: number): number {
  return Math.round((expected - planned) / 60);
}

/** `+3 min`, `−2 min`, or the empty string on time. */
export function delayText(minutes: number): string {
  if (minutes === 0) return "";
  return minutes > 0 ? `+${String(minutes)} min` : `−${String(-minutes)} min`;
}

/** The value a `datetime-local` input shows for an instant: its Swiss wall time, to the minute. */
export function toSwissInput(ms: number): string {
  return swissWallTime(ms).slice(0, 16);
}

/** The offset of Swiss time from UTC at an instant, in milliseconds. */
function swissOffset(ms: number): number {
  const wall = swissWallTime(ms);
  return Date.parse(`${wall}Z`) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant, as ISO 8601 in UTC, of a Swiss wall time from a `datetime-local` input
 * (`YYYY-MM-DDTHH:mm`); undefined when it is not one. A time the clocks skip in spring is read as
 * the hour after; a time they repeat in autumn as its first occurrence.
 */
export function fromSwissInput(value: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return undefined;
  const asUtc = Date.parse(`${value}:00Z`);
  if (Number.isNaN(asUtc) || new Date(asUtc).toISOString().slice(0, 16) !== value) return undefined;
  // The offsets a day before and a day after: around a change of the clocks, they differ.
  const before = asUtc - swissOffset(asUtc - 86_400_000);
  const after = asUtc - swissOffset(asUtc + 86_400_000);
  const fits = [before, after].filter((instant) => toSwissInput(instant) === value);
  // Repeated in autumn: the earlier. Skipped in spring: none fits, and the offset before the change
  // reads it as the hour after.
  return new Date(fits.length > 0 ? Math.min(...fits) : before).toISOString();
}

/** `just now`, `5 min ago`, `2 h ago`, `3 days ago`, from an age in seconds. */
export function ago(seconds: number): string {
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${String(hours)} h ago`;
  return `${String(Math.floor(hours / 24))} days ago`;
}
