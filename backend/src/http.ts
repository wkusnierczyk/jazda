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

function tooLarge(): HttpError {
  return new HttpError(error(413, "body too large"));
}

/**
 * The body as UTF-8 text, read a chunk at a time and given up as soon as it
 * passes `MAX_BODY_BYTES`, so a large body, declared or streamed, is never
 * held whole.
 */
async function readText(request: Request): Promise<string> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) throw tooLarge();
  if (request.body === null) return "";
  // A request body is a byte stream; the runtime's type leaves its chunks untyped.
  const reader = (request.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw badRequest("body is not UTF-8");
  }
}

/** The request's JSON object body; an absent or empty body reads as `{}`. */
export async function readObject(request: Request): Promise<Record<string, unknown>> {
  const text = await readText(request);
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
 * An optional device label: trimmed, 1 to `LABEL_MAX_LENGTH` UTF-16 code
 * units, nothing invisible or unprintable; `fallback` when absent.
 */
export function labelField(body: Record<string, unknown>, fallback: string): string {
  const value = body["label"];
  if (value === undefined) return fallback;
  if (typeof value !== "string") throw badRequest("label must be a string");
  const label = value.trim();
  // Control, format, private-use, unassigned and surrogate code points, and
  // line and paragraph separators, could make one label pass for another,
  // break it over lines, or show as junk in a watch font.
  if (label.length === 0 || label.length > LABEL_MAX_LENGTH || /[\p{C}\p{Zl}\p{Zp}]/u.test(label)) {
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
  return addressBucket(request.headers.get("cf-connecting-ip") ?? "unknown");
}

/**
 * What the per-address limits count: an IPv4 address as it is, an IPv6
 * address as its /64, since one IPv6 host usually holds a whole /64. An
 * IPv4-mapped IPv6 address counts as its IPv4 address.
 */
export function addressBucket(address: string): string {
  if (!address.includes(":")) return address;
  const lower = address.toLowerCase().replace(/%.*$/, "");
  const mapped = /^(?:(?:0{1,4}:){5}|::(?:0{1,4}:)?)ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (mapped?.[1] !== undefined) return mapped[1];
  const [head = "", tail] = lower.split("::", 2);
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const groups =
    tail === undefined
      ? left
      : [
          ...left,
          ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"),
          ...right,
        ];
  const prefix = groups.slice(0, 4).map((group) => (parseInt(group, 16) || 0).toString(16));
  while (prefix.length < 4) prefix.push("0");
  return `${prefix.join(":")}::/64`;
}

export function isoTime(ms: number): string {
  return new Date(ms).toISOString();
}
