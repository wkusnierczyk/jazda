/**
 * `vite preview` of the build with the fake backend (`test/fake-backend.ts`) answering `/api/` on
 * the same origin, for the end-to-end runs and the screenshots (`npm run e2e`). Sample data only.
 * The fake's clock is fixed on the contract fixtures' day, as the browser's is in the runs
 * (`e2e/fake.spec.ts`), so the times on screen are the fixtures'.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, mergeConfig, type Plugin } from "vite";
import base from "../vite.config.ts";
import { FakeBackend } from "../test/fake-backend.ts";
import { FAKE_NOW } from "./clock.ts";

function fakeBackend(): Plugin {
  let fake = new FakeBackend({ now: () => FAKE_NOW });
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const url = `http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`;
    // A test resets the fake between runs.
    if (req.url === "/api/__reset" && req.method === "POST") {
      fake = new FakeBackend({ now: () => FAKE_NOW });
      res.statusCode = 204;
      res.end();
      return;
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(name, value);
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
    const answer = await fake.handle(new Request(url, { method: req.method ?? "GET", headers, ...(body === undefined ? {} : { body }) }));
    res.statusCode = answer.status;
    answer.headers.forEach((value, name) => {
      res.setHeader(name, value);
    });
    res.end(Buffer.from(await answer.arrayBuffer()));
  };
  return {
    name: "jazda-fake-backend",
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith("/api/") !== true) {
          next();
          return;
        }
        handle(req, res).catch(next);
      });
    },
  };
}

export default defineConfig((env) =>
  mergeConfig(typeof base === "function" ? base(env) : base, {
    plugins: [fakeBackend()],
    preview: { proxy: {} },
  }),
);
