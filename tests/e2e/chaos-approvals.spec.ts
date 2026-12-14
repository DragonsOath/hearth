import { expect, test, type Page } from "@playwright/test";
import { claim, freshHearth, type FreshHearth } from "./fixtures/fresh-hearth";

// The chaotic owner and approvals (12-13): approving twice at once, a double click, and a stale
// page that still offers Approve after the plan was turned down elsewhere. A plan runs once, or
// not at all, and the page always says which.

let h: FreshHearth;
test.beforeEach(async ({ page }) => {
  h = await freshHearth();
  await claim(page.request, h);
  await page.request.patch(`${h.url}/api/settings`, { data: { onboardingDone: true } });
  // The sample data's Jellyfin: a demo system with nothing real behind it.
  await page.request.post(`${h.url}/api/demo/scenario`, {
    data: { scenario: "calm", replaceYourSystems: true },
  });
});
test.afterEach(async () => h.stop());

async function newPlan(page: Page, title: string) {
  const r = await page.request.post(`${h.url}/api/jobs`, {
    data: {
      title,
      reason: "chaos test",
      steps: [
        { kind: "run-check", serviceId: "jellyfin" },
        { kind: "restart-container", serviceId: "jellyfin" },
      ],
    },
  });
  expect(r.status(), await r.text()).toBe(200);
  const job = (await r.json()) as {
    id: string;
    status: string;
    approval?: { fingerprint: string };
  };
  expect(job.status).toBe("awaiting-approval");
  return job;
}
const jobNow = async (page: Page, id: string) =>
  (await (await page.request.get(`${h.url}/api/jobs/${id}`)).json()) as {
    status: string;
    approvedAt?: string;
  };

test("approving the same plan twice at once runs it once", async ({ page }) => {
  const job = await newPlan(page, "Refresh Jellyfin");
  const body = { decision: "approve", fingerprint: job.approval!.fingerprint };
  const answers = await Promise.all([
    page.request.post(`${h.url}/api/jobs/${job.id}/decision`, { data: body }),
    page.request.post(`${h.url}/api/jobs/${job.id}/decision`, { data: body }),
  ]);
  expect(answers.map((r) => r.status()).sort()).toEqual([200, 409]);
  const second = answers.find((r) => r.status() === 409)!;
  expect((await second.json()).message).toBe(
    "This plan was already approved (perhaps in another tab), so it was not started again.",
  );
  await expect.poll(async () => (await jobNow(page, job.id)).status).toBe("succeeded");
});

test("a double click on Approve and run runs it once and shows Done", async ({ page }) => {
  const job = await newPlan(page, "Refresh Jellyfin");
  await page.goto(`${h.url}/jobs/${job.id}`);
  await page.getByRole("button", { name: "Approve and run" }).dblclick();
  await expect(page.getByText("All 2 steps done and verified.")).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(page.getByText("All 2 steps done and verified.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve and run" })).toHaveCount(0);
});

test("turned down in one tab: the other tab's Approve runs nothing and shows the truth", async ({
  page,
}) => {
  const job = await newPlan(page, "Refresh Jellyfin");
  const stale = await page.context().newPage();
  await stale.goto(`${h.url}/jobs/${job.id}`);
  await expect(stale.getByRole("button", { name: "Approve and run" })).toBeVisible();
  await page.goto(`${h.url}/jobs/${job.id}`);
  await page.getByRole("button", { name: "Decline" }).click();
  await expect.poll(async () => (await jobNow(page, job.id)).status).toBe("cancelled");

  await stale.getByRole("button", { name: "Approve and run" }).click();
  // Either the plain answer, or the page already showing the outcome it caught up to.
  await expect(
    stale
      .getByText("This plan was already turned down, so nothing ran.")
      .or(stale.getByText("You declined it. Nothing was changed."))
      .first(),
  ).toBeVisible();
  // The page catches up: no more Approve, and the plan never ran.
  await expect(stale.getByRole("button", { name: "Approve and run" })).toHaveCount(0);
  const after = await jobNow(page, job.id);
  expect(after.status).toBe("cancelled");
  expect(after.approvedAt).toBeFalsy();
});
