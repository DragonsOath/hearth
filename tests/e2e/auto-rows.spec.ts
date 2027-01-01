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

// 12-31, from Ember's own account of "add 6 rows to my Automated Rows lineup": every edit of the
// draft took a plan, the lineup's sheet could not be found from another conversation, a 13th row
// was refused with a bare "Error", and rows landed in more libraries than anyone said.
test("Ember adds rows from another conversation with no plan, and the lineup says where rows land and how many it holds", async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  await page.request.post("/api/test/fake-apps", { data: { plexBig: true } });
  const id = await addPlex(page, `Plex: direct ${testInfo.project.name}`);
  const q = `serviceId=${encodeURIComponent(id)}`;
  // The test AI answers (connected for this test, put back as it was after).
  const ws = (await (await page.request.get("/api/workspace")).json()) as {
    operator: { agentId?: string | null };
  };
  const wasConnected = Boolean(ws.operator.agentId);
  await page.request.post("/api/agent/providers/claude-code/connect", { data: {} });
  type Row = { id: string; name: string; titles?: Record<string, string[]> };
  type View = {
    state: string;
    changed?: boolean;
    conversationId?: string;
    draft?: { rows: Row[]; skipLibraries?: string[] };
    approved?: { rows: Row[] };
    libraries?: Record<string, { name: string }>;
    note?: string;
    added?: { id: string; name: string; libraries: { id: string; name: string }[] };
  };
  const view = async () =>
    (await (await page.request.get(`/api/home-rows/auto?${q}`)).json()) as View;
  const onPlex = async () =>
    Object.values(
      (
        (await (await page.request.get(`/api/home-rows/options?${q}`)).json()) as {
          collections: Record<string, { title: string }[]>;
        }
      ).collections,
    )
      .flat()
      .map((c) => c.title);
  const plans = async () =>
    (
      (await (await page.request.get("/api/jobs")).json()) as { title: string; status: string }[]
    ).filter((j) => j.title.includes(`Plex: direct ${testInfo.project.name}`));
  // Ember's own edits since `from`, as the audit log has them.
  const emberEdits = async (from: string) =>
    (
      (await (await page.request.get("/api/audit?limit=100")).json()) as {
        at: string;
        actor: string;
        action: string;
        detail?: { status?: number };
      }[]
    ).filter(
      (a) =>
        a.at >= from &&
        a.actor === "agent" &&
        a.action === "Ember used Hearth: POST /api/home-rows/auto/rows" &&
        a.detail?.status === 200,
    ).length;
  let conversation: string | undefined;
  try {
    // A lineup of seven rows, approved and live on Plex.
    await page.addInitScript(() => localStorage.setItem("dc-ember-mark-seen", "1"));
    await page.goto(`/?panels=${encodeURIComponent(`tool:home-rows@${id}~auto`)}`);
    const card = page.getByTestId("auto-rows-card").first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.getByTestId("auto-rows-build").click();
    const board = page.getByTestId("auto-rows-board").first();
    await expect(board).toBeVisible({ timeout: 30_000 });
    await board.getByTestId("auto-rows-surprise").first().click();
    const rows = board.getByTestId("auto-rows-row");
    await expect(rows).toHaveCount(7, { timeout: 20_000 });
    await board.getByTestId("auto-rows-approve").click();
    await board.getByRole("button", { name: /Approve and run/ }).click({ timeout: 20_000 });
    await expect.poll(async () => (await view()).state, { timeout: 30_000 }).toBe("active");
    const live = (await view()).approved!.rows.map((r) => r.name);
    // The setup conversation (Build with Ember asked in the background) is linked by now.
    await expect.poll(async () => (await view()).conversationId, { timeout: 60_000 }).toBeTruthy();
    const setUpIn = (await view()).conversationId;
    const plansBefore = (await plans()).length;
    const from = new Date().toISOString();

    // Asked in a brand-new conversation, while the lineup is open on screen: Ember finds the
    // lineup, adds three rows straight to the draft, and says where each landed.
    const asked = await page.request.post("/api/agent/conversations", {
      data: { text: "Add 3 rows to my automated rows lineup" },
    });
    expect(asked.ok(), await asked.text()).toBe(true);
    const said = (await asked.json()) as { conversationId: string; reply?: string };
    conversation = said.conversationId;
    expect(conversation).not.toBe(setUpIn);
    expect(said.reply).toContain("I added 3 rows to the draft");
    expect(said.reply).toMatch(/\((Movies|TV Shows)(, (Movies|TV Shows))?\)/);
    // Putting it on Plex stayed the owner's: Ember asked and was refused.
    expect(said.reply).toContain("I asked and got 403");

    // The sheet shows them without a reload, as changes that are not live.
    await expect(rows).toHaveCount(10, { timeout: 30_000 });
    await expect(board).toContainText("changes not live yet");
    const now = await view();
    expect(now.draft!.rows).toHaveLength(10);
    expect(now.approved!.rows).toHaveLength(7);
    expect(now.changed).toBe(true);
    // No plan was made for it, each edit is on the record as Ember's, and Plex has only the
    // seven rows that were approved.
    expect((await plans()).length).toBe(plansBefore);
    expect(await emberEdits(from)).toBe(3);
    const added = now.draft!.rows.map((r) => r.name).filter((n) => !live.includes(n));
    expect(added).toHaveLength(3);
    expect((await onPlex()).filter((n) => added.includes(n))).toEqual([]);
    // The lineup's sheet is beside the conversation the owner asked in.
    expect(now.conversationId).toBe(conversation);
    const beside = (await (
      await page.request.get(`/api/workspaces?conversationId=${encodeURIComponent(conversation)}`)
    ).json()) as { title: string }[];
    expect(beside.map((w) => w.title)).toContain(
      `Automated rows: Plex: direct ${testInfo.project.name}`,
    );

    // Which libraries a row is in: a row with movies and shows is in both, and it can leave one.
    const both = now.draft!.rows.find((r) => Object.keys(r.titles ?? {}).length > 1)!;
    expect(both, "a row in two libraries").toBeTruthy();
    const second = board.getByTestId("auto-rows-row-also").filter({
      has: page.getByRole("heading", { level: 4, name: both.name, exact: true }),
    });
    await expect(second).toHaveCount(1);
    const leave = second.getByTestId("auto-rows-leave");
    await expect(leave).toHaveAccessibleName(/^Take out of (Movies|TV Shows): “.+”$/);
    await leave.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `test-results/screens/${testInfo.project.name}/auto-rows-libraries.png`,
    });
    await leave.click();
    await expect(second).toHaveCount(0);
    await expect(board.getByTestId("auto-rows-said")).toContainText(
      "and stays out. It is still in",
    );
    expect(
      Object.keys((await view()).draft!.rows.find((r) => r.id === both.id)!.titles ?? {}),
    ).toHaveLength(1);

    // A whole library out of the row ideas, and back.
    const libs = board.getByTestId("auto-rows-library");
    await expect(libs).toHaveCount(2);
    const tv = libs.filter({ has: page.getByRole("heading", { level: 3, name: /TV Shows/ }) });
    await tv.getByTestId("auto-rows-leave-library").click();
    await expect(libs).toHaveCount(1);
    const out = board.getByTestId("auto-rows-left-out");
    await expect(out).toContainText("TV Shows is left out: row ideas never go there.");
    expect((await view()).draft!.skipLibraries).toHaveLength(1);
    await out.getByTestId("auto-rows-put-back").click();
    await expect(libs).toHaveCount(2);
    await expect(out).toHaveCount(0);
    await expect(board.getByTestId("auto-rows-said")).toContainText(
      "TV Shows is back in the lineup",
    );

    // A 13th row and more: the lineup holds 24, says so near the cap, and the refusal past it
    // is a plain reason.
    const have = (await view()).draft!.rows.length;
    for (let i = have; i < 24; i++) {
      const r = await page.request.post(`/api/home-rows/auto/rows?${q}`, {
        data: { template: "crowd-pleasers", name: `More to watch ${i + 1}` },
      });
      expect(r.ok(), await r.text()).toBe(true);
    }
    await expect(rows).toHaveCount(24, { timeout: 30_000 });
    await expect(board.getByTestId("auto-rows-cap")).toHaveText("of 24");
    await expect(board.getByTestId("auto-rows-full")).toContainText(
      "The lineup is full at 24 rows. Remove a row to add another.",
    );
    await expect(board.getByTestId("auto-rows-add")).toHaveCount(0);
    const full = await page.request.post(`/api/home-rows/auto/rows?${q}`, {
      data: { template: "hidden-gems" },
    });
    expect(full.status()).toBe(400);
    expect(((await full.json()) as { message: string }).message).toBe(
      "The lineup is full: it has 24 rows and a lineup holds at most 24. Remove or replace a row first.",
    );
    const bad = await page.request.post(`/api/home-rows/auto/rows?${q}`, {
      data: { template: "hiden-gems" },
    });
    expect(((await bad.json()) as { message: string }).message).toContain(
      'There is no row idea called "hiden-gems".',
    );

    // Nothing sideways on a phone, and the new controls read well.
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      ),
    ).toBe(true);
    const axe = await new AxeBuilder({ page })
      .include('[data-testid="auto-rows-board"]')
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    // Still only the approved seven on Plex.
    expect((await onPlex()).filter((n) => /^More to watch/.test(n) || added.includes(n))).toEqual(
      [],
    );
  } finally {
    await page.request.post(`/api/home-rows/auto/disable?${q}`, { data: { remove: false } });
    await page.request.post("/api/test/fake-apps", { data: { reset: true } });
    if (conversation)
      await page.request.delete(`/api/agent/conversations/${encodeURIComponent(conversation)}`);
    if (!wasConnected) await page.request.post("/api/agent/disconnect", { data: {} });
  }
});
