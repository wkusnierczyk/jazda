import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App";
import { type Api, ApiError, type Health } from "../src/api";

function apiAnswering(health: () => Promise<Health>): Api {
  return {
    health,
    request: () => Promise.reject(new Error("not used")),
  };
}

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
});

async function show(api: Api): Promise<void> {
  await act(async () => {
    render(<App api={api} version="0.0.0" />, root);
    await Promise.resolve();
  });
}

describe("App", () => {
  it("shows the name and the web app's version", async () => {
    await show(apiAnswering(() => new Promise(() => undefined)));
    expect(root.querySelector("h1")?.textContent).toBe("Jazda");
    expect(root.querySelector("footer")?.textContent).toBe("Jazda web 0.0.0");
    expect(root.querySelector('[role="status"]')?.getAttribute("data-state")).toBe("checking");
  });

  it("shows the backend's version when it answers", async () => {
    await show(apiAnswering(() => Promise.resolve({ status: "ok", version: "0.0.0" })));
    const status = root.querySelector('[role="status"]');
    expect(status?.getAttribute("data-state")).toBe("up");
    expect(status?.textContent).toContain("Backend 0.0.0");
  });

  it("says so when the backend does not answer", async () => {
    await show(apiAnswering(() => Promise.reject(new ApiError(0, "Failed to fetch"))));
    expect(root.querySelector('[role="status"]')?.getAttribute("data-state")).toBe("down");
  });
});
