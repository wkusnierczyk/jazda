/**
 * A failed call in words, for the screen that made it. The status code decides, never the
 * backend's message (`docs/api.md`, *Conventions*); what a status means depends on the call.
 */
import { ApiError } from "./api";

export type Action =
  | "redeem"
  | "stops"
  | "trips"
  | "follow"
  | "read"
  | "devices"
  | "revoke"
  | "activate"
  | "delete";

/** `30 s`, `2 min`: a `retry-after`, rounded up to a minute past 90 s. */
export function wait(seconds: number | undefined): string {
  if (seconds === undefined || seconds <= 0) return "a moment";
  if (seconds <= 90) return `${String(Math.ceil(seconds))} s`;
  return `${String(Math.ceil(seconds / 60))} min`;
}

const SPECIFIC: Partial<Record<Action, Partial<Record<number, string>>>> = {
  redeem: {
    400: "The server refused the code or this browser's name. Check the code on the watch, and use a plainer name.",
    403: "This browser cannot pair a watch with its current pairing.",
    404:
      "That code is not valid: it expired, was mistyped, or was used already. Check the code on the watch. " +
      "If the watch still shows this code and you typed it right, someone else may have entered it first: " +
      "unpair the watch on the watch itself and pair it again.",
  },
  stops: {
    400: "Type 2 to 64 characters of a stop's name.",
  },
  trips: {
    400: "The timetable does not cover that time, or the two stops are the same place. Change the time or a stop.",
    404: "The timetable does not know one of the stops. Search for the stops again.",
  },
  follow: {
    400: "That connection cannot be stored. Search again.",
    404: "That connection is no longer offered, or it has ended. Search again.",
    409: "You keep 10 trips, the most allowed. Delete one under Trip, then try again.",
  },
  activate: {
    404: "That trip no longer exists, or it has ended.",
  },
  delete: {
    404: "That trip no longer exists.",
  },
  revoke: {
    404: "That device is no longer paired.",
  },
};

export function explain(error: unknown, action: Action): string {
  if (!(error instanceof ApiError)) return "Something went wrong in the web app. Reload the page and try again.";
  const specific = SPECIFIC[action]?.[error.status];
  if (specific !== undefined) return specific;
  if (action === "redeem" && error.status === 503) {
    return `The server could not finish pairing. Try the same code again in ${wait(error.retryAfter)}.`;
  }
  switch (error.status) {
    case 0:
      return "No answer from the server. Check the connection and try again.";
    case 401:
      return "This browser is no longer paired. Pair it again with a code from your watch.";
    case 403:
      return "This device may not do that.";
    case 429:
      return `Too many requests. Try again in ${wait(error.retryAfter)}.`;
    case 502:
      return "The timetable service did not answer properly. Try again.";
    case 503:
      return `The service is busy. Try again in ${wait(error.retryAfter)}.`;
    default:
      return error.status >= 500
        ? "The server failed. Try again later."
        : `The request was refused (HTTP ${String(error.status)}).`;
  }
}
