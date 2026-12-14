import { expect, test } from "@playwright/test";
import { claim, freshHearth, OWNER_PASSWORD, type FreshHearth } from "./fixtures/fresh-hearth";

// A brand new Hearth before anything is set up, poked everywhere (12-13): every page says what it
// is for and how to fill it, nothing is stuck loading or blank, and a bad link says so plainly.
// Sample data off, as after a real owner removes it.

let h: FreshHearth;
test.beforeAll(async () => {
  h = await freshHearth({ DC_DEMO: "off" });
});
test.afterAll(async () => h.stop());

const PAGES: [string, RegExp][] = [
  ["/systems", /Discover this machine/],
  ["/services", /No services yet/],
  ["/releases", /Movies you requested in Seerr/],
  ["/todo", /Add an item/],
  ["/projects", /Longer work/],
  ["/jobs", /No jobs yet/],
  ["/docker", /No containers yet/],
  ["/incidents", /Nothing open/],
  ["/discover", /Hearth looks at this machine/],
  ["/vault", /encrypted/],
  ["/plan", /Tell .+ what you'd love to do/],
  ["/home-screen", /Connect Home Assistant first/],
  ["/jobs/no-such-plan", /Job not found/],
  ["/findings/no-such-finding", /Finding not found/],
  ["/services/no-such-service", /Service not found/],
  ["/no-such-page", /This page does not exist/],
];

test("every empty page explains itself, quickly, with no blank or stuck screens", async ({
  page,
}) => {
  test.setTimeout(4 * 60_000);
  await claim(page.request, h);
  await page.request.patch(`${h.url}/api/settings`, { data: { onboardingDone: true } });
  const crashes: string[] = [];
  page.on("pageerror", (e) => crashes.push(e.message));
  for (const [path, says] of PAGES) {
    await page.goto(`${h.url}${path}`);
    // A few seconds at most: a final "not found" is shown, not retried behind a blank page.
    await expect(page.getByText(says).first(), path).toBeVisible({ timeout: 8_000 });
    await expect(page.getByText(/Loading…/), path).toHaveCount(0);
  }
  expect(crashes).toEqual([]);
});

test("the full-screen home dashboard without Home Assistant offers the way to add it and back", async ({
  page,
}) => {
  await claim(page.request, h).catch(() => undefined);
  await page.request.post(`${h.url}/api/auth/login`, { data: { password: OWNER_PASSWORD } });
  await page.goto(`${h.url}/home-screen`);
  const empty = page.getByTestId("home-empty");
  await expect(empty).toContainText("This screen shows your home from Home Assistant");
  await expect(empty.getByTestId("home-empty-add")).toHaveAttribute("href", "/services?add=system");
  await empty.getByTestId("home-back").click();
  await expect(page).toHaveURL(`${h.url}/`);
});

test("Hearth not answering, then back: the page recovers by itself, no button needed", async ({
  page,
}) => {
  await page.request.post(`${h.url}/api/auth/login`, { data: { password: OWNER_PASSWORD } });
  // Hearth "restarting": nothing answers for a moment.
  await page.route("**/api/workspace", (r) => r.abort("connectionrefused"));
  await page.goto(`${h.url}/systems`);
  await expect(page.getByText("We've lost contact.")).toBeVisible();
  await page.unroute("**/api/workspace");
  await expect(page.getByText("Discover this machine").first()).toBeVisible({ timeout: 15_000 });
});
