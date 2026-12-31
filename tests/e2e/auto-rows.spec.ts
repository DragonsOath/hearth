import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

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
    // Ember's first-press note was seen before: Build with Ember goes straight to the Forge.
    await page.addInitScript(() => localStorage.setItem("dc-ember-mark-seen", "1"));
    await page.goto(`/?panels=${encodeURIComponent(`tool:home-rows@${id}~auto`)}`);
    const card = page.getByTestId("auto-rows-card").first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId("auto-rows-state")).toHaveText("Off");

    // Build with Ember: the Forge opens with the lineup editor, and the chat does not cover it;
    // nothing changed on Plex.
    await card.getByTestId("auto-rows-build").click();
    const board = page.getByTestId("auto-rows-board").first();
    await expect(board).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("cave-overlay")).toHaveCount(0);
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
    // The lineup is grouped by library, and a replaced row can land in another library (a TV
    // idea for a movie one), so rows are followed by name, not by place on the page.
    const lineupNow = () => rows.locator("h4").allInnerTexts();
    const second = rows.nth(1);
    const before = await second.locator("h4").innerText();
    const others = (await lineupNow()).filter((n) => n !== before).sort();
    const replaced = page.waitForResponse(
      (r) => r.url().includes("/replace") && r.request().method() === "POST",
    );
    await second.getByTestId("auto-rows-replace").click();
    expect((await replaced).ok()).toBe(true);
    await expect.poll(async () => (await lineupNow()).includes(before)).toBe(false);
    await expect(board.getByText("Finding a different idea…")).toHaveCount(0);
    const after = await lineupNow();
    expect(after.filter((n) => others.includes(n)).sort()).toEqual(others);
    expect(after.filter((n) => !others.includes(n))).toHaveLength(1);

    // Each library is its own ordered list (Plex keeps a library's rows together, 12-29): the
    // arrows move a row within its library, never past either end of it.
    const libs = board.getByTestId("auto-rows-library");
    await expect(libs.first().getByRole("heading", { level: 3 })).toContainText(/Movies|TV Shows/);
    const cardsIn = (lib: Locator) => lib.locator('[data-testid^="auto-rows-row"]');
    const namesIn = (lib: Locator) => cardsIn(lib).locator("h4").allInnerTexts();
    const libList = await libs.all();
    for (const lib of libList) {
      await expect(
        cardsIn(lib)
          .first()
          .getByRole("button", { name: /up in / }),
      ).toBeDisabled();
      await expect(
        cardsIn(lib)
          .last()
          .getByRole("button", { name: /down in / }),
      ).toBeDisabled();
    }
    const counts = await Promise.all(libList.map((l) => cardsIn(l).count()));
    const at = counts.findIndex((n) => n >= 2);
    const big = libList[at]!;
    const rest = () => Promise.all(libList.filter((_, i) => i !== at).map(namesIn));
    const restBefore = await rest();
    const was = await namesIn(big);
    await cardsIn(big)
      .first()
      .getByRole("button", { name: /down in / })
      .click();
    await expect.poll(() => namesIn(big)).toEqual([was[1], was[0], ...was.slice(2)]);
    expect(await rest()).toEqual(restBefore);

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
    await page.goto(`/?panels=${encodeURIComponent(`tool:home-rows@${id}~auto`)}`);
    await expect(card.getByTestId("auto-rows-state")).toHaveText("On", { timeout: 30_000 });
    await expect(card).toContainText("Next refresh");

    // The Schedule tab: both switches, saved at once; turning rows off says nothing changes them.
    const panel = page.getByTestId("home-rows-panel");
    await panel.getByRole("tab", { name: /Schedule/ }).click();
    const rowsSwitch = panel.getByTestId("auto-rows-switch-category");
    await expect(rowsSwitch.getByRole("switch")).toHaveAttribute("aria-checked", "true");
    await rowsSwitch.getByTestId("auto-rows-category-monthly").click();
    await expect(rowsSwitch).toContainText("Saved");
    await expect(rowsSwitch.getByTestId("auto-rows-category-monthly")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(rowsSwitch).toContainText("Next new rows");
    await rowsSwitch.getByRole("switch").click();
    await expect(rowsSwitch).toContainText("Nothing changes them without you.");
    const sched = (await (
      await page.request.get(`/api/home-rows/auto?serviceId=${encodeURIComponent(id)}`)
    ).json()) as { schedule: { category: string } };
    expect(sched.schedule.category).toBe("never");
    await expect(panel.getByTestId("home-rows-schedule")).toHaveCSS("opacity", "1");
    const axeSchedule = await new AxeBuilder({ page })
      .include('[data-testid="auto-rows-switches"]')
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(axeSchedule.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await panel.getByRole("tab", { name: /Automatic rows/ }).click();
    await expect(card).toBeVisible();
    // The tab's fade-in done, so colours are read as they are.
    await expect(panel.getByTestId("home-rows-auto")).toHaveCSS("opacity", "1");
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
