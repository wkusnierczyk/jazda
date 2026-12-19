import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../src/api";
import { App } from "../src/App";
import { createBackend } from "../src/backend";
import type { Leg } from "../src/model";
import { consequence, Settings } from "../src/screens/Settings";
import { Session } from "../src/session";
import { memoryStore, type TokenStore } from "../src/token-store";
import { FakeBackend, fixture, SAMPLE_CODE, SECOND_CODE } from "./fake-backend";

// The screens against the fake backend: the whole app, from pairing to the active trip, as a user
// drives it. Sample data only (the contract's fixtures). The clock is fixed on the fixtures' day,
// 2026-03-12 at 07:20 Swiss time, 24 minutes before the transfer fixture's first departure.

const NOW = Date.parse("2026-03-12T06:20:00Z");
let current = NOW;
const clock = () => current;

let root: HTMLElement;
let fake: FakeBackend;
let store: TokenStore;
let session: Session;

beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
  location.hash = "";
  current = NOW;
  fake = new FakeBackend({ now: clock });
  store = memoryStore();
});

afterEach(() => {
  render(null, root);
  root.remove();
});

/** Lets the fake's answers and the renders they cause settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function start(token?: string): Promise<void> {
  if (token !== undefined) await store.save(token);
  session = await Session.open(store);
  const api = createApi({ baseUrl: "", fetch: fake.fetch, token: () => session.token });
  await act(() => {
    render(<App backend={createBackend(session.guard(api))} session={session} version="0.0.0" clock={clock} />, root);
  });
  await settle();
}

const text = () => root.textContent;
const heading = () => root.querySelector("h1")?.textContent;
const alert = () => root.querySelector('[role="alert"]')?.textContent;

function button(name: string, within: ParentNode = root): HTMLButtonElement {
  const all = [...within.querySelectorAll("button")];
  const found = all.find((b) => b.textContent.trim() === name || b.getAttribute("aria-label") === name);
  if (found === undefined) throw new Error(`no button ${name} in: ${all.map((b) => b.textContent).join(" | ")}`);
  return found;
}

async function click(target: HTMLElement): Promise<void> {
  await act(() => {
    target.click();
  });
  await settle();
}

async function type(field: HTMLInputElement, value: string): Promise<void> {
  await act(() => {
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function input(name: string): HTMLInputElement {
  const found = root.querySelector<HTMLInputElement>(`input[name="${name}"]`);
  if (found === null) throw new Error(`no input ${name}`);
  return found;
}

function formOf(name: string): HTMLFormElement {
  const form = input(name).form;
  if (form === null) throw new Error(`input ${name} is in no form`);
  return form;
}

async function submit(name: string): Promise<void> {
  await act(() => {
    formOf(name).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await settle();
}

async function choose(value: string): Promise<void> {
  const radio = root.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`);
  if (radio === null) throw new Error(`no radio ${value}`);
  await click(radio);
}

async function go(hash: string): Promise<void> {
  await act(() => {
    location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await settle();
}

describe("pairing", () => {
  it("shows only the pairing screen to an unpaired browser", async () => {
    await start();
    expect(heading()).toBe("Pair a watch");
    expect(root.querySelector("nav")).toBeNull();
    expect(root.querySelector("footer")?.textContent).toBe("Jazda web 0.0.0");
  });

  it("pairs with the watch's code, keeps the token and opens Plan", async () => {
    await start();
    await type(input("code"), "k7m-3qx");
    await type(input("label"), "Sample phone");
    await submit("code");
    expect(fake.calls[0]).toMatchObject({ path: "/api/pairings/redeem", body: { code: SAMPLE_CODE, label: "Sample phone" } });
    expect(await store.load()).toMatch(/^jz1\./);
    expect(session.paired).toBe(true);
    expect(location.hash).toBe("#plan");
    expect(heading()).toBe("Plan");
    expect(text()).toContain("Paired with Sample watch");
  });

  it("refuses a name the backend would refuse, before calling it", async () => {
    await start();
    await type(input("code"), SAMPLE_CODE);
    await type(input("label"), "Sample\u200dphone");
    await submit("code");
    expect(fake.calls).toHaveLength(0);
    expect(alert()).toContain("characters that show");
  });

  it("marks and focuses the field an error is about", async () => {
    await start();
    await type(input("code"), SAMPLE_CODE);
    await type(input("label"), "Sample\u2028phone");
    await submit("code");
    expect(input("label").getAttribute("aria-invalid")).toBe("true");
    expect(input("label").getAttribute("aria-describedby")).toBe("pair-error");
    expect(document.activeElement).toBe(input("label"));
    expect(input("code").getAttribute("aria-invalid")).toBeNull();
  });

  it("refuses a code of the wrong form without calling the backend", async () => {
    await start();
    await type(input("code"), "K7M3Q0");
    await submit("code");
    expect(fake.calls).toHaveLength(0);
    expect(alert()).toContain("without 0, 1, I, L, O or U");
  });

  it("says what a refused code means", async () => {
    await start();
    await type(input("code"), "ABC234");
    await submit("code");
    expect(alert()).toContain("someone else may have entered it first");
    expect(session.paired).toBe(false);
  });

  it("pairs another watch from Settings, with this browser's token", async () => {
    const token = fake.seedPaired();
    await start(token);
    await go("#settings");
    await click(button("Pair another watch"));
    expect(heading()).toBe("Pair another watch");
    expect(root.querySelector('input[name="label"]')).toBeNull();
    await type(input("code"), SECOND_CODE);
    await submit("code");
    expect(fake.calls.find((c) => c.path === "/api/pairings/redeem")?.token).toBe(token);
    expect(location.hash).toBe("#settings");
    expect(text()).toContain("Second watch joined");
    expect([...root.querySelectorAll(".device")].map((d) => d.querySelector("strong")?.textContent)).toContain(
      "Second watch",
    );
  });
});

describe("planning", () => {
  async function pickStop(field: "from" | "to", query: string, choice: string): Promise<void> {
    await type(input(field), query);
    await submit(field);
    await click(button(choice, formOf(field)));
  }

  it("finds two stops, lists the connections and follows the one picked", async () => {
    await start(fake.seedPaired());
    await go("#plan");
    expect(button("Find connections").disabled).toBe(true);
    await pickStop("from", "Linden", "Lindenau");
    await pickStop("to", "Oberwil", "Oberwil");
    expect(input("from").value).toBe("Lindenau");
    expect(fake.calls.filter((c) => c.path === "/api/stops/search").map((c) => c.body)).toEqual([
      { query: "Linden" },
      { query: "Oberwil" },
    ]);

    await click(button("Find connections"));
    const search = fake.calls.find((c) => c.path === "/api/trips/search");
    expect(search?.body).toEqual({ from: "sample:1101", to: "sample:1105", arriveBy: false });
    const cards = [...root.querySelectorAll<HTMLButtonElement>("button.connection")];
    expect(cards).toHaveLength(3);
    const first = cards[0]?.textContent;
    expect(first).toContain("07:42");
    expect(first).toContain("09:21");
    expect(first).toContain("1 h 39 min");
    expect(first).toContain("IC 41 to Bergdorf, RE 17 to Oberwil");
    expect(first).toContain("Change at Bergdorf: 6 min to spare");
    expect(first).toContain("Leaves 2 min late");
    expect(cards[1]?.textContent).toContain("1 min to spare, tight");

    expect(button("Pick a connection").disabled).toBe(true);
    const second = cards[1];
    if (second === undefined) throw new Error("no second card");
    await click(second);
    expect(second.getAttribute("aria-pressed")).toBe("true");
    await click(button("Follow on the watch"));
    expect(fake.calls.find((c) => c.path === "/api/trips" && c.method === "POST")?.body).toEqual({
      ref: "conn-30",
      active: true,
    });
    expect(location.hash).toBe("#trip");
    expect(heading()).toBe("Trip");
    expect(text()).toContain("Lindenau → Oberwil");
  });

  it("drops the answer to a search whose stops changed while it was out", async () => {
    await start(fake.seedPaired());
    await go("#plan");
    await pickStop("from", "Linden", "Lindenau");
    await pickStop("to", "Oberwil", "Oberwil");
    const release = fake.hold("POST", "/api/trips/search");
    await click(button("Find connections"));
    await pickStop("to", "Seewil", "Seewil");
    release();
    await settle();
    expect(root.querySelectorAll("button.connection")).toHaveLength(0);
  });

  it("clears the connections when the time changes", async () => {
    await start(fake.seedPaired());
    await go("#plan");
    await pickStop("from", "Linden", "Lindenau");
    await pickStop("to", "Oberwil", "Oberwil");
    await click(button("Find connections"));
    expect(root.querySelectorAll("button.connection")).toHaveLength(3);
    await choose("depart");
    expect(root.querySelectorAll("button.connection")).toHaveLength(0);
  });

  it("searches from a time entered in Swiss time, arriving by it", async () => {
    await start(fake.seedPaired());
    await go("#plan");
    await pickStop("from", "Linden", "Lindenau");
    await pickStop("to", "Oberwil", "Oberwil");
    await choose("arrive");
    expect(input("at").value).toBe("2026-03-12T07:20");
    await type(input("at"), "2026-03-12T09:30");
    await click(button("Find connections"));
    expect(fake.calls.find((c) => c.path === "/api/trips/search")?.body).toEqual({
      from: "sample:1101",
      to: "sample:1105",
      at: "2026-03-12T08:30:00.000Z",
      arriveBy: true,
    });
  });

  it("says when no stop matches, and when the search is refused", async () => {
    await start(fake.seedPaired());
    await go("#plan");
    await type(input("from"), "Nowhere");
    await submit("from");
    expect(text()).toContain("No stop matches");
    fake.failNext("POST", "/api/stops/search", 429, 300);
    await submit("from");
    expect(alert()).toBe("Too many requests. Try again in 5 min.");
  });

  it("drops a failed follow's message once the search has changed", async () => {
    await start(fake.seedPaired());
    await go("#plan");
    await pickStop("from", "Linden", "Lindenau");
    await pickStop("to", "Oberwil", "Oberwil");
    await click(button("Find connections"));
    const card = root.querySelector<HTMLButtonElement>("button.connection");
    if (card === null) throw new Error("no card");
    await click(card);
    fake.failNext("POST", "/api/trips", 404);
    const release = fake.hold("POST", "/api/trips");
    await click(button("Follow on the watch"));
    await choose("depart");
    await click(button("Find connections"));
    expect(root.querySelectorAll("button.connection")).toHaveLength(3);
    release();
    await settle();
    expect(alert()).toBeUndefined();
    expect(text()).not.toContain("Sending");
  });

  it("says when the connection is gone, or the trip limit is reached", async () => {
    await start(fake.seedPaired());
    await go("#plan");
    await pickStop("from", "Linden", "Lindenau");
    await pickStop("to", "Oberwil", "Oberwil");
    await click(button("Find connections"));
    const card = root.querySelector<HTMLButtonElement>("button.connection");
    if (card === null) throw new Error("no card");
    await click(card);
    fake.failNext("POST", "/api/trips", 404);
    await click(button("Follow on the watch"));
    expect(alert()).toContain("no longer offered");
    fake.failNext("POST", "/api/trips", 409);
    await click(button("Follow on the watch"));
    expect(alert()).toContain("Delete one under Trip");
    expect(location.hash).toBe("#plan");
  });
});

describe("the active trip", () => {
  it("offers to plan a trip when none is followed", async () => {
    await start(fake.seedPaired());
    expect(heading()).toBe("Trip");
    expect(text()).toContain("No trip is being followed");
    await click(button("Plan a trip"));
    expect(location.hash).toBe("#plan");
  });

  it("shows each leg: the walk, the rides with their delays, and the change", async () => {
    const token = fake.seedPaired();
    fake.seedTrip(fixture("transfer").legs, true, Math.floor(NOW / 1000) - 60);
    await start(token);
    const legs = [...root.querySelectorAll(".legs > li")].map((li) => li.textContent);
    expect(legs[0]).toBe("Walk to Lindenau · 9 minleave by 07:35");
    expect(legs[1]).toContain("IC 41 to Seeburg");
    expect(legs[1]).toContain("+2 min");
    expect(legs[1]).toContain("Lindenau · Pl 7");
    const delayed = root.querySelectorAll(".legs > li")[1];
    expect(delayed?.querySelector(".planned")?.textContent).toBe("07:42");
    expect(delayed?.querySelector(".time .late")?.textContent).toBe("07:44");
    expect(delayed?.querySelector(".visually-hidden")?.textContent).toBe("planned 07:42, now ");
    expect(legs[2]).toContain("Change at Bergdorf · Pl 4 → Pl 11");
    expect(legs[2]).toContain("Enough time");
    expect(legs[2]).toContain("6 min to spare");
    expect(legs[2]).toContain("Held on 94 % of recent days");
    expect(legs[3]).toContain("RE 17 to Oberwil");
    expect(legs[3]).toContain("on time");
    const badge = root.querySelector(".age");
    expect(badge?.textContent).toBe("Updated 1 min ago");
    expect(badge?.classList.contains("live")).toBe(true);
  });

  it("says a ride has no live data", async () => {
    const token = fake.seedPaired();
    fake.seedTrip(fixture("no-live-data").legs, true);
    await start(token);
    expect(root.querySelector(".legs")?.textContent).toContain("no live data");
  });

  it("warns when the trip no longer works, and offers to plan again", async () => {
    const token = fake.seedPaired();
    const missed: Leg[] = fixture("transfer").legs.map((leg) =>
      leg.kind === "transfer" ? { ...leg, marginMin: -2 } : leg,
    );
    fake.seedTrip(missed, true);
    await start(token);
    const banner = root.querySelector<HTMLElement>(".banner");
    if (banner === null) throw new Error("no banner");
    expect(banner.textContent).toContain("The change at Bergdorf is missed.");
    expect(root.querySelector(".card.transfer.state-missed")?.textContent).toContain("Short by 2 min");
    await click(button("Plan again", banner));
    expect(location.hash).toBe("#plan");
  });

  it("stops following the trip, lists it, and follows it again or deletes it", async () => {
    const token = fake.seedPaired();
    fake.seedTrip(fixture("transfer").legs, true);
    await start(token);
    await click(button("Stop following this trip"));
    expect(fake.calls.find((c) => c.method === "PUT")?.body).toEqual({ id: null });
    expect(text()).toContain("No trip is being followed");
    expect(text()).toContain("Other stored trips");
    await click(button("Follow"));
    expect(root.querySelector(".legs")).not.toBeNull();
    await click(button("Stop following this trip"));
    await click(button("Delete the trip Lindenau to Oberwil"));
    expect(fake.trips).toHaveLength(1);
    const confirm = root.querySelector<HTMLElement>(".confirm");
    if (confirm === null) throw new Error("no confirmation");
    expect(confirm.textContent).toContain("cannot be brought back");
    await click(button("Delete", confirm));
    expect(fake.trips).toHaveLength(0);
    expect(text()).not.toContain("Other stored trips");
  });

  it("reads again after following a trip while a read was out, so the older answer is not the last", async () => {
    const token = fake.seedPaired();
    fake.seedTrip(fixture("transfer").legs, false);
    const release = fake.hold("GET", "/api/trips/active");
    await start(token);
    await click(button("Follow"));
    release();
    await settle();
    expect(root.querySelector(".legs")).not.toBeNull();
    expect(text()).not.toContain("No trip is being followed");
  });

  it("keeps a failed read's backoff when a read is asked for while it is out", async () => {
    const token = fake.seedPaired();
    fake.seedTrip(fixture("transfer").legs, false);
    fake.failNext("GET", "/api/trips/active", 429, 300);
    const release = fake.hold("GET", "/api/trips/active");
    await start(token);
    await click(button("Follow"));
    release();
    await settle();
    expect(alert()).toContain("Try again in 5 min");
    expect(fake.calls.filter((c) => c.path === "/api/trips/active" && c.method === "GET")).toHaveLength(1);
  });

  it("counts the data's age from when a newly followed trip was first shown", async () => {
    const token = fake.seedPaired();
    fake.seedTrip(fixture("transfer").legs, true, Math.floor(NOW / 1000));
    // Another stored trip, not refreshed while it was not followed.
    fake.seedTrip(fixture("transfer").legs, false, Math.floor(NOW / 1000) - 30 * 60);
    await start(token);
    // 20 minutes on: 4 minutes before the expected departure, in the 5-minute window.
    current = NOW + 20 * 60_000;
    await click(button("Stop following this trip"));
    const older = root.querySelectorAll(".other-trip")[1];
    if (older === undefined) throw new Error("no second stored trip");
    await click(button("Follow", older));
    const badge = root.querySelector(".age");
    expect(badge?.textContent).toBe("Updated 50 min ago");
    expect(badge?.classList.contains("live")).toBe(true);
  });

  it("counts the age afresh when the same trip is followed again after a while", async () => {
    const token = fake.seedPaired();
    fake.seedTrip(fixture("transfer").legs, true, Math.floor(NOW / 1000));
    await start(token);
    await click(button("Stop following this trip"));
    current = NOW + 20 * 60_000;
    await click(button("Follow"));
    expect(root.querySelector(".age")?.classList.contains("live")).toBe(true);
  });

  it("reads again at once after a successful action, ending a failure's backoff the backend did not ask for", async () => {
    const token = fake.seedPaired();
    fake.seedTrip(fixture("transfer").legs, false);
    fake.failNext("GET", "/api/trips/active", 502);
    await start(token);
    expect(alert()).toContain("timetable service");
    await click(button("Follow"));
    expect(root.querySelector(".legs")).not.toBeNull();
    expect(alert()).toBeUndefined();
  });

  it("keeps a failed follow's message after the next read", async () => {
    const token = fake.seedPaired();
    fake.seedTrip(fixture("transfer").legs, false);
    await start(token);
    fake.failNext("PUT", "/api/trips/active", 404);
    await click(button("Follow"));
    expect(alert()).toContain("no longer exists, or it has ended");
    expect(fake.calls.filter((c) => c.path === "/api/trips/active" && c.method === "GET").length).toBeGreaterThan(1);
  });

  it("tells a version of the timeline it cannot read", async () => {
    const token = fake.seedPaired();
    fake.seedTrip(fixture("direct").legs, true);
    const trip = fake.trips[0];
    if (trip === undefined) throw new Error("no trip");
    trip.timeline = { ...trip.timeline, v: 2 };
    await start(token);
    expect(text()).toContain("needs a newer version of the web app");
  });

  it("says when the read fails", async () => {
    const token = fake.seedPaired();
    fake.failNext("GET", "/api/trips/active", 502);
    await start(token);
    expect(alert()).toContain("timetable service");
  });
});

describe("devices", () => {
  it("lists the devices and unpairs the watch after a confirmation", async () => {
    await start(fake.seedPaired("Sample phone"));
    await go("#settings");
    const devices = [...root.querySelectorAll(".device")].map((d) => d.textContent);
    expect(devices[0]).toContain("Sample phone");
    expect(devices[0]).toContain("This browser");
    expect(devices[1]).toContain("Sample watch");
    expect(devices[1]).toContain("Watch app");
    expect(devices[1]).toContain("last seen 5 min ago");
    await click(button("Unpair Sample watch"));
    expect(text()).toContain("The watch stops showing trips until it is paired again.");
    expect(document.activeElement?.textContent).toBe("Keep");
    await click(button("Keep"));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Unpair Sample watch");
    await click(button("Unpair Sample watch"));
    expect(fake.devices).toHaveLength(2);
    const confirm = root.querySelector<HTMLElement>(".confirm");
    if (confirm === null) throw new Error("no confirmation");
    await click(button("Unpair", confirm));
    expect(fake.devices).toHaveLength(1);
    expect(root.querySelectorAll(".device")).toHaveLength(1);
  });

  it("warns that unpairing the last device deletes the trips, and unpairing itself returns to pairing", async () => {
    const token = fake.seedPaired("Sample phone");
    fake.devices.splice(1, 1);
    await start(token);
    await go("#settings");
    await click(button("Unpair Sample phone"));
    expect(text()).toContain("This is the last paired device");
    const confirm = root.querySelector<HTMLElement>(".confirm");
    if (confirm === null) throw new Error("no confirmation");
    await click(button("Unpair", confirm));
    expect(session.paired).toBe(false);
    expect(await store.load()).toBeUndefined();
    expect(heading()).toBe("Pair a watch");
    expect(text()).toContain("This browser is unpaired.");
  });

  it("returns to pairing, saying why, when the backend no longer knows the token", async () => {
    const token = fake.seedPaired();
    await start(token);
    fake.devices.length = 0;
    await go("#settings");
    expect(session.paired).toBe(false);
    expect(heading()).toBe("Pair a watch");
    expect(text()).toContain("unpaired from another device");
  });

  it("counts only browsers as companions, not a watch face", () => {
    const device = (id: string, kind: string, current = false) => ({
      id,
      kind,
      label: id,
      createdAt: "2026-03-11T06:00:00.000Z",
      lastSeenAt: null,
      current,
    });
    const self = device("phone", "web-app", true);
    expect(consequence(self, [self, device("watch", "watch-app"), device("face", "watch-face")])).toContain(
      "Unpair the watches first",
    );
    expect(consequence(self, [self, device("laptop", "web-app"), device("watch", "watch-app")])).toContain(
      "forgets its pairing",
    );
  });

  it("warns that unpairing the only browser leaves the watches out of reach", async () => {
    await start(fake.seedPaired("Sample phone"));
    await go("#settings");
    await click(button("Unpair Sample phone"));
    expect(root.querySelector(".confirm")?.textContent).toContain("Unpair the watches first");
  });

  it("names the screen in the title and moves focus to its heading", async () => {
    await start(fake.seedPaired());
    expect(document.title).toBe("Trip \u00b7 Jazda");
    await go("#plan");
    expect(document.title).toBe("Plan \u00b7 Jazda");
    expect(document.activeElement?.tagName).toBe("H1");
    expect(document.activeElement?.textContent).toBe("Plan");
  });

  it("reads the devices again after a watch was paired, as it shows up only once it has claimed its token", async () => {
    const token = fake.seedPaired();
    const api = createApi({ baseUrl: "", fetch: fake.fetch, token: () => token });
    await act(() => {
      render(
        <Settings
          backend={createBackend(api)}
          clock={clock}
          version="0.0.0"
          token={() => token}
          onPairAnother={() => undefined}
          onUnpairedSelf={() => undefined}
          reloadAfter={[20]}
        />,
        root,
      );
    });
    await settle();
    expect(root.querySelectorAll(".device")).toHaveLength(2);
    // The new watch claims its token after the first read.
    await fake.fetch("/api/pairings/redeem", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ code: SECOND_CODE }),
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    await settle();
    expect(root.querySelectorAll(".device")).toHaveLength(3);
  });

  it("shows the web app's and the server's versions", async () => {
    await start(fake.seedPaired());
    await go("#settings");
    expect(text()).toContain("Jazda web 0.0.0 · server 0.0.0");
  });
});
