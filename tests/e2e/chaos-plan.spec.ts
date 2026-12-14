import { expect, test, type Page } from "@playwright/test";
import { claim, freshHearth, type FreshHearth } from "./fixtures/fresh-hearth";

// The chaotic beginner in "Build my plan" (12-13): a pick survives a refresh or a jump away, a tab
// left open never overwrites newer answers, and a double click moves one step.

let h: FreshHearth;
test.beforeEach(async ({ page }) => {
  h = await freshHearth();
  await claim(page.request, h);
  await page.request.patch(`${h.url}/api/settings`, {
    data: { onboardingDone: true, journey: "build" },
  });
});
test.afterEach(async () => h.stop());

const WATCH = "Watch my own movies and shows, like my own Netflix";
const REQUEST = "Ask for a movie or show and have it turn up on its own";
const savedWants = async (page: Page) =>
  ((await (await page.request.get(`${h.url}/api/plan`)).json()).saved?.answers?.wants ??
    []) as string[];

test("what you pick is kept through a refresh, without pressing Next", async ({ page }) => {
  await page.goto(`${h.url}/plan`);
  await page.getByTestId("plan-q-wants").getByLabel(WATCH).check();
  await expect.poll(() => savedWants(page)).toEqual(["watch"]);
  await page.reload();
  await expect(page.getByTestId("plan-q-wants").getByLabel(WATCH)).toBeChecked();
});

test("a tab left open does not overwrite newer answers, and says why", async ({ page }) => {
  const stale = await page.context().newPage();
  await stale.goto(`${h.url}/plan`);
  await page.goto(`${h.url}/plan`);
  await page.getByTestId("plan-q-wants").getByLabel(WATCH).check();
  await expect.poll(() => savedWants(page)).toEqual(["watch"]);

  // The stale tab, opened before any answer, changes its mind.
  await stale.getByTestId("plan-q-wants").getByLabel(REQUEST).check();
  await expect(stale.getByTestId("plan-replaced")).toContainText(
    "Your plan was changed in another tab or on another device",
  );
  // The newer answer is still the one kept, and the stale tab now shows it.
  expect(await savedWants(page)).toEqual(["watch"]);
  await expect(stale.getByTestId("plan-q-wants").getByLabel(WATCH)).toBeChecked();
  await expect(stale.getByTestId("plan-q-wants").getByLabel(REQUEST)).not.toBeChecked();
});

test("a double click on Next moves one step", async ({ page }) => {
  await page.goto(`${h.url}/plan`);
  await page.getByTestId("plan-q-wants").getByLabel(WATCH).check();
  await page.getByRole("button", { name: "Next", exact: true }).dblclick();
  await expect(page.getByTestId("plan-progress")).toHaveText("Step 2 of 7: A little about you");
});

test("jumping ahead to the plan before answering points back to the step that is needed", async ({
  page,
}) => {
  await page.goto(`${h.url}/plan?step=6`);
  await expect(page.getByTestId("plan-progress")).toHaveText("Step 6 of 7: Your plan");
  await expect(page.getByText("I need to know a little about this computer first.")).toBeVisible();
  await page.getByRole("button", { name: "Back to your computer" }).click();
  await expect(page.getByTestId("plan-progress")).toHaveText("Step 5 of 7: Your computer");
});
