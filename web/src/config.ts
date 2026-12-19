/**
 * The backend's address, `BACKEND_URL` at build time (`vite.config.ts`).
 *
 * Empty, the default, means the web app's own origin: the app calls `/api/...` on whatever host
 * serves it, so neither the web app's address nor the backend's is written into the build
 * (`docs/development.md`, *The web app*). Otherwise `http(s)://host[:port]` with no path, as the
 * watch app's `BACKEND_URL` is; a backend on another origin must then answer CORS, which the
 * backend does not do yet.
 */
export function parseBackendUrl(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  if (trimmed === "") return "";
  const refuse = () =>
    new Error(`BACKEND_URL must be http(s)://host[:port] with no path, or empty for the web app's own origin: "${trimmed}"`);
  if (!/^https?:\/\/[^/?#\s@]+$/.test(trimmed)) throw refuse();
  // URL() checks the host and port; its origin drops a default port and lowercases the host.
  try {
    return new URL(trimmed).origin;
  } catch {
    throw refuse();
  }
}
