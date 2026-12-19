import { useEffect, useState } from "preact/hooks";
import type { Api } from "./api";

/** What the shell knows of the backend: still asking, its version, or that it did not answer. */
export type BackendState = { kind: "checking" } | { kind: "up"; version: string } | { kind: "down" };

export interface AppProps {
  api: Api;
  version: string;
}

/**
 * The shell: the name, the backend's state and the web app's version. The screens (pair a watch,
 * plan a trip, make it active, the devices) are #23's and go inside `<main>`.
 */
export function App({ api, version }: AppProps) {
  const [backend, setBackend] = useState<BackendState>({ kind: "checking" });

  useEffect(() => {
    let current = true;
    api.health().then(
      (health) => {
        if (current) setBackend({ kind: "up", version: health.version });
      },
      () => {
        if (current) setBackend({ kind: "down" });
      },
    );
    return () => {
      current = false;
    };
  }, [api]);

  return (
    <div class="shell">
      <header class="bar">
        <h1>Jazda</h1>
      </header>
      <main>
        <p>Plan a trip here; your watch follows it.</p>
        <p class="status" role="status" data-state={backend.kind}>
          {backend.kind === "checking" && "Reaching the backend…"}
          {backend.kind === "up" && `Backend ${backend.version} is up.`}
          {backend.kind === "down" && "The backend does not answer. Check the connection."}
        </p>
      </main>
      <footer>Jazda web {version}</footer>
    </div>
  );
}
