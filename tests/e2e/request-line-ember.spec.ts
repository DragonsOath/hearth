import { expect, test, type APIRequestContext } from "@playwright/test";

// Ember sets up the Request line (the owner, 12-25: "Can Ember set this up? Because if she can't,
// she should be able to"). The owner asks in chat; Ember reads what is ready, proposes one plan
// (the person, then turning it on) and says what is left: the phone, which only the owner can
// connect. Nothing changes until the owner approves, and then it is done and read back.

interface View {
  settings: { enabled: boolean };
  people: { id: string; name: string; phone: string }[];
}
const view = async (request: APIRequestContext) =>
  (await (await request.get("/api/text-requests")).json()) as View;

// The test AI answers (connected for this test, put back as it was after).
let wasConnected = true;
test.beforeEach(async ({ page }) => {
  const ws = (await (await page.request.get("/api/workspace")).json()) as {
    operator: { agentId?: string | null };
  };
  wasConnected = Boolean(ws.operator.agentId);
  await page.request.post("/api/agent/providers/claude-code/connect", { data: {} });
});
test.afterEach(async ({ page }) => {
  if (!wasConnected) await page.request.post("/api/agent/disconnect", { data: {} });
});

test("Ember sets up the Request line: one plan in the chat, approved by the owner, then the phone step", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const request = page.request;
  const shots = `test-results/screens/${testInfo.project.name}`;
  // A name and number of their own per run, so the desktop and phone runs never share a person.
  const who = testInfo.project.name === "mobile" ? "Nora" : "Mary";
  const tail = String(1000 + (Date.now() % 9000));
  const number = `555 010 ${tail}`;
  const before = await view(request);
  await request.put("/api/text-requests/settings", { data: { enabled: false } });
  try {
    await page.goto("/ask");
    await page.locator("textarea").first().fill(`Set up text requests for ${who} ${number}`);
    await page.getByRole("button", { name: "Send" }).first().click();
    const thread = page.getByTestId("cave-thread");
    const answer = thread.getByTestId("answer").last();
    await expect(answer).toContainText(
      `I've planned adding ${who} and turning the Request line on`,
      {
        timeout: 30_000,
      },
    );
    // What is left is the owner's, said in exact steps: the phone.
    await expect(answer).toContainText("only you can do it, on the phone");
    await expect(answer).toContainText("Press Use this phone");

    // Proposed, not done: nobody was added and it is still off.
    const waiting = await view(request);
    expect(waiting.people.some((p) => p.name === who)).toBe(false);
    expect(waiting.settings.enabled).toBe(false);

    // The plan is in the chat, with exactly what would change.
    const card = thread.getByTestId("cave-job").last();
    await expect(card).toBeVisible();
    await expect(card).toContainText(`Set up text requests for ${who}`);
    await expect(card).toContainText(`Request line: let ${who} ask by text`);
    await expect(card).toContainText("Request line: turn it on");
    await expect(card.getByRole("button", { name: "Decline" })).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${shots}/request-line-ember-chat.png` });
    await card.screenshot({ path: `${shots}/request-line-ember-plan.png` });

    // The whole plan, as the Jobs page shows it: each change's before and after.
    const jobs = (await (await request.get("/api/jobs")).json()) as {
      id: string;
      title: string;
      status: string;
      requestedBy: string;
    }[];
    const job = jobs.find(
      (j) => j.title === `Set up text requests for ${who}` && j.status === "awaiting-approval",
    )!;
    expect(job.requestedBy).toBe("agent");
    await page.goto(`/jobs/${job.id}`);
    const steps = page.getByTestId("job-steps");
    await expect(steps).toContainText(`${who}, (555) 010-${tail}`);
    await expect(steps).toContainText("not on the list");
    await expect(steps).toContainText("no phone is connected yet (you do that on the phone)");
    await expect(page.getByText("Awaiting your approval")).toBeVisible();
    await steps.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${shots}/request-line-ember-review.png` });

    // The owner approves: it runs, and each step is read back.
    await page.getByRole("button", { name: "Approve and run" }).click();
    await expect(steps).toContainText(`${who} can ask by text from (555) 010-${tail}`, {
      timeout: 30_000,
    });
    await expect(steps).toContainText("Changed and read back: Request line.");
    await steps.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${shots}/request-line-ember-done.png` });
    const after = await view(request);
    expect(after.people.find((p) => p.name === who)?.phone).toBe(`555010${tail}`);
    expect(after.settings.enabled).toBe(true);

    // And it shows on the Request line's own page, where the phone step waits for the owner.
    await page.goto("/settings#request-line");
    const line = page.getByTestId("request-line");
    await expect(line.getByTestId("request-line-state")).not.toContainText("Off.", {
      timeout: 20_000,
    });
    await expect(line.getByTestId("text-person").filter({ hasText: who })).toBeVisible();
    await expect(line.getByTestId("request-line-ready")).toContainText("No phone is connected yet");
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${shots}/request-line-ember-settings.png` });
  } finally {
    // Tests share one Hearth: leave the list and the switch as they were.
    const left = await view(request);
    for (const p of left.people.filter((x) => !before.people.some((b) => b.id === x.id)))
      await request.delete(`/api/text-requests/people/${p.id}`);
    await request.put("/api/text-requests/settings", {
      data: { enabled: before.settings.enabled },
    });
    const open = (await (await request.get("/api/jobs")).json()) as {
      id: string;
      title: string;
      status: string;
    }[];
    for (const j of open.filter(
      (x) => x.title.startsWith("Set up text requests for") && x.status === "awaiting-approval",
    ))
      await request.post(`/api/jobs/${j.id}/decision`, { data: { decision: "decline" } });
  }
});
