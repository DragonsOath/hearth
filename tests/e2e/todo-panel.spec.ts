import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The to-do list as a panel in the Lair (the owner, 2026-11-02): a switch in the row of systems,
// like Storage & Files, and on a phone a panel in the ring. And the To-do page itself, rebuilt
// to be read at a glance (the owner, 12-25: "too much on screen, too much scrolling"): one line
// per item, the views as tabs with their counts, ten rows at a time, quick actions on each row.

/** Items of this test's own (the list is shared with the other tests), newest last. */
async function addItems(request: APIRequestContext, titles: string[], priority = "high") {
  const ids: string[] = [];
  for (const title of titles) {
    const res = await request.post("/api/todos", { data: { category: "task", title, priority } });
    expect(res.status(), await res.text()).toBe(200);
    ids.push(((await res.json()) as { id: string }).id);
  }
  return ids;
}

/** Takes them off the list again, so the other tests find it as they expect. */
async function dismiss(request: APIRequestContext, ids: string[]) {
  for (const id of ids) await request.patch(`/api/todos/${id}`, { data: { status: "dismissed" } });
}

/**
 * What is too wide inside `root`: the page or the root scrolling sideways, a box in it with its
 * own sideways scroll, or anything sticking out of the root or the window.
 */
async function tooWide(page: Page, root: string) {
  return page.evaluate((selector) => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) return [`${selector} is not on the page`];
    const width = document.documentElement.clientWidth;
    const box = el.getBoundingClientRect();
    const out: string[] = [];
    const name = (e: HTMLElement) =>
      e.dataset.testid ??
      e.getAttribute("aria-label") ??
      `${e.tagName.toLowerCase()}.${[...e.classList].slice(0, 3).join(".")}`;
    if (document.documentElement.scrollWidth > width + 1)
      out.push(`the page is ${document.documentElement.scrollWidth - width}px too wide`);
    if (el.scrollWidth > el.clientWidth + 1) out.push(`${selector} scrolls sideways`);
    for (const e of el.querySelectorAll<HTMLElement>("*")) {
      const s = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height || s.visibility === "hidden") continue;
      if (/(auto|scroll)/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 1)
        out.push(`scrolls sideways: ${name(e)} (${e.scrollWidth} in ${e.clientWidth})`);
      // Off-screen on purpose (screen-reader text).
      if (r.right <= 0 || r.left >= width) continue;
      if (r.right > Math.min(width, box.right) + 1 || r.left < Math.max(0, box.left) - 1)
        out.push(`${name(e)} (${Math.round(r.left)}..${Math.round(r.right)} of ${width})`);
      if (out.length >= 12) break;
    }
    return out;
  }, root);
}

test.beforeEach(async ({ request }) => {
  const res = await request.post("/api/demo/scenario", {
    data: { scenario: "calm", replaceYourSystems: true },
  });
  expect(res.status()).toBe(204);
});

