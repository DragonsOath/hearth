import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

// Approvals in plain words (12-25, the owner: "these allow buttons are pointless, it's just code.
// Tell me in layman's terms what you're doing"). The test agent types a shell command through
// Hearth's real command gate (nothing is ever run); the prompt leads with what it will do, why,
// and Hearth's own honest line about its effect. The code is behind "Show the command", or open
// already with Settings, Ember, Show commands (for developers).

async function seriousViolations(page: Page) {
  await page.waitForTimeout(300);
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  return axe.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

/** A picture for the pull request, and beside the others when a folder is given for them. */
async function shot(target: Locator | Page, testInfo: TestInfo, name: string) {
  await target.screenshot({
    path: `test-results/screens/${testInfo.project.name}/plain-approvals-${name}.png`,
  });
  const dir = process.env.DC_E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await target.screenshot({
    path: path.join(dir, `plain-approvals-${name}-${testInfo.project.name}.png`),
  });
}

// The test AI answers (connected for these tests, put back as it was after), Ember asks before
// every change, and the developer setting starts off, as on a new Hearth.
let wasConnected = true;
test.beforeEach(async ({ page }) => {
  const ws = (await (await page.request.get("/api/workspace")).json()) as {
    operator: { agentId?: string | null };
  };
  wasConnected = Boolean(ws.operator.agentId);
  await page.request.post("/api/agent/providers/claude-code/connect", { data: {} });
  await page.request.post("/api/engine/queue/ask-strict", { data: {} });
  await page.request.put("/api/agent/approval-style", { data: { showCommands: false } });
});
test.afterEach(async ({ page }) => {
  // Nothing is left waiting for the next test.
  const left = (await (await page.request.get("/api/agent/command-approvals")).json()) as {
    pending: { id: string }[];
  };
  for (const p of left.pending)
    await page.request.post(`/api/agent/command-approvals/${p.id}`, { data: { allow: false } });
  await page.request.put("/api/agent/approval-style", { data: { showCommands: false } });
  if (!wasConnected) await page.request.post("/api/agent/disconnect", { data: {} });
});

/** Says it to Ember in the Lair; the command it types then waits for the owner (or just runs). */
async function tell(page: Page, text: string) {
  await page.goto("/ask");
  await page.locator("textarea").first().fill(text);
  await page.getByRole("button", { name: "Send" }).first().click();
}

test("a command that changes something asks in plain words, with the code one tap away", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await tell(page, "Why does FlareSolverr keep failing? (test command: restarts)");
  const prompt = page.getByTestId("command-approval");
  await expect(prompt).toBeVisible({ timeout: 45_000 });
  await expect(prompt).toHaveAttribute("data-effect", "changes");
  await expect(prompt.getByRole("heading")).toHaveText("Ember wants to change something");
  // What, in Ember's own words (they agree with Hearth's reading, so they lead).
  await expect(prompt.getByTestId("approval-what")).toContainText(
    "Restart FlareSolverr so it starts with a clean browser",
  );
  await expect(prompt.getByTestId("approval-what")).toContainText("offline for about 10 seconds");
  // Why: the owner's own request.
  await expect(prompt.getByTestId("approval-why")).toContainText(
    "Why does FlareSolverr keep failing?",
  );
  // The honest effect line is Hearth's own.
  await expect(prompt.getByTestId("approval-effect")).toHaveText(
    "Changes: restarts flaresolverr (offline for a moment while it restarts).",
  );
  await expect(prompt.getByTestId("approval-warning")).toHaveCount(0);
  // No code until it is asked for.
  await expect(prompt.getByTestId("approval-code")).toHaveCount(0);
  await expect(prompt).not.toContainText("docker restart");
  expect(await seriousViolations(page)).toEqual([]);
  await shot(prompt, testInfo, "changes");
  // "Show the command" opens it; the same link hides it again.
  const show = prompt.getByTestId("approval-show-code");
  await expect(show).toHaveText("Show the command");
  await expect(show).toHaveAttribute("aria-expanded", "false");
  await show.click();
  await expect(prompt.getByTestId("approval-code")).toHaveText("docker restart flaresolverr");
  await expect(show).toHaveText("Hide the command");
  await expect(show).toHaveAttribute("aria-expanded", "true");
  await show.click();
  await expect(prompt.getByTestId("approval-code")).toHaveCount(0);
  // It fits a phone: nothing runs off the side, and both answers are on screen.
  const box = await prompt.boundingBox();
  const view = page.viewportSize()!;
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(view.width);
  await expect(prompt.getByTestId("command-approval-decline")).toBeInViewport();
  // Allow: it runs, and the chat says so.
  await prompt.getByTestId("command-approval-allow").click();
  await expect(prompt).toHaveCount(0);
  await expect(page.getByTestId("cave-thread")).toContainText("Done: it ran.", {
    timeout: 30_000,
  });
  // The log tells it the same way: the words, the effect, what became of it, no code.
  await page.goto("/logs");
  const row = page.getByTestId("audit-command").first();
  await expect(row).toContainText("Restart FlareSolverr so it starts with a clean browser");
  await expect(row.getByTestId("approval-effect")).toContainText("Changes: restarts flaresolverr");
  await expect(row).toContainText("You allowed it");
  await expect(row.getByTestId("approval-code")).toHaveCount(0);
  await row.getByTestId("approval-show-code").click();
  await expect(row.getByTestId("approval-code")).toHaveText("docker restart flaresolverr");
});

