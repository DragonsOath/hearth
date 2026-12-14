import { expect, test, type Page } from "@playwright/test";
import { claim, freshHearth, OWNER_PASSWORD, type FreshHearth } from "./fixtures/fresh-hearth";

// The chaotic new owner in the welcome (12-13): spamming Back and Forward, refreshing every
// step, double clicks, changing their mind, two tabs, and coming back on another device.

let h: FreshHearth;
test.beforeEach(async () => {
  h = await freshHearth();
});
test.afterEach(async () => h.stop());

const progress = (page: Page) => page.getByTestId("welcome-progress");
const workspace = async (page: Page) =>
  (await (await page.request.get(`${h.url}/api/workspace`)).json()) as {
    journey?: string;
    onboardingStep?: string;
    onboardingDoneAt?: string;
  };

async function toYouStep(page: Page) {
  await claim(page.request, h);
  await page.goto(`${h.url}/welcome?step=where`);
  await page.getByTestId("where-here").click();
  await page.getByTestId("ai-skip").click();
  await expect(progress(page)).toHaveText("Step 1 of 7: You");
}

test("Back and Forward spam, refreshes and double clicks never skip or lose a step", async ({
  page,
}) => {
  await toYouStep(page);
  const next = page.getByRole("button", { name: "Next" });
  // A double click moves one step, not two.
  await next.dblclick();
  await expect(progress(page)).toHaveText("Step 2 of 7: This PC");
  await next.click();
  await expect(progress(page)).toHaveText("Step 3 of 7: Your AI's name");
  // A refresh stays on the step.
  await page.reload();
  await expect(progress(page)).toHaveText("Step 3 of 7: Your AI's name");
  // The browser's Back walks the steps back; Forward walks them again.
  await page.goBack();
  await expect(progress(page)).toHaveText("Step 2 of 7: This PC");
  await page.goBack();
  await expect(progress(page)).toHaveText("Step 1 of 7: You");
  await page.goForward();
  await page.goForward();
  await expect(progress(page)).toHaveText("Step 3 of 7: Your AI's name");
  // The step reached is what the server keeps.
  await expect.poll(async () => (await workspace(page)).onboardingStep).toBe("name");
});

test("changing your mind: Build my setup, then I already have a homelab", async ({ page }) => {
  await claim(page.request, h);
  await page.goto(`${h.url}/welcome?step=where`);
  await page.getByTestId("where-new").click();
  await expect(page).toHaveURL(/step=ai/);
  await expect.poll(async () => (await workspace(page)).journey).toBe("build");
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByTestId("where-here").click();
  await expect.poll(async () => (await workspace(page)).journey).toBe("existing");
  // Skipping the AI now leads on to Make it yours, not to the build plan.
  await page.getByTestId("ai-skip").click();
  await expect(progress(page)).toHaveText("Step 1 of 7: You");
});

test("closing the tab and coming back resumes the step, on this browser and another device", async ({
  page,
  browser,
}) => {
  await toYouStep(page);
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(progress(page)).toHaveText("Step 3 of 7: Your AI's name");
  await page.close();

  const again = await page.context().newPage();
  await again.goto(`${h.url}/`);
  await expect(progress(again)).toHaveText("Step 3 of 7: Your AI's name");

  const other = await (await browser.newContext()).newPage();
  await other.request.post(`${h.url}/api/auth/login`, { data: { password: OWNER_PASSWORD } });
  await other.goto(`${h.url}/`);
  await expect(progress(other)).toHaveText("Step 3 of 7: Your AI's name");
  // One clear way out of the welcome from here too.
  await expect(other.getByRole("button", { name: "Skip setup" })).toBeVisible();
});

test("finished in one tab: the other tab says setup is done and offers the way in", async ({
  page,
}) => {
  await toYouStep(page);
  const other = await page.context().newPage();
  await other.goto(`${h.url}/welcome?step=voice`);
  await page.getByRole("button", { name: "Skip setup" }).click();
  await expect(page).toHaveURL(`${h.url}/`);
  await other.reload();
  const done = other.getByTestId("welcome-already-done");
  await expect(done).toContainText("Setup is already finished");
  await done.getByRole("button", { name: "Go to Hearth" }).click();
  await expect(other).toHaveURL(`${h.url}/`);
  // Still finished: the other tab undid nothing.
  expect((await workspace(page)).onboardingDoneAt).toBeTruthy();
});
