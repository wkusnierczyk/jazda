/**
 * Every screen of the production build against the fake backend, at a phone's width, with a
 * screenshot of each into `e2e-results/screens/`. Sample data only: the contract's fixtures.
 */
import { expect, type Page, test } from "@playwright/test";
import { FAKE_NOW } from "./clock";

const SHOTS = "e2e-results/screens";

async function shot(page: Page, name: string): Promise<void> {
  // The phone's screen as it shows: the tab bar stays at its bottom.
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test.beforeEach(async ({ page, request }) => {
  await request.post("/api/__reset");
  await page.clock.setFixedTime(FAKE_NOW);
});

test("pair, plan, follow, and manage the devices", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => {
    // A failed request is logged too; the responses below say which were expected.
    if (message.text().startsWith("Failed to load resource")) return;
    if (message.type() === "error" || message.type() === "warning") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  const refused: string[] = [];
  page.on("response", (response) => {
    if (response.status() >= 400) refused.push(`${String(response.status())} ${new URL(response.url()).pathname}`);
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pair a watch");
  await page.getByLabel("Name of this browser").fill("Sample phone");
  await shot(page, "1-pair");

  await page.getByLabel("Code from the watch").fill("ABC234");
  await page.getByRole("button", { name: "Pair", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("not valid");
  await shot(page, "2-pair-refused");

  await page.getByLabel("Code from the watch").fill("k7m 3qx");
  await page.getByRole("button", { name: "Pair", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Plan");
  await expect(page.getByText("Paired with Sample watch")).toBeVisible();

  await page.getByRole("textbox", { name: "From" }).fill("Linden");
  await page.getByRole("textbox", { name: "From" }).press("Enter");
  await expect(page.getByRole("list", { name: "Stops matching Linden" })).toBeVisible();
  await shot(page, "3-plan-stops");
  await page.getByRole("button", { name: "Lindenau", exact: true }).click();
  await page.getByRole("textbox", { name: "To" }).fill("Oberwil");
  await page.getByRole("textbox", { name: "To" }).press("Enter");
  await page.getByRole("button", { name: "Oberwil", exact: true }).click();
  await page.getByRole("button", { name: "Find connections" }).click();
  const cards = page.getByRole("list", { name: "Connections" }).getByRole("button");
  await expect(cards).toHaveCount(3);
  await cards.first().click();
  await cards.first().scrollIntoViewIfNeeded();
  await shot(page, "4-plan-connections");
  await page.getByRole("button", { name: "Follow on the watch" }).scrollIntoViewIfNeeded();
  await shot(page, "4b-plan-follow");

  await page.getByRole("button", { name: "Follow on the watch" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Trip");
  await expect(page.getByRole("list", { name: "Legs" })).toContainText("IC 41 to Seeburg");
  await expect(page.getByText("Updated just now")).toBeVisible();
  await shot(page, "5-trip");

  await page.getByRole("button", { name: "Stop following this trip" }).click();
  await expect(page.getByText("No trip is being followed")).toBeVisible();
  await expect(page.getByText("Other stored trips")).toBeVisible();
  await shot(page, "6-trip-none");

  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings");
  await expect(page.getByRole("list", { name: "Paired devices" }).getByRole("listitem")).toHaveCount(2);
  await shot(page, "7-settings");
  await page.getByRole("button", { name: "Unpair Sample watch" }).click();
  await expect(page.getByText("The watch stops showing trips")).toBeVisible();
  await shot(page, "8-settings-unpair");
  await page.getByRole("button", { name: "Keep" }).click();

  await page.getByRole("button", { name: "Pair another watch" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pair another watch");
  await shot(page, "9-pair-another");

  // The pairing outlives a reload: the token is in IndexedDB.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pair another watch");
  await page.goto("/#trip");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Trip");
  await page.getByRole("button", { name: "Follow", exact: true }).click();
  await expect(page.getByRole("list", { name: "Legs" })).toBeVisible();
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(page, "10-trip-dark");

  // No script error, no policy refusal (the build's Content-Security-Policy), no warning.
  expect(problems).toEqual([]);
  // The one refusal is the wrong code's.
  expect(refused).toEqual(["404 /api/pairings/redeem"]);
});
