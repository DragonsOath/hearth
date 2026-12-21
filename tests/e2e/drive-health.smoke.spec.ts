import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// Storage > Drive Health on a simulated machine (DC_FAKE_DRIVES): five drives like a real home
// server's. Every drive gets a verdict in plain words; the one that found bad spots this week is
// Caution with its trend; a USB enclosure that hides SMART says so plainly and offers no test; the
// history graphs and the full attribute table are there; a quick self-test is a plan approved in
// place, and its progress shows on the card. A link from an alert opens that drive's card.

const OWNER_PASSWORD = "e2e owner password";

async function approve(page: Page, says: RegExp) {
  const pop = page.getByTestId("approve-here");
  await expect(pop).toBeVisible({ timeout: 15_000 });
  await expect(pop).toContainText(says);
  await pop.getByTestId("approve-here-approve").click();
  const confirm = pop.getByTestId("approve-confirm");
  const done = pop.getByText(/^done$/i);
  await expect(confirm.or(done).first()).toBeVisible({ timeout: 20_000 });
  if (await confirm.isVisible()) {
    await confirm.getByPlaceholder("Password").fill(OWNER_PASSWORD);
    await confirm.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(done).toBeVisible({ timeout: 20_000 });
  }
  await pop.getByTestId("approve-here-close").click();
}

test("Drive Health: every drive's verdict, a hidden enclosure said plainly, history, and a quick test approved", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  // Straight to one drive's card, as an alert's link does.
  await page.goto(
    `/?panels=${encodeURIComponent("tool:storage@drive-health")}&drive=${encodeURIComponent("serial:WSD00005")}&focus=${encodeURIComponent("tool:storage")}`,
  );
  const panel = page.getByTestId("storage-center");
  await expect(panel).toBeVisible({ timeout: 20_000 });
  const tab = panel.getByTestId("drive-health");
  await expect(tab).toBeVisible({ timeout: 20_000 });

  // A verdict for every drive, in words, and no made-up health percentage.
  await expect(tab.getByTestId("drive-card")).toHaveCount(5);
  await expect(tab.getByTestId("drive-health-summary")).toContainText("1 Caution");
  await expect(tab.getByTestId("drive-health-summary")).toContainText("4 Good");
  await expect(tab).toContainText("no single health percentage");
  for (const v of await tab.getByTestId("drive-verdict").allTextContents())
    expect(v).toMatch(/^(Good|Caution|Bad)$/);

  // The drive that found bad spots this week: Caution, its trend, what to do, its card in focus.
  const caution = tab.locator('[data-testid="drive-card"][data-verdict="warning"]');
  await expect(caution.getByTestId("drive-verdict")).toHaveText("Caution");
  await expect(caution).toHaveClass(/border-gold/);
  await expect(caution.getByTestId("drive-sign").first()).toContainText(
    "3 bad spots found and swapped for spares, up from 0 last week.",
  );
  await expect(caution.getByTestId("drive-summary")).toContainText("Back up what's on it");
  await expect(caution).toContainText("Power cycles");
  await expect(caution).toContainText("ST8000VN004-2M2101");

  // History graphs: temperature, and the bad spots it found.
  const charts = caution.getByTestId("drive-chart");
  await expect(charts.filter({ hasText: "Temperature" })).toBeVisible();
  await expect(charts.filter({ hasText: "Bad spots" })).toBeVisible();

  // The full attribute table is one step away.
  await caution.getByTestId("drive-raw").locator("summary").click();
  await expect(caution.getByTestId("drive-raw-table")).toContainText("Reallocated Sector Ct");

  // The USB enclosure that hides SMART: said plainly, its own check still a verdict, no tests.
  const hidden = tab.getByTestId("drive-card").filter({ hasText: "ST22000NT001-3LS101" });
  await expect(hidden.getByTestId("drive-verdict")).toHaveText("Good");
  await expect(hidden.getByTestId("drive-limited")).toContainText(
    "This enclosure doesn't pass health data through",
  );
  await expect(hidden.getByTestId("drive-test-short")).toHaveCount(0);
  await expect(hidden).toContainText("Self-tests can't be run through this enclosure.");

  const screens = `test-results/screens/${testInfo.project.name}`;
  await caution.screenshot({ path: `${screens}/drive-health-caution.png` });
  await hidden.screenshot({ path: `${screens}/drive-health-enclosure.png` });
  const axe = await new AxeBuilder({ page }).include('[data-testid="drive-health"]').analyze();
  expect(axe.violations.filter((v) => v.impact === "critical" || v.impact === "serious")).toEqual(
    [],
  );

  // A quick self-test: a plan approved in place, then the card shows it running. Desktop and
  // phone share the simulated machine, so each tests its own drive.
  const tested = tab.getByTestId("drive-card").filter({
    hasText: testInfo.project.name === "mobile" ? "WDC WD40EFRX-68N32N0" : "ST8000VN004-2M2101",
  });
  await tested.getByTestId("drive-test-short").click();
  await approve(page, /quick self-test/i);
  await expect(tested.getByTestId("drive-test-running")).toContainText("A self-test is running", {
    timeout: 20_000,
  });
  await expect(tested.getByRole("progressbar", { name: "Self-test progress" })).toBeVisible();
  await expect(tested.getByTestId("drive-test-abort")).toBeVisible();

  // smartd not on: setting it up is a step to approve too (once per simulated machine).
  const monitor = tab.getByTestId("drive-monitor");
  if (await tab.getByTestId("drive-monitor-setup").isVisible()) {
    await expect(monitor).toContainText("not installed");
    await tab.getByTestId("drive-monitor-setup").click();
    await approve(page, /smartd/i);
  }
  await expect(monitor).toContainText("watching every drive", { timeout: 20_000 });
});
