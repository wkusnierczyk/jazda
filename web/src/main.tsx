import { render } from "preact";
import { App } from "./App";
import { createApi } from "./api";
import { createBackend } from "./backend";
import { registerServiceWorker } from "./register-sw";
import { Session } from "./session";
import { openTokenStore } from "./token-store";
import "./styles.css";

const root = document.getElementById("app");
if (root === null) throw new Error("index.html has no #app");

async function start(element: HTMLElement): Promise<void> {
  const session = await Session.open(await openTokenStore());
  const api = createApi({ baseUrl: __BACKEND_URL__, token: () => session.token });
  render(<App backend={createBackend(session.guard(api))} session={session} version={__APP_VERSION__} />, element);
}

void start(root);

if (import.meta.env.PROD) void registerServiceWorker();
