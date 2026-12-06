import { expect, test, type Page } from "@playwright/test";

// 12-05 beginner test, the owner: "have it always come back to the chat ... a new user is going
// to be confused". Approving a setup step took them to the job page with no way back. Now every
// approval in setup happens in a pop-up right where you are, and a page you do land on (a job, Connect
// your AI) leads back. The build's first step is planned for real and never approved here, so
// nothing is installed.

let jobId = "";

test.beforeEach(async ({ page }) => {
  await page.request.delete("/api/plan");
  await page.request.post("/api/plan/scan", { data: {} });
  await page.request.put("/api/plan", {
    data: { answers: { wants: ["watch"], devices: [] }, removed: [], confirmed: true },
  });
  await page.request.put("/api/plan/accounts", {
    data: { email: "sam@example.com", username: "sam", passwords: "generate" },
  });
  const made = await page.request.post("/api/plan/build/propose", { data: { step: "docker" } });
  expect(made.ok(), await made.text()).toBe(true);
  const job = (await made.json()) as { id: string; status: string };
  expect(job.status).toBe("awaiting-approval");
  jobId = job.id;
});

test.afterEach(async ({ page }) => {
  if (jobId)
    await page.request.post(`/api/jobs/${encodeURIComponent(jobId)}/decision`, {
      data: { decision: "decline" },
    });
});

async function stays(page: Page, url: RegExp, open: () => Promise<void>) {
  await open();
  const dialog = page.getByTestId("approve-here");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Approve" })).toBeVisible();
  await expect(page).toHaveURL(url);
  await dialog.getByTestId("approve-here-cancel").click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(url);
}

test("setup's Review and approve opens a pop-up on the plan page", async ({ page }, testInfo) => {
  await page.goto("/plan?step=build");
  const step = page.getByTestId("build-step-docker");
  await expect(step).toBeVisible({ timeout: 15_000 });
  await stays(page, /\/plan/, async () => {
    await step.getByRole("button", { name: "Review and approve it" }).click();
    await page.screenshot({
      path: `test-results/screens/${testInfo.project.name}/setup-approve-in-place.png`,
    });
  });
});

test("in the build chat, Approve opens a pop-up in the chat", async ({ page }) => {
  const made = await page.request.post("/api/agent/conversations", {
    data: { text: "Let's build my homelab plan." },
  });
  const { conversationId } = (await made.json()) as { conversationId: string };
  await page.goto(`/ask/${encodeURIComponent(conversationId)}`);
  const approve = page.getByTestId("build-approve").last();
  await expect(approve).toBeVisible({ timeout: 15_000 });
  await stays(page, new RegExp(`/ask/${conversationId}`), () => approve.click());
});

test("a job page opened from the chat leads back to it", async ({ page }) => {
  await page.goto(`/jobs/${encodeURIComponent(jobId)}?back=${encodeURIComponent("/ask/abc")}`);
  const back = page.getByTestId("return-to-chat").getByRole("link", { name: /^Back to / });
  await expect(back).toBeVisible({ timeout: 15_000 });
  await expect(back).toHaveAttribute("href", "/ask/abc");
});

test("a setup step's job page leads back to setup even without a link", async ({ page }) => {
  await page.goto(`/jobs/${encodeURIComponent(jobId)}`);
  await expect(page.getByTestId("return-to-chat").getByRole("link")).toBeVisible({
    timeout: 15_000,
  });
});

test("Connect your AI, reached from the chat, leads back to it", async ({ page }) => {
  await page.goto(`/agent?back=${encodeURIComponent("/ask/abc")}`);
  await expect(
    page.getByTestId("return-to-chat").getByRole("link", { name: /^Back to / }),
  ).toHaveAttribute("href", "/ask/abc", { timeout: 15_000 });
});
