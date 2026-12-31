import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

// Ember Automated Rows (owner spec 12-28): a whole lineup made, refined and approved without
// typing a word, on the stand-in Plex's big made-up library. Nothing reaches Plex until the plan
// is approved; then the rows are on Plex's Home after its own rows, and the card says when the
// next refresh is.
//
// 12-31, the owner: "Why don't I see Continue Watching and Recently Released or Recently Added as
// category options? I want certain rows pinned and never changed." Plex's own rows are in the
// lineup as locked rows (moved, never changed), and a pinned row keeps its category and titles.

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
    // arrows move a row within its library, never past either end of it. Plex's own rows on
    // Home are in the list too, as locked rows (12-31), so the first line is one of those.
    const libs = board.getByTestId("auto-rows-library");
    await expect(libs.first().getByRole("heading", { level: 3 })).toContainText(/Movies|TV Shows/);
    const cardsIn = (lib: Locator) => lib.locator("ol > li");
    await expect(libs.first().getByTestId("auto-rows-locked").first()).toBeVisible();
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

test("a pinned row never changes, and Plex's own rows are locked rows the lineup is ordered around", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  await page.request.post("/api/test/fake-apps", { data: { plexBig: true } });
  const id = await addPlex(page, `Plex: pins ${testInfo.project.name}`);
  const q = `serviceId=${encodeURIComponent(id)}`;
  type Row = { id: string; name: string; pinned: boolean; titles?: Record<string, string[]> };
  type View = {
    state: string;
    draft?: { rows: Row[]; order?: Record<string, string[]> };
    approved?: { rows: Row[] };
    home?: Record<string, { id: string; title: string; plex: boolean }[]>;
    continueWatching?: boolean;
  };
  const view = async () =>
    (await (await page.request.get(`/api/home-rows/auto?${q}`)).json()) as View;
  const plexRows = async (lib: string) =>
    (
      (await (await page.request.get(`/api/home-rows/options?${q}`)).json()) as {
        rows: Record<string, { id: string; title: string; home: boolean; recommended: boolean }[]>;
      }
    ).rows[lib]!;
  try {
    await page.addInitScript(() => localStorage.setItem("dc-ember-mark-seen", "1"));
    await page.goto(`/?panels=${encodeURIComponent(`tool:home-rows@${id}~auto`)}`);
    const card = page.getByTestId("auto-rows-card").first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.getByTestId("auto-rows-build").click();
    const board = page.getByTestId("auto-rows-board").first();
    await expect(board).toBeVisible({ timeout: 30_000 });
    await board.getByTestId("auto-rows-surprise").first().click();
    await expect(board.getByTestId("auto-rows-row")).toHaveCount(7, { timeout: 20_000 });

    // Continue Watching: the fixed first line, with a lock and nothing to press.
    const fixed = board.getByTestId("auto-rows-continue");
    await expect(fixed).toContainText("Continue Watching");
    await expect(fixed).toContainText("Plex's own row, never changed");
    await expect(fixed.getByTestId("auto-rows-lock")).toBeVisible();
    await expect(fixed.getByRole("button")).toHaveCount(0);

    // Movies: Recently Added is a locked row above Ember's rows. Recently Released is not on
    // Home in this Plex, so it is not listed.
    const movies = board.getByTestId("auto-rows-library").filter({
      has: page.getByRole("heading", { level: 3, name: /Movies/ }),
    });
    const lines = () => movies.locator("ol > li h4").allInnerTexts();
    const added = movies.getByTestId("auto-rows-locked").filter({ hasText: "Recently Added" });
    await expect(added).toHaveCount(1);
    await expect(added).toContainText("Plex's own row, never changed");
    await expect(added.getByTestId("auto-rows-lock")).toBeVisible();
    await expect(movies.getByText("Recently Released")).toHaveCount(0);
    // Only its place can change: two arrows, and no Replace, Refresh titles, Edit, Pin or Remove.
    await expect(added.getByRole("button")).toHaveCount(2);
    expect((await lines())[0]).toBe("Recently Added Movies");
    const before = await plexRows("1");

    // Moved down once: Ember's first Movies row now sits above Recently Added.
    const first = (await lines())[1]!;
    await added
      .getByRole("button", { name: /Move “Recently Added Movies” down in Movies/ })
      .click();
    await expect.poll(lines).toEqual([first, "Recently Added Movies", ...(await lines()).slice(2)]);

    // Pin that first row: the card says it never changes and its change buttons are gone.
    const pinned = movies.getByTestId("auto-rows-row").filter({
      has: page.getByRole("heading", { level: 4, name: first, exact: true }),
    });
    await pinned.getByTestId("auto-rows-pin").click();
    await expect(pinned.getByTestId("auto-rows-pin")).toHaveAttribute("aria-pressed", "true");
    await expect(pinned).toContainText("Pinned: never changes");
    await expect(pinned.getByTestId("auto-rows-pinned-note")).toBeVisible();
    await expect(pinned.getByTestId("auto-rows-replace")).toHaveCount(0);
    await expect(pinned.getByTestId("auto-rows-refresh")).toHaveCount(0);
    const mine = (await view()).draft!.rows.find((r) => r.name === first)!;
    expect(mine.pinned).toBe(true);
    const titles = JSON.stringify(mine.titles);

    // Surprise me again: every other row may change, the pinned one does not.
    const again = page.waitForResponse(
      (r) => r.url().includes("/surprise") && r.request().method() === "POST",
    );
    await board.getByTestId("auto-rows-surprise").first().click();
    expect((await again).ok()).toBe(true);
    const kept = (await view()).draft!.rows.find((r) => r.id === mine.id)!;
    expect(kept.name).toBe(first);
    expect(JSON.stringify(kept.titles)).toBe(titles);
    // Hearth refuses a refresh of it for anyone, Ember too.
    const refused = await page.request.post(`/api/home-rows/auto/rows/${mine.id}/refresh?${q}`);
    expect(refused.ok()).toBe(false);
    expect(await refused.text()).toContain("is pinned, so it never changes");

    // Nothing sideways on a phone, with the locked cards and the pinned one in view.
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      ),
    ).toBe(true);
    for (const el of [fixed, added, pinned]) {
      const box = (await el.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
    }
    const axe = await new AxeBuilder({ page })
      .include('[data-testid="auto-rows-board"]')
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

    // Approved: on Plex the pinned row is above Recently Added, which is otherwise as it was.
    await board.getByTestId("auto-rows-approve").click();
    await expect(
      board.getByText(/Recently Added Movies \(Plex's own row, not changed\)/),
    ).toBeVisible({
      timeout: 20_000,
    });
    await board.getByRole("button", { name: /Approve and run/ }).click({ timeout: 20_000 });
    await expect.poll(async () => (await view()).state, { timeout: 30_000 }).toBe("active");
    const onHome = async () => (await plexRows("1")).filter((h) => h.home).map((h) => h.title);
    await expect.poll(async () => (await onHome()).indexOf(first), { timeout: 20_000 }).toBe(1);
    const home = await onHome();
    expect(home.slice(0, 3)).toEqual(["Continue Watching", first, "Recently Added Movies"]);
    const after = await plexRows("1");
    for (const h of before) expect(after.find((x) => x.id === h.id)).toEqual(h);

    // A refresh: other rows get fresh titles, the pinned row keeps exactly its own, and the
    // locked rows stay where they were put.
    const live = (await view()).approved!;
    const run = await page.request.post(`/api/home-rows/auto/refresh-now?${q}`);
    expect(run.ok(), await run.text()).toBe(true);
    const fresh = (await view()).approved!;
    expect(JSON.stringify(fresh.rows.find((r) => r.id === mine.id)!.titles)).toBe(titles);
    expect(
      fresh.rows.some(
        (r) =>
          r.id !== mine.id &&
          JSON.stringify(r.titles) !== JSON.stringify(live.rows.find((x) => x.id === r.id)?.titles),
      ),
    ).toBe(true);
    expect((await onHome()).slice(0, 3)).toEqual(home.slice(0, 3));
  } finally {
    await page.request.post(`/api/home-rows/auto/disable?${q}`, { data: { remove: false } });
    await page.request.post("/api/test/fake-apps", { data: { reset: true } });
  }
});
