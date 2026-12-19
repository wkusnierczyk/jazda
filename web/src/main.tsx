import { render } from "preact";
import { App } from "./App";
import { createApi } from "./api";
import { registerServiceWorker } from "./register-sw";
import "./styles.css";

const root = document.getElementById("app");
if (root === null) throw new Error("index.html has no #app");

const api = createApi({ baseUrl: __BACKEND_URL__ });
render(<App api={api} version={__APP_VERSION__} />, root);

if (import.meta.env.PROD) void registerServiceWorker();
