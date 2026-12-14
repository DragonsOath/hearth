import { expect, test, type Page } from "@playwright/test";
import { claim, freshHearth, type FreshHearth } from "./fixtures/fresh-hearth";

// Build my setup under chaos (12-13): a double click on Build, Hearth restarting mid-install, and
// the browser losing its network mid-install. The build is a test stand-in (DC_FAKE_BUILD):
// each step only takes a while, nothing is installed on the machine running the tests.

let h: FreshHearth;
test.beforeEach(async ({ page }) => {
  h = await freshHearth({ DC_FAKE_BUILD: "1", DC_FAKE_BUILD_MS: "6000" });
  await claim(page.request, h);
  await page.request.patch(`${h.url}/api/settings`, {
    data: { onboardingDone: true, journey: "build" },
  });
  const plan = await page.request.put(`${h.url}/api/plan`, {
    data: {
      answers: {
        wants: ["watch"],
        devices: ["roku"],
        experience: "new",
        budget: "free",
        pace: "build",
        media: "external",
        existingServer: "none",
        away: "home",
      },
      confirmed: true,
    },
  });
  expect(plan.status(), await plan.text()).toBe(200);
  await page.request.post(`${h.url}/api/plan/scan`);
  await page.request.put(`${h.url}/api/plan/accounts`, {
    data: { email: "chaos@example.com", username: "chaos", passwords: "generate" },
  });
  await expect
    .poll(async () => (await build(page)).next, { message: "the first app is ready to build" })
    .toBeTruthy();
});
test.afterEach(async () => h.stop());

type Step = { id: string; status: string; detail?: string; jobId?: string };
const build = async (page: Page) =>
  (await (await page.request.get(`${h.url}/api/plan/build`)).json()) as {
    steps: Step[];
    next?: string;
  };
const homelabJobs = async (page: Page) =>
  ((await (await page.request.get(`${h.url}/api/jobs`)).json()) as { title: string }[]).filter(
    (j) => j.title.startsWith("Your homelab"),
  );
async function proposeAndApprove(page: Page) {
  const job = (await (
    await page.request.post(`${h.url}/api/plan/build/propose`, { data: {} })
  ).json()) as { id: string; approval: { fingerprint: string } };
  const ok = await page.request.post(`${h.url}/api/jobs/${job.id}/decision`, {
    data: { decision: "approve", fingerprint: job.approval.fingerprint },
  });
  expect(ok.status()).toBe(200);
  return job;
}

test("a double click on Build makes one plan, and the second click gets the same one", async ({
  page,
}) => {
  const [a, b] = await Promise.all([
    page.request.post(`${h.url}/api/plan/build/propose`, { data: {} }),
    page.request.post(`${h.url}/api/plan/build/propose`, { data: {} }),
  ]);
  expect([a.status(), b.status()]).toEqual([200, 200]);
  expect(((await a.json()) as { id: string }).id).toBe(((await b.json()) as { id: string }).id);
  expect(await homelabJobs(page)).toHaveLength(1);
});

test("Hearth restarting mid-install: the step says so plainly, and planning it again finishes it once", async ({
  page,
}) => {
  const first = await proposeAndApprove(page);
  await page.goto(`${h.url}/plan?step=build`);
  // Mid-install, the PC "reboots".
  await h.stop();
  await h.start();
  const app = (await build(page)).steps.find((s) => s.jobId === first.id)!;
  expect(app.status).toBe("failed");
  expect(app.detail).toContain("Hearth restarted while this job was running");
  // On screen: what happened, and what to do next.
  await page.reload();
  await expect(page.getByText(/Hearth restarted while this job was running/).first()).toBeVisible({
    timeout: 20_000,
  });
  // Planning it again builds it once, and the build carries on.
  await proposeAndApprove(page);
  await expect
    .poll(async () => (await build(page)).steps.find((s) => s.id === app.id)?.status, {
      timeout: 30_000,
    })
    .toBe("done");
  expect(await homelabJobs(page)).toHaveLength(2);
});

test("the browser loses its network mid-install: it says so, and catches up when it's back", async ({
  page,
}) => {
  const job = await proposeAndApprove(page);
  await page.goto(`${h.url}/plan?step=build`);
  await expect(page.getByTestId("plan-progress")).toBeVisible();
  await page.context().setOffline(true);
  await expect(page.getByTestId("connection-notice")).toContainText("This device is offline", {
    timeout: 20_000,
  });
  await page.context().setOffline(false);
  // The install kept going on the server meanwhile.
  await expect
    .poll(
      async () =>
        (
          (await (await page.request.get(`${h.url}/api/jobs/${job.id}`)).json()) as {
            status: string;
          }
        ).status,
      { timeout: 30_000 },
    )
    .toBe("succeeded");
  await expect(page.getByTestId("connection-notice")).toHaveCount(0, { timeout: 30_000 });
});
