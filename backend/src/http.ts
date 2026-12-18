import { LABEL_MAX_LENGTH, MAX_BODY_BYTES } from "./config";

/** A JSON response that no cache keeps. */
export function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("cache-control", "no-store");
  return Response.json(body, { ...init, headers });
}

/** An error response: `{ "error": message }`. */
export function error(status: number, message: string, headers: HeadersInit = {}): Response {
  return json({ error: message }, { status, headers });
}

export function methodNotAllowed(allow: string): Response {
  return error(405, "method not allowed", { allow });
}

export function rateLimited(retryAfterSeconds: number): Response {
  return error(429, "rate limited", { "retry-after": String(retryAfterSeconds) });
}

/** Thrown by the readers below; the router answers it with its response. */
export class HttpError extends Error {
  constructor(readonly response: Response) {
    super(response.statusText);
  }
}

function badRequest(message: string): HttpError {
  return new HttpError(error(400, message));
}

/** The request's JSON object body; an absent or empty body reads as `{}`. */
export async function readObject(request: Request): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) throw new HttpError(error(413, "body too large"));
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    throw new HttpError(error(413, "body too large"));
  }
  if (text.trim() === "") return {};
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw badRequest("body is not JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw badRequest("body is not a JSON object");
  }
  return body as Record<string, unknown>;
}

/** A required string field. */
export function stringField(body: Record<string, unknown>, name: string): string {
  const value = body[name];
  if (typeof value !== "string") throw badRequest(`${name} must be a string`);
  return value;
}

/**
 * An optional device label: trimmed, 1 to `LABEL_MAX_LENGTH` characters, no
 * control characters; `fallback` when absent.
 */
export function labelField(body: Record<string, unknown>, fallback: string): string {
  const value = body["label"];
  if (value === undefined) return fallback;
  if (typeof value !== "string") throw badRequest("label must be a string");
  const label = value.trim();
  if (label.length === 0 || label.length > LABEL_MAX_LENGTH || /\p{Cc}/u.test(label)) {
    throw badRequest(`label must be 1 to ${String(LABEL_MAX_LENGTH)} printable characters`);
  }
  return label;
}

/** The bearer token in the `Authorization` header, if any. Never read from the URL. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (header === null) return null;
  const match = /^Bearer[ ]+(\S+)[ ]*$/i.exec(header);
  return match?.[1] ?? "";
}

/** The client's address as Cloudflare sees it; the same placeholder for all when absent (local runs). */
export function clientAddress(request: Request): string {
  return request.headers.get("cf-connecting-ip") ?? "unknown";
}

export function isoTime(ms: number): string {
  return new Date(ms).toISOString();
}