test("To-do opens as a panel in the Lair: add, tick off, see it under Done", async ({
  page,
  isMobile,
}, testInfo) => {
  const title = `Check the backup drive ${Date.now()}`;
  if (isMobile) {
    await page.goto(`/?panels=${encodeURIComponent("tool:todo")}`);
  } else {
    await page.goto("/?panels=");
    const chip = page.getByTestId("lair-todo");
    await expect(chip).toHaveAttribute("aria-pressed", "false");
    // Ember with the clipboard, beside Ember at the filing cabinet for Storage.
    await expect(chip.locator("img")).toHaveAttribute("src", "/brand/ember-todo.webp");
    await expect(page.getByTestId("lair-storage").locator("img")).toHaveAttribute(
      "src",
      "/brand/ember-storage.webp",
    );
    await chip.click();
    await expect(chip).toHaveAttribute("aria-pressed", "true");
  }
  const panel = page.getByTestId("todo-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("heading", { name: "To-do" })).toBeVisible();

  // Add one, then tick it off: it moves to Done.
  await panel.getByRole("textbox", { name: "New to-do item" }).fill(title);
  await panel.getByRole("button", { name: "Add the task" }).click();
  const item = panel.getByRole("checkbox", { name: `Mark done: ${title}` });
  await expect(item).toBeVisible();

  // Work on this (11-11): Ember gets the task with its context; nothing is ticked off.
  await panel.getByRole("button", { name: `Work on this with Ember: ${title}` }).click();
  await expect(item).not.toBeChecked();
  // The conversation is linked to the task, so the next Work on this goes back to it.
  const linked = async () => {
    const list = (await (await page.request.get("/api/todos")).json()) as {
      title: string;
      conversationId?: string;
    }[];
    return list.find((x) => x.title === title)?.conversationId;
  };
  await expect.poll(linked, { timeout: 20_000 }).toBeTruthy();
  const said = async () =>
    JSON.stringify(
      await (await page.request.get(`/api/agent/conversations/${await linked()}`)).json(),
    );
  expect(await said()).toMatch(new RegExp(`Let's work on to-do #\\d+ \\(id [^)]+\\): “${title}”`));
  if (!isMobile) {
    await panel.getByRole("button", { name: `Work on this with Ember: ${title}` }).click();
    await expect.poll(said, { timeout: 20_000 }).toMatch(/Back to to-do #\d+, “/);
  }
  await item.click();
  await expect(item).toHaveCount(0);
  await panel.getByRole("tab", { name: "Done" }).click();
  await expect(panel.getByRole("checkbox", { name: `Reopen: ${title}` })).toBeChecked();
  await page.screenshot({ path: `test-results/screens/${testInfo.project.name}/todo-panel.png` });

  // Its own switch is hidden: the panel's tabs choose, so there is one set of tabs.
  await expect(panel.getByRole("tablist", { name: "Which items" })).toBeHidden();
  const axe = await new AxeBuilder({ page }).include('[data-testid="todo-panel"]').analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual(
    [],
  );

  // The whole list is one tap away.
  await expect(panel.getByRole("link", { name: "The whole list" })).toHaveAttribute(
    "href",
    "/todo",
  );
});

test("the To-do page reads at a glance: one line each, tabs with counts, ten at a time", async ({
  page,
  isMobile,
}, testInfo) => {
  // Twelve tasks of its own, so there is more than one page whatever the other tests left.
  const stamp = Date.now();
  const ids = await addItems(
    page.request,
    Array.from({ length: 12 }, (_, i) => `Glance ${stamp} task ${i + 1}`),
  );
  try {
    await page.goto("/todo");
    // It opens on Now, and every view is a tab that says how much it holds.
    const views = page.getByRole("tablist", { name: "Which items" });
    const count = async (name: RegExp) =>
      Number((await views.getByRole("tab", { name }).innerText()).match(/\d+/)![0]);
    await expect(views.getByRole("tab", { name: /^Now \d+/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(views.getByRole("tab", { name: /^Later \d+/ })).toBeVisible();
    await expect(views.getByRole("tab", { name: /^Done \d+/ })).toBeVisible();
    // The rarely wanted lists stay out of the row of tabs.
    await expect(views.getByRole("tab", { name: /Dismissed|Everything/ })).toHaveCount(0);

    // Ten rows, and more only when asked for: no endless list.
    const rows = page.getByTestId("todo-row");
    await expect(rows).toHaveCount(10);
    await expect(page.getByTestId("todo-shown")).toHaveText(/^10 of \d+$/);
    // One compact line on a wide screen; a long title may take a second line on a phone.
    const heights = await page
      .getByTestId("todo-item")
      .evaluateAll((items) => items.map((i) => i.getBoundingClientRect().height));
    expect(Math.max(...heights)).toBeLessThanOrEqual(isMobile ? 64 : 46);
    await page.screenshot({ path: `test-results/screens/${testInfo.project.name}/todo-page.png` });
    await page.getByTestId("todo-more").click();
    await expect(rows).toHaveCount(
      Math.min(20, Number((await page.getByTestId("todo-shown").innerText()).split(" of ")[1])),
    );

    // The newest high-priority task leads the list. Its row says what kind of thing it is.
    const title = `Glance ${stamp} task 12`;
    const item = page.getByTestId("todo-item").filter({ hasText: title });
    await expect(item.getByTestId("todo-row")).toContainText("Task");
    const later = await count(/^Later/);
    if (isMobile) {
      // A touch screen has no hover: the row's own button opens its actions under it.
      await item.getByRole("button", { name: `More actions: ${title}` }).click();
      await item.getByTestId("todo-row-actions").getByRole("button", { name: "Later" }).click();
    } else {
      // With a mouse they stay out of the way until the row is pointed at.
      const quick = item.getByRole("button", { name: `Later: ${title}` });
      await expect(item.locator(".todo-quick")).toHaveCSS("opacity", "0");
      // The keyboard gets them too, on the row that holds the focus.
      await item.getByTestId("todo-row").focus();
      await expect(item.locator(".todo-quick")).toHaveCSS("opacity", "1");
      await item.hover();
      await expect(item.locator(".todo-quick")).toHaveCSS("opacity", "1");
      await expect(
        item.getByRole("link", { name: `Work on it with Ember: ${title}` }),
      ).toBeVisible();
      await expect(item.getByRole("button", { name: `Dismiss: ${title}` })).toBeVisible();
      await quick.click();
    }
    // It left Now for Later, the tab's count says so, and one click takes it back.
    await expect(item).toHaveCount(0);
    await expect.poll(() => count(/^Later/)).toBe(later + 1);
    const notice = page.getByTestId("todo-notice");
    await expect(notice).toContainText("saved for later");
    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(item).toBeVisible();
    await expect.poll(() => count(/^Later/)).toBe(later);

    // Ticking it off moves it to Done, where it can be unticked.
    await item.getByRole("checkbox", { name: `Mark done: ${title}` }).click();
    await expect(item).toHaveCount(0);
    await views.getByRole("tab", { name: /^Done/ }).click();
    await expect(page).toHaveURL(/view=done/);
    await expect(item.getByRole("checkbox", { name: `Reopen: ${title}` })).toBeChecked();

    // Filters are chips, one step away; the rarely wanted lists are there too.
    await page.getByRole("button", { name: /^Filters/ }).click();
    const more = page.getByTestId("todo-more-filters");
    const high = more.getByRole("button", { name: "High", exact: true });
    await high.click();
    await expect(page).toHaveURL(/priority=high/);
    await expect(high).toHaveAttribute("aria-pressed", "true");
    await expect(item).toBeVisible();
    await more.getByRole("button", { name: "Low", exact: true }).click();
    await expect(item).toHaveCount(0);
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(page).not.toHaveURL(/priority=/);
    await more.getByRole("button", { name: /^Everything/ }).click();
    await expect(page).toHaveURL(/view=all/);
    await expect(views.getByRole("tab", { name: /^Everything/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Everything about an item still opens on a click.
    await page.goto("/todo?view=done");
    await item.getByTestId("todo-row").click();
    const detail = page.getByTestId("todo-detail");
    await expect(detail.getByRole("button", { name: "Reopen" })).toBeVisible();
    await expect(page.getByTestId("todo-history")).toContainText("Open to Resolved");
    await page
      .getByRole("dialog", { name: /To-do #/ })
      .getByRole("button", { name: "Close" })
      .click();

    const axe = await new AxeBuilder({ page }).include("#main").analyze();
    expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual(
      [],
    );
  } finally {
    await dismiss(page.request, ids);
  }
});

test("To-do never scrolls sideways: the page and the panel at 390, 768 and 1440", async ({
  page,
  isMobile,
}) => {
  // A title with no spaces to break at, and a long one, as people really write them.
  const stamp = Date.now();
  const ids = await addItems(page.request, [
    `Fit${stamp}${"x".repeat(110)}`,
    `Fit ${stamp} look at why the nightly backup of the photos folder takes most of the night now`,
  ]);
  const problems: string[] = [];
  const check = async (what: string, root: string) => {
    const found = await tooWide(page, root);
    if (found.length) problems.push(`${what}: ${found.join("; ")}`);
  };
  try {
    // A phone is always narrow; the desktop run covers a tablet and a wide screen too.
    for (const width of isMobile ? [390] : [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/todo");
      await expect(page.getByTestId("todo-row").first()).toBeVisible();
      await check(`${width} Now`, "#main");
      await page.getByRole("button", { name: /^Filters/ }).click();
      await expect(page.getByTestId("todo-more-filters")).toBeVisible();
      await check(`${width} filters`, "#main");
      const actions = page.getByRole("button", { name: /^More actions/ }).first();
      if (await actions.isVisible()) {
        await actions.click();
        await expect(page.getByTestId("todo-row-actions")).toBeVisible();
        await check(`${width} row actions`, "#main");
      }
      await page.goto("/todo?view=all");
      await expect(page.getByTestId("todo-row").first()).toBeVisible();
      await check(`${width} Everything`, "#main");

      // In front, whatever else the Lair has open (a narrow window shows one panel at a time).
      const todo = encodeURIComponent("tool:todo");
      await page.goto(`/?panels=${todo}&focus=${todo}`);
      const panel = page.getByTestId("todo-panel");
      await expect(panel.getByRole("checkbox").first()).toBeVisible();
      await check(`${width} panel`, '[data-testid="todo-panel"]');
    }
    expect(problems, problems.join("\n")).toEqual([]);
  } finally {
    await dismiss(page.request, ids);
  }
});

test("the Lair's To-do panel shows ten at a time, and a new task is never out of sight", async ({
  page,
}) => {
  const stamp = Date.now();
  const ids = await addItems(
    page.request,
    Array.from({ length: 12 }, (_, i) => `Panel ${stamp} task ${i + 1}`),
  );
  try {
    await page.goto(`/?panels=${encodeURIComponent("tool:todo")}`);
    const panel = page.getByTestId("todo-panel");
    const boxes = panel.getByRole("checkbox");
    await expect(boxes).toHaveCount(10);
    // A new task is low priority, so it sorts last: it still shows, on top, the moment it is added.
    const title = `Panel ${stamp} added here`;
    await panel.getByRole("textbox", { name: "New to-do item" }).fill(title);
    await panel.getByRole("button", { name: "Add the task" }).click();
    await expect(boxes.first()).toHaveAccessibleName(`Mark done: ${title}`);
    await expect(boxes).toHaveCount(10);
    await panel.getByTestId("talk-todo-more").click();
    await expect.poll(() => boxes.count()).toBeGreaterThan(10);
    const list = (await (await page.request.get("/api/todos")).json()) as {
      id: string;
      title: string;
    }[];
    ids.push(list.find((t) => t.title === title)!.id);
  } finally {
    await dismiss(page.request, ids);
  }
});
