import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// Ember Automated Rows (owner spec 12-28): a whole lineup made, refined and approved without
// typing a word, on the stand-in Plex's big made-up library. Nothing reaches Plex until the plan
// is approved; then the rows are on Plex's Home after its own rows, and the card says when the
// next refresh is.

const host = (end: number) =>
  `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.${end}`;

async function addPlex(page: Page, name: string) {
  const res = await page.request.post("/api/services", {
    data: { name, kind: "web", address: `http://${host(57)}:32400`, category: "Media" },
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
      value: "e2e-auto-rows",
    },
  });
  return id;
}

test("a lineup is made, refined and approved without typing, and goes on Plex only after approval", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.request.post("/api/test/fake-apps", { data: { plexBig: true } });
  const id = await addPlex(page, `Plex: auto ${testInfo.project.name}`);
  try {
    await page.goto(`/?panels=${encodeURIComponent(`tool:home-rows@${id}`)}`);
    const card = page.getByTestId("auto-rows-card").first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId("auto-rows-state")).toHaveText("Off");

    // On: the Forge opens with the lineup editor; nothing changed on Plex.
    await card.getByRole("switch", { name: "Ember Automated Rows" }).click();
    const board = page.getByTestId("auto-rows-board").first();
    await expect(board).toBeVisible({ timeout: 30_000 });
    // On a phone the Forge sheet is the one panel showing: the state is read from Hearth there.
    const state = async () =>
      (
        (await (
          await page.request.get(`/api/home-rows/auto?serviceId=${encodeURIComponent(id)}`)
        ).json()) as { state: string }
      ).state;
    await expect.poll(state).toBe("setup");

    // No words needed: a starting lineup, then one row replaced.
    await board.getByTestId("auto-rows-surprise").first().click();
    const rows = board.getByTestId("auto-rows-row");
    await expect(rows).toHaveCount(7, { timeout: 20_000 });
    const second = rows.nth(1);
    const before = await second.locator("h4").innerText();
    const others = await Promise.all([0, 2, 3].map((i) => rows.nth(i).locator("h4").innerText()));
    await second.getByTestId("auto-rows-replace").click();
    await expect(second.locator("h4")).not.toHaveText(before, { timeout: 20_000 });
    await expect(second.locator("h4")).not.toHaveText(/Finding/);
    expect(await Promise.all([0, 2, 3].map((i) => rows.nth(i).locator("h4").innerText()))).toEqual(
      others,
    );

    const opts = async () =>
      (await (
        await page.request.get(`/api/home-rows/options?serviceId=${encodeURIComponent(id)}`)
      ).json()) as {
        collections: Record<string, { title: string }[]>;
      };
    const names = async () =>
      Object.values((await opts()).collections)
        .flat()
        .map((c) => c.title);
    const lineup = await rows.locator("h4").allInnerTexts();
    expect((await names()).some((n) => lineup.includes(n))).toBe(false);

    // Approve: a plan to OK; only then is it on Plex.
    await board.getByTestId("auto-rows-approve").click();
    await board.getByRole("button", { name: /Approve and run/ }).click({ timeout: 20_000 });
    await expect.poll(state, { timeout: 30_000 }).toBe("active");
    await expect
      .poll(async () => (await names()).filter((n) => lineup.includes(n)).length, {
        timeout: 20_000,
      })
      .toBeGreaterThanOrEqual(lineup.length);

    const axeBoard = await new AxeBuilder({ page })
      .include('[data-testid="auto-rows-board"]')
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(axeBoard.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

    // Back in Home rows, the card says it is on and when the next refresh is.
    await page.goto(`/?panels=${encodeURIComponent(`tool:home-rows@${id}`)}`);
    await expect(card.getByTestId("auto-rows-state")).toHaveText("On", { timeout: 30_000 });
    await expect(card).toContainText("Next refresh");
    const results = await new AxeBuilder({ page })
      .include('[data-testid="auto-rows-card"]')
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  } finally {
    await page.request.post(`/api/home-rows/auto/disable?serviceId=${encodeURIComponent(id)}`, {
      data: { remove: false },
    });
    await page.request.post("/api/test/fake-apps", { data: { reset: true } });
  }
});
