/**
 * Pairing and the devices against the backend's own `npm run dev` (`wrangler dev`, local Durable
 * Objects, no account, no key), the test playing the watch with the calls the watch app makes
 * (`docs/api.md`, *Pairing*). Searches need the open data key, which a local run has not: the run
 * checks that the Plan screen says the service is unavailable rather than failing silently.
 */
import { expect, test } from "@playwright/test";

const BACKEND = "http://127.0.0.1:8787";

test("pairs with a code the backend gave a watch, lists and unpairs the devices", async ({ page, request }) => {
  // The watch asks for a code.
  const asked = await request.post(`${BACKEND}/api/pairings`, { data: { kind: "watch-app", label: "Sample watch" } });
  expect(asked.status()).toBe(201);
  const { code, claimSecret } = (await asked.json()) as { code: string; claimSecret: string };

  // The user types it, as shown, with a hyphen and in lower case.
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pair a watch");
  await page.getByLabel("Code from the watch").fill(`${code.slice(0, 3)}-${code.slice(3)}`.toLowerCase());
  await page.getByLabel("Name of this browser").fill("Sample phone");
  await page.getByRole("button", { name: "Pair", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Plan");
  await expect(page.getByText("Paired with Sample watch")).toBeVisible();

  // The watch claims its token and learns who paired it.
  const claimed = await request.post(`${BACKEND}/api/pairings/claim`, { data: { claimSecret } });
  const claim = (await claimed.json()) as { status: string; token: string; pairedWith: string };
  expect(claim.status).toBe("paired");
  expect(claim.pairedWith).toBe("Sample phone");
  const watch = { authorization: `Bearer ${claim.token}` };
  expect((await request.get(`${BACKEND}/api/trips/active`, { headers: watch })).status()).toBe(200);

  // No key in a local run: the stop search is refused, and the screen says so.
  await page.getByRole("textbox", { name: "From" }).fill("Lindenau");
  await page.getByRole("textbox", { name: "From" }).press("Enter");
  await expect(page.getByRole("alert")).toContainText("The service is busy");

  // No trip yet.
  await page.getByRole("link", { name: "Trip" }).click();
  await expect(page.getByText("No trip is being followed")).toBeVisible();

  // Both devices are listed; unpairing the watch revokes its token at once.
  await page.getByRole("link", { name: "Settings" }).click();
  const devices = page.getByRole("list", { name: "Paired devices" }).getByRole("listitem");
  await expect(devices).toHaveCount(2);
  await expect(devices.first()).toContainText("This browser");
  await page.getByRole("button", { name: "Unpair Sample watch" }).click();
  await page.locator(".confirm").getByRole("button", { name: "Unpair" }).click();
  await expect(devices).toHaveCount(1);
  expect((await request.get(`${BACKEND}/api/trips/active`, { headers: watch })).status()).toBe(401);

  // Unpairing this browser, the last device, ends the user and returns to pairing.
  await page.getByRole("button", { name: "Unpair Sample phone" }).click();
  await expect(page.getByText("This is the last paired device")).toBeVisible();
  await page.locator(".confirm").getByRole("button", { name: "Unpair" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pair a watch");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pair a watch");
});