test("a command that can't be undone says so in red, and Decline means it doesn't run", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await tell(page, "Clear out the old downloads (test command: deletes)");
  const prompt = page.getByTestId("command-approval");
  await expect(prompt).toBeVisible({ timeout: 45_000 });
  await expect(prompt).toHaveAttribute("data-effect", "destructive");
  await expect(prompt.getByRole("heading")).toHaveText(
    "Ember wants to do something that can't be undone",
  );
  await expect(prompt.getByTestId("approval-effect")).toHaveText(
    "Can't be undone: deletes /srv/downloads/incomplete/old.",
  );
  await expect(prompt.getByTestId("approval-code")).toHaveCount(0);
  expect(await seriousViolations(page)).toEqual([]);
  await shot(prompt, testInfo, "destructive");
  await prompt.getByTestId("command-approval-decline").click();
  await expect(prompt).toHaveCount(0);
  await expect(page.getByTestId("cave-thread")).toContainText("It did not run.", {
    timeout: 30_000,
  });
});

test("when Ember's words leave out the change, Hearth shows its own and says so", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await tell(page, "Look into FlareSolverr (test command: restarts quietly)");
  const prompt = page.getByTestId("command-approval");
  await expect(prompt).toBeVisible({ timeout: 45_000 });
  // Ember said "Check the FlareSolverr logs"; the command restarts it.
  await expect(prompt.getByTestId("approval-what")).toHaveText("Restart flaresolverr.");
  await expect(prompt.getByTestId("approval-warning")).toContainText(
    'Ember described this as "Check the FlareSolverr logs"',
  );
  await expect(prompt.getByTestId("approval-effect")).toContainText("Changes: restarts");
  await expect(prompt.getByTestId("approval-by")).toContainText("Hearth's own reading");
  await shot(prompt, testInfo, "mismatch");
  await prompt.getByTestId("command-approval-decline").click();
  await expect(prompt).toHaveCount(0);
});

test("with no description from the AI, Hearth writes the plain words itself", async ({ page }) => {
  test.setTimeout(120_000);
  await tell(page, "Update my apps (test command: updates)");
  const prompt = page.getByTestId("command-approval");
  await expect(prompt).toBeVisible({ timeout: 45_000 });
  const what = prompt.getByTestId("approval-what");
  await expect(what).toContainText("Download newer versions of this Compose project's apps");
  await expect(what).toContainText("Start or update this Compose project's apps");
  await expect(prompt).not.toContainText("docker compose");
  await prompt.getByTestId("command-approval-decline").click();
  await expect(prompt).toHaveCount(0);
});

test("a command that only looks runs without a question, and the log says it only looked", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  // The owner's own example: two logs and an image's details. It was held and labelled as a
  // change; it is a read, so nothing asks.
  await tell(page, "How is FlareSolverr doing? (test command: reads)");
  await expect(page.getByTestId("cave-thread")).toContainText("Done: it ran.", {
    timeout: 45_000,
  });
  await expect(page.getByTestId("command-approval")).toHaveCount(0);
  await page.goto("/logs");
  const row = page.getByTestId("audit-command").first();
  await expect(row).toContainText("Read FlareSolverr's log from the last day");
  await expect(row.getByTestId("approval-effect")).toHaveText("Only looks. Changes nothing.");
  await expect(row.getByTestId("approval-effect")).toHaveAttribute("data-effect", "looks");
  await expect(row).toContainText("Ran without asking");
  await expect(row.getByTestId("approval-code")).toHaveCount(0);
  await expect(row).not.toContainText("docker logs");
  await shot(row, testInfo, "read-only");
});

test("Show commands (for developers): off by default; on, the code is open under the words", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.goto("/settings#approvals");
  const setting = page.getByTestId("show-commands");
  const toggle = setting.getByRole("switch", { name: "Show commands (for developers)" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(setting).toContainText("Saved");
  await tell(page, "Why does FlareSolverr keep failing? (test command: restarts)");
  const prompt = page.getByTestId("command-approval");
  await expect(prompt).toBeVisible({ timeout: 45_000 });
  // The plain words still lead; the code is already open under them.
  await expect(prompt.getByTestId("approval-what")).toContainText("Restart FlareSolverr");
  await expect(prompt.getByTestId("approval-effect")).toContainText("Changes: restarts");
  await expect(prompt.getByTestId("approval-code")).toHaveText("docker restart flaresolverr");
  await expect(prompt.getByTestId("approval-show-code")).toHaveText("Hide the command");
  await expect(prompt.getByTestId("command-approval-allow")).toBeInViewport();
  expect(await seriousViolations(page)).toEqual([]);
  await shot(prompt, testInfo, "developer-toggle");
  await prompt.getByTestId("command-approval-decline").click();
  await expect(prompt).toHaveCount(0);
  // Off again: the same things still ask, and the code is hidden again.
  await page.goto("/settings#approvals");
  await page
    .getByTestId("show-commands")
    .getByRole("switch", { name: "Show commands (for developers)" })
    .click();
  await expect(
    page
      .getByTestId("show-commands")
      .getByRole("switch", { name: "Show commands (for developers)" }),
  ).toHaveAttribute("aria-checked", "false");
});
