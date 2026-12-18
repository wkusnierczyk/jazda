import { version } from "../package.json";

/** The body of `GET /api/health`: liveness and the release this Worker was built from. */
export interface Health {
  status: "ok";
  version: string;
}

function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("cache-control", "no-store");
  return Response.json(body, { ...init, headers });
}

function health(request: Request): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "method not allowed" }, { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const body: Health = { status: "ok", version };
  return json(body);
}

export default {
  fetch(request) {
    const { pathname } = new URL(request.url);
    switch (pathname) {
      case "/api/health":
        return health(request);
      default:
        return json({ error: "not found" }, { status: 404 });
    }
  },
} satisfies ExportedHandler<Env>;
