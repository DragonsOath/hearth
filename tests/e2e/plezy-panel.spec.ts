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

async function openPlezy(page: Page, id: string) {
  await page.goto(`/?panels=${encodeURIComponent("tool:plezy")}`);
  const panel = page.getByTestId("plezy-panel").first();
  await expect(panel).toBeVisible({ timeout: 20_000 });
  const pick = panel.getByTestId("plezy-server");
  if (await pick.count()) await pick.selectOption(id);
  return panel;
}

test.describe("the Plezy panel", () => {
  test.describe.configure({ mode: "serial" });
  let id = "";
  test.beforeAll(async ({ request }, info) => {
    await request.post("/api/test/fake-apps", { data: { reset: true } });
    id = await addPlex(request, `plezy-${info.project.name}${Date.now() % 100000}`);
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
    const panel = await openPlezy(page, id);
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
});
