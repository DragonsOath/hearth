import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { pauseOthers, resumeOthers } from "./fixtures/other-apps";

// Season following, part 3 (docs/design/SEASON_FOLLOWING.md): shows nobody is watching, gone
// through in the Forge. The stand-in Sonarr has four shows added most of a year ago; the stand-in
// Seerr says who asked for each; the stand-in Plex's history has no play of any of them. Night
// Harbor, Small Hours and Northwind are stale (asked for, never started); The Copper Line is
// downloading an episode, so it is left alone. The owner unticks one show (kept, remembered),
// changes what goes for another, and approves ONE plan. Nothing is removed before that.

async function addApp(
  request: APIRequestContext,
  name: string,
  port: number,
  category: string,
  value: string,
) {
  const host = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.63`;
  const res = await request.post("/api/services", {
    data: { name, kind: "web", address: `http://${host}:${port}`, category },
  });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  const key = await request.post("/api/vault/secrets", {
    data: {
      name: `${name} key`,
      kind: "api-key",
      tier: "automation",
      scope: "approved-changes",
      serviceId: id,
      value,
    },
  });
  expect(key.ok(), await key.text()).toBe(true);
  return id;
}

test("the stale list is gone through in the Forge: untick to keep, change what goes, approve one plan", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const request = page.request;
  const run = testInfo.project.name;
  await request.post("/api/test/fake-apps", { data: { reset: true } });
  await request.post("/api/test/fake-apps", { data: { media: { reset: true } } });
  await request.post("/api/test/season-news-reset", { data: {} });
  const plex = await addApp(request, `Plex: stale ${run}`, 32400, "Media", "e2e-stale-plex");
  const sonarr = await addApp(request, `Sonarr: stale ${run}`, 8990, "Downloads", "e2e-8990-key");
  const seerr = await addApp(request, `Seerr: stale ${run}`, 5055, "Media", `e2e-stale-${run}`);
  await request.post("/api/test/fake-apps", {
    data: {
      media: {
        showRequests: [
          { tvdbId: 70001, tmdbId: 5001, title: "Night Harbor", by: "jordan_p", daysAgo: 200 },
          { tvdbId: 70002, tmdbId: 5002, title: "The Copper Line", by: "jordan_p", daysAgo: 200 },
          { tvdbId: 70003, tmdbId: 5003, title: "Small Hours", by: "Morgan", daysAgo: 180 },
          { tvdbId: 70004, tmdbId: 5004, title: "Northwind", by: "Morgan", daysAgo: 150 },
        ],
      },
    },
  });
  type Sheet = {
    id: string;
    spec: { title: string; items: { id: string; values: Record<string, unknown> }[] };
    selections: Record<string, string>;
    plans?: { jobId: string; status: string; items: Record<string, { status: string }> }[];
  };
  const stale = async () =>
    (await (await request.get("/api/stale-shows")).json()) as {
      kept: { showKey: string; title: string }[];
      sheet?: { workspaceId: string; shows: number; bytes: number };
      lastResult?: string;
    };
  const library = async () =>
    (
      (await (await request.get(`/api/services/${sonarr}/sonarr/library`)).json()) as {
        series: { title: string; monitored: boolean; episodeFiles: number }[];
      }
    ).series;
  // Sonarrs and request apps other tests left behind hold the same stand-in shows: paused for
  // this test, so the list and the plan are this Sonarr's and this Seerr's.
  const paused = await pauseOthers(request, [plex, sonarr, seerr]);
  try {
    await page.goto(`/?panels=${encodeURIComponent(`tool:home-rows@${plex}`)}`);
    const card = page.getByTestId("season-followers").first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    const section = card.getByTestId("stale-shows");
    await section.scrollIntoViewIfNeeded();
    await expect(section).toContainText("Nothing is removed until you approve the plan there.");

    // Look now: the words on the button say what is happening, then the list is in the Forge.
    const look = section.getByTestId("stale-look");
    await expect(look).toHaveText("Look now");
    await look.click();
    await expect
      .poll(async () => (await stale()).sheet?.workspaceId, { timeout: 40_000 })
      .toBeTruthy();
    const ws = (await stale()).sheet!.workspaceId;
    const sheetOf = async () =>
      (await (await request.get(`/api/workspaces/${ws}`)).json()) as Sheet;
    expect((await sheetOf()).spec.items.map((i) => i.values.sonarr)).toEqual([
      sonarr,
      sonarr,
      sonarr,
    ]);
    expect((await stale()).lastResult).toMatch(/nobody is watching, about .* to get back/);
    // Nothing on any app changed by looking.
    expect((await library()).map((x) => x.title).sort()).toEqual([
      "Night Harbor",
      "Northwind",
      "Small Hours",
      "The Copper Line",
    ]);

    await page.goto(`/?panels=workspace:${ws}`);
    const panel = page.getByTestId("workspace-panel");
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel).toContainText("Shows nobody is watching");
    await expect(panel).toContainText("Nothing is removed before that.");
    const board = panel.getByTestId("stale-board");
    await expect(board).toBeVisible();
    const mine = board.locator(`[data-testid="stale-show"][data-sonarr="${sonarr}"]`);
    await expect(mine).toHaveCount(3);
    // The Copper Line was asked for and never started too, but it is downloading now.
    await expect(board).not.toContainText("The Copper Line");

    const harbor = mine.filter({ hasText: "Night Harbor" });
    const small = mine.filter({ hasText: "Small Hours" });
    const north = mine.filter({ hasText: "Northwind" });
    await expect(harbor).toContainText("Requested, never started");
    await expect(harbor).toContainText("Requested by jordan_p (Seerr)");
    await expect(harbor).toContainText(/Added [A-Z][a-z]+ \d{1,2}, \d{4}/);
    await expect(harbor.getByTestId("stale-watched")).toHaveText("Nobody has started it");
    await expect(harbor.getByTestId("stale-size")).toHaveText("50.4 GB");
    await expect(harbor.getByTestId("stale-action")).toHaveValue("whole");
    await expect(harbor.getByTestId("stale-tick")).toHaveAttribute("aria-checked", "true");
    await expect(harbor.getByTestId("stale-detail")).toHaveText(
      "Sonarr removes the show and deletes its files.",
    );
    // The total at the top: everything ticked.
    const total = board.getByTestId("stale-total");
    await expect(total).toHaveText("76.5 GB");

    // Untick Small Hours: kept, remembered at once, and the total follows.
    await small.getByTestId("stale-tick").click();
    await expect(small).toHaveAttribute("data-choice", "keep");
    await expect(small.getByTestId("stale-size")).toHaveText("Kept");
    await expect(small.getByTestId("stale-detail")).toHaveText(
      "Kept. Hearth will not suggest it again.",
    );
    await expect(total).toHaveText("55.6 GB");
    await expect
      .poll(async () => (await stale()).kept.map((k) => k.title))
      .toContain("Small Hours");

    // Northwind: its files go, the show stays listed in Sonarr.
    await north.getByTestId("stale-action").selectOption("files");
    await expect(north).toHaveAttribute("data-choice", "files");
    await expect(north.getByTestId("stale-detail")).toHaveText(
      "Its files are deleted. The show stays listed in Sonarr, not monitored.",
    );
    await expect(total).toHaveText("55.6 GB");

    const shot = testInfo.outputPath("stale-shows-sheet.png");
    await panel.screenshot({ path: shot });
    await testInfo.attach("stale-shows-sheet", { path: shot, contentType: "image/png" });
    const axe = await new AxeBuilder({ page })
      .include('[data-testid="stale-board"]')
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

    // Review the plan: ONE plan of the owner's own, waiting; nothing removed yet.
    await board.getByTestId("stale-approve").click();
    await expect(board.getByTestId("stale-summary")).toContainText("Night Harbor: removed from", {
      timeout: 30_000,
    });
    await expect(board.getByTestId("stale-summary")).toContainText("Northwind: its files deleted");
    const jobId = (await sheetOf()).plans![0]!.jobId;
    const job = async () =>
      (await (await request.get(`/api/jobs/${jobId}`)).json()) as {
        title: string;
        status: string;
        requestedBy: string;
        steps: { label: string; itemId?: string; status: string }[];
      };
    expect(await job()).toMatchObject({
      title: "Remove 2 shows nobody is watching (55.6 GB)",
      status: "awaiting-approval",
      requestedBy: "you",
    });
    expect((await job()).steps.map((x) => x.label)).toEqual([
      expect.stringMatching(
        /^Remove Night Harbor \(2019\) from Sonarr: stale .* and delete its files$/,
      ),
      expect.stringMatching(
        /^Clear Night Harbor in Seerr: stale .*, so it can be requested again$/,
      ),
      expect.stringMatching(
        /^Delete 4 episode files \(5\.2 GB\) of Northwind: all its files, in Sonarr/,
      ),
      expect.stringMatching(/^Clear Northwind in Seerr: stale .*, so it can be requested again$/),
    ]);
    expect((await library()).length).toBe(4);

    // Approve: the plan runs, each show checked again first.
    await board.getByRole("button", { name: /Approve and run/ }).click({ timeout: 20_000 });
    await expect.poll(async () => (await job()).status, { timeout: 60_000 }).toBe("succeeded");
    const after = await library();
    expect(after.map((x) => x.title).sort()).toEqual([
      "Northwind",
      "Small Hours",
      "The Copper Line",
    ]);
    expect(after.find((x) => x.title === "Northwind")).toMatchObject({
      monitored: false,
      episodeFiles: 0,
    });
    // The kept show and the one downloading are exactly as they were.
    expect(after.find((x) => x.title === "Small Hours")).toMatchObject({ episodeFiles: 19 });
    expect(after.find((x) => x.title === "The Copper Line")).toMatchObject({ episodeFiles: 13 });
    // Each row says how it went.
    await expect(harbor.getByTestId("item-plan-status")).toHaveText("Done", { timeout: 20_000 });
    await expect(north.getByTestId("item-plan-status")).toHaveText("Done");
    // What really came back, counted only from deletes that were verified.
    await expect(board.getByTestId("stale-freed")).toContainText("55.6 GB freed so far");
    const done = testInfo.outputPath("stale-shows-done.png");
    await panel.screenshot({ path: done });
    await testInfo.attach("stale-shows-done", { path: done, contentType: "image/png" });

    // Back on the card: the Kept list, and its undo.
    await page.goto(`/?panels=${encodeURIComponent(`tool:home-rows@${plex}`)}`);
    const again = page.getByTestId("season-followers").first().getByTestId("stale-shows");
    await again.scrollIntoViewIfNeeded();
    await again.getByTestId("stale-kept-toggle").click();
    const kept = again.locator('[data-testid="stale-kept-show"][data-show="tvdb:70003"]');
    await expect(kept).toContainText("Small Hours");
    await kept.getByRole("button", { name: "Suggest Small Hours again" }).click();
    await expect(kept).toHaveCount(0, { timeout: 20_000 });
    expect((await stale()).kept.map((k) => k.showKey)).not.toContain("tvdb:70003");
    const cardAxe = await new AxeBuilder({ page })
      .include('[data-testid="stale-shows"]')
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(cardAxe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  } finally {
    await resumeOthers(request, paused);
    for (const id of [plex, sonarr, seerr])
      await request.post(`/api/services/${id}/remove`, { data: {} });
    await request.post("/api/test/fake-apps", { data: { reset: true } });
    await request.post("/api/test/fake-apps", { data: { media: { reset: true } } });
    await request.post("/api/test/season-news-reset", { data: {} });
  }
});
