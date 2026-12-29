import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// Working from a phone (owner 12-28: "On the phone I can't see the work ... I also need quick
// access to the lair chat and wherever the approvals go"). The Lair's chat and the approvals are
// in the bottom bar, a plan is approved from the list in one tap, and a Forge lineup gets the
// screen with its Approve bar always in view above the tab bar.

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "the phone's own layout");
});

const host = (end: number) =>
  `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.${end}`;

async function addPlex(page: Page, name: string) {
  const res = await page.request.post("/api/services", {
    data: { name, kind: "web", address: `http://${host(58)}:32400`, category: "Media" },
  });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  await page.request.post("/api/vault/secrets", {
    data: {
      name: `${name} key`,
      kind: "api-key",
      tier: "automation",
      scope: "approved-changes",
      serviceId: id,
      value: "e2e-phone-work",
    },
  });
  return id;
}

test("the bottom bar has the Lair chat and Approvals, and a plan is approved from the list", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.request.post("/api/test/fake-apps", { data: { plexBig: true } });
  const id = await addPlex(page, `Plex: phone ${Date.now()}`);
  const q = `serviceId=${encodeURIComponent(id)}`;
  try {
    await page.request.post(`/api/home-rows/auto/enable?${q}`, { data: {} });
    await page.request.post(`/api/home-rows/auto/surprise?${q}`, { data: {} });
    const plan = (await (
      await page.request.post(`/api/home-rows/auto/approve?${q}`, { data: {} })
    ).json()) as { jobId: string };

    await page.goto("/");
    const bar = page.getByTestId("tab-bar");
    await expect(bar.getByTestId("tab-ask")).toHaveText("Lair chat");
    const approvals = bar.getByTestId("tab-approvals");
    await expect(approvals).toBeVisible();
    await expect(bar.getByTestId("tab-approvals-count")).not.toHaveText("0");

    // One tap: the list of what needs you, solid, with Approve right on the plan.
    await approvals.click();
    const sheet = page.getByRole("dialog", { name: "Requires your attention" });
    await expect(sheet).toBeVisible();
    await expect(approvals).toHaveAttribute("aria-current", "page");
    const card = sheet
      .getByTestId("cave-job")
      .filter({ hasText: "Turn on automated rows" })
      .first();
    await expect(card).toBeVisible();
    // The steps fold away so Approve is in reach; they open on a tap.
    await expect(card.getByTestId("job-steps")).toBeHidden();
    expect(await new AxeBuilder({ page }).include("dialog").analyze()).toMatchObject({
      violations: [],
    });
    await card.getByRole("button", { name: /^Approve/ }).click();
    await expect
      .poll(
        async () =>
          ((await (await page.request.get(`/api/jobs/${plan.jobId}`)).json()) as { status: string })
            .status,
        { timeout: 20_000 },
      )
      .not.toBe("awaiting-approval");

    // The Lair chat tab opens Ember's chat.
    await page.keyboard.press("Escape");
    await bar.getByTestId("tab-ask").click();
    await expect(page).toHaveURL(/view=chat/);
    await expect(bar.getByTestId("tab-ask")).toHaveAttribute("aria-current", "page");
  } finally {
    await page.request.post(`/api/home-rows/auto/disable?${q}`, { data: { remove: false } });
    await page.request.delete(`/api/services/${encodeURIComponent(id)}`);
  }
});

test("a Forge lineup gets the screen, with Approve always above the tab bar", async ({ page }) => {
  test.setTimeout(120_000);
  await page.request.post("/api/test/fake-apps", { data: { plexBig: true } });
  const id = await addPlex(page, `Plex: sheet ${Date.now()}`);
  const q = `serviceId=${encodeURIComponent(id)}`;
  try {
    const on = (await (
      await page.request.post(`/api/home-rows/auto/enable?${q}`, { data: {} })
    ).json()) as { workspaceId: string };
    await page.request.post(`/api/home-rows/auto/surprise?${q}`, { data: {} });

    await page.goto(`/?panels=${encodeURIComponent(`workspace:${on.workspaceId}`)}`);
    const board = page.getByTestId("auto-rows-board");
    await expect(board).toHaveAttribute("data-flow", "true", { timeout: 30_000 });
    const panel = page.getByTestId("workspace-panel");
    const approve = page.getByTestId("auto-rows-approve");
    const bar = page.getByTestId("tab-bar");
    const above = async () =>
      (await approve.boundingBox())!.y + (await approve.boundingBox())!.height <=
      (await bar.boundingBox())!.y;
    await expect(approve).toBeVisible();
    expect(await above()).toBe(true);

    // Scrolled to the end of the lineup: the header has gone, Approve is still in view.
    await panel.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(panel.getByRole("heading", { level: 2 })).not.toBeInViewport();
    await expect(approve).toBeInViewport();
    expect(await above()).toBe(true);
    // Most of the screen is the lineup, not chrome (it was a sliver, 12-28).
    const rows = board.getByTestId("auto-rows-row");
    await expect(rows.first()).toBeVisible();
    const panelBox = (await panel.boundingBox())!;
    expect(panelBox.height).toBeGreaterThan(page.viewportSize()!.height * 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  } finally {
    await page.request.post(`/api/home-rows/auto/disable?${q}`, { data: { remove: false } });
    await page.request.delete(`/api/services/${encodeURIComponent(id)}`);
  }
});
