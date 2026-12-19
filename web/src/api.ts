/**
 * The backend client: the one way the web app talks to anything (`docs/api.md`).
 *
 * JSON in and out; the device token, when there is one, in `Authorization: Bearer`, never in the
 * URL, since URLs end up in logs; no cookies and no HTTP cache, as the backend answers `no-store`.
 * Every failure is an `ApiError` with the status code, which is what a caller acts on
 * (`docs/api.md`, *Conventions*): `0` for no usable answer, which is no answer at all (none
 * within `REQUEST_TIMEOUT_MS` included, so a weak signal never leaves a call hanging), or a
 * success whose body is cut off or is not JSON (a captive portal's login page on a train's Wi-Fi
 * answers `200`), so that a success code never comes with a failure.
 */

/** The body of `GET /api/health`, as the backend writes it. */
export interface Health {
  status: "ok";
  version: string;
}

export class ApiError extends Error {
  /** The HTTP status, or 0 for no usable answer: none (offline, DNS, refused), or an unreadable success. */
  readonly status: number;
  /** Seconds to wait, from `retry-after` on a `429` or a `503`; undefined when not given. */
  readonly retryAfter: number | undefined;

  constructor(status: number, message: string, retryAfter?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = "ApiError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export type Method = "GET" | "POST" | "PUT" | "DELETE";

/**
 * How long a call may take, answer and body: longer than the backend's own wait on open data
 * (`OJP_TIMEOUT_MS`, 10 s), so a slow trip search still arrives, short enough that a weak signal
 * ends in an error the screen can show rather than a spinner for minutes.
 */
export const REQUEST_TIMEOUT_MS = 20_000;

export interface ApiOptions {
  /** The backend's origin, or empty for the web app's own (`src/config.ts`). */
  baseUrl: string;
  /** The device token, read at each request; undefined before the web app is paired. */
  token?: () => string | undefined;
  /** For tests; the browser's `fetch` by default. */
  fetch?: typeof fetch;
  /** For tests; `REQUEST_TIMEOUT_MS` by default. */
  timeoutMs?: number;
}

export interface Api {
  /** One call; `path` starts with `/api/`. Resolves to the JSON body, or undefined for a `204`. */
  request<T>(method: Method, path: string, body?: unknown): Promise<T>;
  health(): Promise<Health>;
}

function retryAfterSeconds(response: Response): number | undefined {
  const value = response.headers.get("retry-after");
  if (value === null || !/^\d+$/.test(value.trim())) return undefined;
  return Number(value.trim());
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
      return body.error;
    }
  } catch {
    // Not JSON: the status says what happened.
  }
  return `HTTP ${String(response.status)}`;
}

export function createApi(options: ApiOptions): Api {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));

  async function request<T>(method: Method, path: string, body?: unknown): Promise<T> {
    if (!path.startsWith("/api/")) {
      throw new Error(`the web app calls the backend's /api/ only: ${path}`);
    }
    const headers = new Headers({ accept: "application/json" });
    const token = options.token?.();
    if (token !== undefined && token !== "") headers.set("authorization", `Bearer ${token}`);
    // One timer for the whole call, the answer and its body: an abort ends either.
    const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      abort.abort(new Error(`no answer within ${String(timeoutMs / 1000)} s`));
    }, timeoutMs);
    const init: RequestInit = { method, headers, credentials: "omit", cache: "no-store", signal: abort.signal };
    if (body !== undefined) {
      headers.set("content-type", "application/json");
      init.body = JSON.stringify(body);
    }
    try {
      return await call<T>(path, init, abort.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  async function call<T>(path: string, init: RequestInit, signal: AbortSignal): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(options.baseUrl + path, init);
    } catch (cause) {
      // An abort rejects with the reason given to it: the timeout's message.
      const reason: unknown = signal.aborted ? signal.reason : cause;
      throw new ApiError(0, reason instanceof Error ? reason.message : "no answer from the backend", undefined, {
        cause,
      });
    }
    if (!response.ok) {
      throw new ApiError(response.status, await errorMessage(response), retryAfterSeconds(response));
    }
    if (response.status === 204) return undefined as T;
    try {
      return (await response.json()) as T;
    } catch (cause) {
      throw new ApiError(
        0,
        `unreadable answer (HTTP ${String(response.status)}): ${cause instanceof Error ? cause.message : "not JSON"}`,
        undefined,
        { cause },
      );
    }
  }

  return {
    request,
    health: () => request<Health>("GET", "/api/health"),
  };
}
