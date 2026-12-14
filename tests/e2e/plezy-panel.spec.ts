import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The Plezy panel (12-12, the owner: "make it look like Plezy inside the panel and less like
// Plex"): your Plex the way Plezy shows it, against the stand-in Plex (port 32400).

let hosts = (Date.now() + 7_777) % 60_000;
const uniqueHost = () => {
  hosts += 1;
  return `10.${1 + ((hosts >> 8) % 250)}.${1 + (hosts % 250)}.25`;
};

async function addPlex(request: APIRequestContext, run: string) {
  const res = await request.post("/api/services", {
    data: {
      name: `Plex: ${run}`,
      kind: "web",
      address: `http://${uniqueHost()}:32400`,
      category: "Media",
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  await request.post("/api/vault/secrets", {
    data: {
      name: `Plex ${run} token`,
      kind: "api-key",
      tier: "automation",
      scope: "approved-changes",
      serviceId: id,
      value: "e2e-plezy-panel-token",
    },
  });
  return id;
}

async function openPlezy(page: Page, id: string, prefs?: Record<string, unknown>) {
  // The panel's own settings live on this device (plezyPrefs.ts), like Plezy's.
  await page.addInitScript((p) => {
    if (p) window.localStorage.setItem("hearth.plezy.prefs", JSON.stringify(p));
  }, prefs ?? null);
  await page.goto(`/?panels=${encodeURIComponent("tool:plezy")}`);
  const panel = page.getByTestId("plezy-panel").first();
  await expect(panel).toBeVisible({ timeout: 20_000 });
  const pick = panel.getByTestId("plezy-server");
  if (await pick.count()) await pick.selectOption(id);
  return panel;
}

/** Settings > Players: Plezy added once, which is what offers the panel. */
async function usePlezy(request: APIRequestContext) {
  const r = await request.get("/api/players");
  const { players } = (await r.json()) as { players: { kind: string }[] };
  if (players.some((p) => p.kind === "plezy")) return;
  const add = await request.post("/api/players", { data: { kind: "plezy", name: "Plezy" } });
  expect(add.ok()).toBeTruthy();
}

test.describe("the Screening Room", () => {
  test.describe.configure({ mode: "serial" });
  let id = "";
  test.beforeAll(async ({ request }, info) => {
    await request.post("/api/test/fake-apps", { data: { reset: true } });
    id = await addPlex(request, `screening-${info.project.name}${Date.now() % 100000}`);
    await usePlezy(request);
  });

  test("Home: a hero, Continue watching with time left, and Recently added", async ({ page }) => {
    test.setTimeout(90_000);
    const panel = await openPlezy(page, id);
    await expect(panel.getByTestId("plezy-hero")).toBeVisible({ timeout: 20_000 });
    const cont = panel.getByTestId("plezy-continue");
    await expect(cont).toContainText("Signal Hill");
    await expect(cont).toContainText(/min left/);
    await page.screenshot({ path: test.info().outputPath("plezy-home.png"), fullPage: false });
    await expect(
      panel.getByTestId("plezy-posters").first().getByTestId("plezy-poster").first(),
    ).toBeVisible();
  });

  test("a show opens on its episodes, and a film can be marked watched", async ({ page }) => {
    test.setTimeout(90_000);
    // A film opens its page here; with Seerr in Hearth it can open the poster window instead.
    const panel = await openPlezy(page, id, { movieOpens: "page" });
    // Continue watching's episode opens its show, with seasons and episodes.
    await panel.getByTestId("plezy-continue").getByRole("button").first().click();
    const title = panel.getByTestId("plezy-title");
    await expect(title).toBeVisible({ timeout: 20_000 });
    await expect(title.getByTestId("plezy-episodes")).toBeVisible();
    await expect(title.getByTestId("plezy-episode").first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("plezy-show.png"), fullPage: false });
    await title.getByRole("button", { name: "Back" }).click();
    // Libraries: the films, then one marked watched through the usual approval.
    await panel.getByRole("tab", { name: "Libraries" }).click();
    await panel.getByTestId("plezy-poster").first().click();
    await expect(title).toBeVisible({ timeout: 20_000 });
    await title.getByTestId("plezy-mark").click();
    const pop = page.getByTestId("approve-here");
    await expect(pop).toBeVisible({ timeout: 15_000 });
    await expect(pop).toContainText(/Mark .+ (watched|unwatched)/);
    await pop.getByTestId("approve-here-approve").click();
    await expect(pop).toContainText(/Done/, { timeout: 20_000 });
  });

  test("the player app opens from the icon, and a title plays in it", async ({ page }) => {
    test.setTimeout(90_000);
    const panel = await openPlezy(page, id, { movieOpens: "page" });
    await expect(panel.getByTestId("plezy-launch")).toHaveAttribute("href", "plezy://open");
    await expect(panel.getByTestId("plezy-launch-icon")).toHaveAttribute("href", "plezy://open");
    await panel.getByRole("tab", { name: "Libraries" }).click();
    await panel.getByTestId("plezy-poster").first().click();
    const play = panel.getByTestId("plezy-play");
    await expect(play).toBeVisible({ timeout: 20_000 });
    // Plezy's own link names the Plex server by its machine id (deep_link.dart).
    await expect(play).toHaveAttribute(
      "href",
      /^plezy:\/\/play\?server=sample-plex-machine&id=\d+$/,
    );
  });

  test("Collections: each library's collections and what is in one", async ({ page }) => {
    test.setTimeout(90_000);
    const panel = await openPlezy(page, id);
    await panel.getByRole("tab", { name: "Collections" }).click();
    const list = panel.getByTestId("plezy-collections");
    const harbor = list.getByTestId("plezy-poster").filter({ hasText: "Harbor Classics" });
    await expect(harbor).toBeVisible({ timeout: 20_000 });
    await expect(harbor).toContainText("2");
    await harbor.click();
    const one = panel.getByTestId("plezy-collection");
    await expect(one.getByRole("heading", { name: "Harbor Classics" })).toBeVisible();
    await expect(one.getByTestId("plezy-poster")).toHaveCount(2);
    await page.screenshot({ path: test.info().outputPath("plezy-collection.png") });
  });

  test("Settings: General and Appearance, kept on this device", async ({ page }) => {
    test.setTimeout(90_000);
    const panel = await openPlezy(page, id);
    await panel.getByRole("tab", { name: "Settings" }).click();
    const settings = panel.getByTestId("plezy-settings");
    await expect(settings.getByRole("region", { name: "General" })).toBeVisible();
    await expect(settings.getByRole("region", { name: "Appearance" })).toBeVisible();
    await settings.getByTestId("plezy-theme-oled").click();
    await expect(panel.getByTestId("plezy")).toHaveAttribute("data-theme", "oled");
    await settings
      .getByRole("radiogroup", { name: "Startup section" })
      .getByRole("radio", { name: "Collections" })
      .click();
    await settings
      .getByRole("radiogroup", { name: "View mode" })
      .getByRole("radio", { name: "List" })
      .click();
    await settings.getByRole("switch", { name: "Show hero section" }).click();
    await page.screenshot({ path: test.info().outputPath("plezy-settings.png") });
    // Opened again: OLED, on Collections, as a list.
    await page.reload();
    const again = page.getByTestId("plezy-panel").first();
    await expect(again.getByTestId("plezy")).toHaveAttribute("data-theme", "oled", {
      timeout: 20_000,
    });
    await expect(again.getByTestId("plezy-collections")).toBeVisible({ timeout: 20_000 });
    await again.getByRole("tab", { name: "Home" }).click();
    await expect(again.getByTestId("plezy-continue")).toBeVisible({ timeout: 20_000 });
    await expect(again.getByTestId("plezy-hero")).toHaveCount(0);
    // Back to Plezy's defaults.
    await again.getByRole("tab", { name: "Settings" }).click();
    await again.getByTestId("plezy-settings-reset").click();
    await expect(again.getByTestId("plezy")).toHaveAttribute("data-theme", "dark");
  });

  test("the Screening Room sits with your systems, not Ember's own panels", async ({
    page,
  }, info) => {
    // A phone picks panels from a list instead of the desk's rows.
    test.skip(info.project.name === "mobile", "no desk rows on a phone");
    test.setTimeout(90_000);
    await openPlezy(page, id);
    await expect(page.getByTestId("lair-systems").getByTestId("lair-plezy")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("lair-tools").getByTestId("lair-plezy")).toHaveCount(0);
  });

  test("is only offered to people who use Plezy", async ({ page, request }, info) => {
    test.skip(info.project.name === "mobile", "no desk rows on a phone");
    test.setTimeout(90_000);
    const plezys = async () =>
      (
        (await (await request.get("/api/players")).json()) as {
          players: { id: string; kind: string }[];
        }
      ).players.filter((p) => p.kind === "plezy");
    for (const p of await plezys()) await request.delete(`/api/players/${p.id}`);
    try {
      // The desk rows show once a panel is open; the Studio needs no app.
      await page.goto(`/?panels=${encodeURIComponent("tool:premieres")}`);
      await expect(page.getByTestId("lair-systems")).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId("lair-plezy")).toHaveCount(0);
    } finally {
      await usePlezy(request);
    }
    await page.reload();
    await expect(page.getByTestId("lair-systems").getByTestId("lair-plezy")).toBeVisible({
      timeout: 20_000,
    });
  });

  test("never wears the Plezy name, and says why (edde746's trademark)", async ({ page }) => {
    test.setTimeout(90_000);
    const panel = await openPlezy(page, id, { movieOpens: "page" });
    await expect(panel).toContainText("Screening Room");
    await panel.getByTestId("plezy-poster").first().click();
    await expect(panel.getByTestId("plezy-play")).toBeVisible({ timeout: 20_000 });
    // Only the disclosure names the app, to say why the panel has its own name.
    const disclosure = panel.getByTestId("screening-disclosure");
    await expect(disclosure).toContainText("belong to its maker, edde746");
    await expect(disclosure).toContainText("not made or endorsed");
    const shown = () =>
      panel.evaluate((el) => {
        const copy = el.cloneNode(true) as HTMLElement;
        copy.querySelector('[data-testid="screening-disclosure"]')?.remove();
        return copy.textContent ?? "";
      });
    expect(await shown()).not.toMatch(/plezy/i);
    await panel.getByRole("tab", { name: "Settings" }).click();
    await expect(panel.getByTestId("plezy-settings")).toBeVisible();
    expect(await shown()).not.toMatch(/plezy/i);
    const labels = await panel
      .locator("[aria-label],[title]")
      .evaluateAll((els) =>
        els.map((e) => `${e.getAttribute("aria-label") ?? ""} ${e.getAttribute("title") ?? ""}`),
      );
    expect(labels.filter((l) => /plezy/i.test(l))).toEqual([]);
  });
});
