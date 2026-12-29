import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { pauseOthers, resumeOthers } from "./fixtures/other-apps";

// Season followers (docs/design/SEASON_FOLLOWING.md, part 1), against the stand-in Plex: Alex
// (the server's owner, Plex's account 1) and sam each finished season 1 of Signal Hill; Kids, a
// managed user, is two episodes in. The card at the bottom of Home rows lists who follows what;
// Check now reads Plex's history again, and only what is new.

test("the list shows who finished a season, the owner included, and Check now picks up a new play", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const request = page.request;
  await request.post("/api/test/fake-apps", { data: { reset: true } });
  const host = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.61`;
  const res = await request.post("/api/services", {
    data: {
      name: `Plex: seasons ${testInfo.project.name}`,
      kind: "web",
      address: `http://${host}:32400`,
      category: "Media",
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  await request.post("/api/vault/secrets", {
    data: {
      name: `Plex seasons ${testInfo.project.name} token`,
      kind: "api-key",
      tier: "automation",
      scope: "approved-changes",
      serviceId: id,
      value: "e2e-season-followers",
    },
  });
  try {
    await page.goto(`/?panels=${encodeURIComponent(`tool:home-rows@${id}`)}`);
    const card = page.getByTestId("season-followers").first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.scrollIntoViewIfNeeded();
    // Rows of this Plex only: other tests' servers may be listed too.
    const mine = card.locator(`[data-testid="season-follower"][data-server="${id}"]`);
    await expect(mine).toHaveCount(0);

    // Check now: the words on the button say what is happening, then the list is there.
    const check = card.getByTestId("season-followers-check");
    await expect(check).toHaveText("Check now");
    await check.click();
    await expect(check).toHaveText("Checked", { timeout: 30_000 });
    // The card shows the first eight followers; other tests' servers may fill those.
    const showAll = card.getByRole("button", { name: /^Show all \d+$/ });
    if (await showAll.count()) await showAll.click();
    const followers = card.getByTestId("season-followers-list").locator(`[data-server="${id}"]`);
    await expect(followers).toHaveCount(2);
    // The owner's own account follows like anyone else.
    const alex = followers.filter({ hasText: "Alex" });
    await expect(alex).toContainText("Signal Hill");
    await expect(alex).toContainText("Finished season 1");
    await expect(followers.filter({ hasText: "sam" })).toContainText("Finished season 1");
    await expect(card.getByTestId("season-followers-checked")).toContainText("Last read");

    // Kids is partway through: one press away, with how far.
    await card.getByTestId("season-followers-others").click();
    const progress = card.getByTestId("season-followers-progress").locator(`[data-server="${id}"]`);
    await expect(progress).toHaveCount(1);
    await expect(progress).toContainText("Kids");
    await expect(progress).toContainText("Watching season 1 (2 of 3)");
    const shot = testInfo.outputPath("season-followers.png");
    await card.screenshot({ path: shot });
    await testInfo.attach("season-followers", { path: shot, contentType: "image/png" });

    const axe = await new AxeBuilder({ page })
      .include('[data-testid="season-followers"]')
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

    // Kids watches the last episode: the next check makes Kids a follower too.
    await request.post("/api/test/fake-apps", {
      data: { plexWatch: { account: 103, key: "213" } },
    });
    await expect(check).toHaveText("Check now", { timeout: 10_000 });
    await check.click();
    await expect(followers).toHaveCount(3, { timeout: 30_000 });
    await expect(followers.filter({ hasText: "Kids" })).toContainText("Finished season 1");

    // What Hearth hands out is where each account stands, never the plays themselves.
    const view = (await (await request.get("/api/season-follows")).json()) as {
      entries: { serviceId: string; account: string; state: string }[];
    };
    expect(
      view.entries
        .filter((e) => e.serviceId === id && e.state === "following")
        .map((e) => e.account),
    ).toEqual(expect.arrayContaining(["Alex", "sam", "Kids"]));
    expect(JSON.stringify(view)).not.toContain('"plays"');
  } finally {
    await request.post(`/api/services/${id}/remove`, { data: {} });
    await request.post("/api/test/fake-apps", { data: { reset: true } });
  }
});

// Part 2: a follower's new season. The stand-in Plex has seasons 1 and 2 of Signal Hill; the
// stand-in request app (TMDB's dates) lists a third, announced for a date ten weeks out; the
// stand-in Sonarr does not have the show, and its own search finds it. Once Alex finishes season
// 2, the card says season 3 is coming and that an approval waits; approving adds the show to
// Sonarr monitoring only season 3, and the card then says it is monitored.

async function addApp(
  request: APIRequestContext,
  name: string,
  port: number,
  category: string,
  value: string,
) {
  const host = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.62`;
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

test("a followed show's next season shows on the card, and one approval monitors it in Sonarr", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const request = page.request;
  const run = testInfo.project.name;
  await request.post("/api/test/fake-apps", { data: { reset: true } });
  await request.post("/api/test/fake-apps", { data: { media: { reset: true } } });
  await request.post("/api/test/season-news-reset", { data: {} });
  const plex = await addApp(request, `Plex: new seasons ${run}`, 32400, "Media", "e2e-new-seasons");
  const sonarr = await addApp(
    request,
    `Sonarr: new seasons ${run}`,
    8990,
    "Downloads",
    "e2e-8990-key",
  );
  const seerr = await addApp(
    request,
    `Seerr: new seasons ${run}`,
    5055,
    "Media",
    `e2e-seasons-${run}`,
  );
  // A Sonarr another test left behind would be the one the show is added to: paused meanwhile.
  const paused = await pauseOthers(request, [plex, sonarr, seerr]);
  const SHOW = "tvdb:990200";
  const view = async (path = "/api/season-follows") =>
    (await (await request.get(path)).json()) as {
      shows: {
        showKey: string;
        season: number;
        status: string;
        card?: string;
        jobId?: string;
        followers?: string[];
      }[];
      rows: { serviceId: string; enabled: boolean; chosen: boolean }[];
    };
  try {
    await page.goto(`/?panels=${encodeURIComponent(`tool:home-rows@${plex}`)}`);
    const card = page.getByTestId("season-followers").first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.scrollIntoViewIfNeeded();
    const check = card.getByTestId("season-followers-check");
    await check.click();
    await expect(check).toHaveText("Checked", { timeout: 30_000 });

    // Alex and sam finished season 1; season 2 is on Plex already, so there is nothing to ask.
    const show = card.locator(`[data-testid="new-season"][data-show="${SHOW}"]`);
    await expect(show).toBeVisible({ timeout: 20_000 });
    await expect(show).toContainText("Signal Hill");
    await expect(show).toContainText("Season 2 premiered March 1, 2019");
    await expect(show).toContainText("Alex and sam finished season 1");
    await expect(show.getByTestId("new-season-state")).toHaveText("In your library");
    await expect(card.getByTestId("new-seasons-waiting")).toHaveCount(0);

    // The row's switch for this Plex: off, because Home rows was never set up on it.
    const row = card.locator(`[data-testid="new-seasons-row"][data-server="${plex}"]`);
    await expect(row.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    await expect(row.getByTestId("new-seasons-row-line")).toContainText(
      "Home rows is not set up on this server yet",
    );

    // The owner switches it on: nothing has arrived, so nothing is put on Plex yet.
    await row.getByRole("switch").click();
    await expect(row.getByRole("switch")).toHaveAttribute("aria-checked", "true");
    await expect(row.getByTestId("new-seasons-row-line")).toHaveText(
      "On: nothing new in it right now",
      { timeout: 20_000 },
    );
    expect((await view()).rows.find((x) => x.serviceId === plex)).toMatchObject({
      enabled: true,
      chosen: true,
    });

    // Alex watches season 2 to the end: season 3, announced with a date, is the question now.
    for (const key of ["221", "222", "223"])
      await request.post("/api/test/fake-apps", { data: { plexWatch: { account: 1, key } } });
    await expect(check).toHaveText("Check now", { timeout: 10_000 });
    await check.click();
    await expect(show.getByTestId("new-season-state")).toHaveText("Waiting for your OK", {
      timeout: 30_000,
    });
    await expect(show).toContainText(/Season 3 comes out [A-Z][a-z]+ \d{1,2}, \d{4}/);
    await expect(show).toContainText("Alex finished season 2");
    await expect(card.getByTestId("new-seasons-waiting")).toHaveText("1 waiting for you");
    const shot = testInfo.outputPath("new-seasons-waiting.png");
    await card.screenshot({ path: shot });
    await testInfo.attach("new-seasons-waiting", { path: shot, contentType: "image/png" });
    const axe = await new AxeBuilder({ page })
      .include('[data-testid="season-followers"]')
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

    // One card, in the owner's words, as one of Hearth's ordinary plans: it waits for them.
    const mine = (await view()).shows.find((x) => x.showKey === SHOW)!;
    expect(mine).toMatchObject({ season: 3, status: "ask", card: "waiting", followers: ["Alex"] });
    const job = (await (await request.get(`/api/jobs/${mine.jobId}`)).json()) as {
      title: string;
      reason: string;
      status: string;
      requestedBy: string;
      steps: { label: string; serviceId: string }[];
    };
    expect(job).toMatchObject({
      title: "Monitor season 3 of Signal Hill",
      status: "awaiting-approval",
      requestedBy: "you",
    });
    expect(job.reason).toMatch(
      /^Alex finished Season 2 of Signal Hill\. Season 3 comes out [A-Z][a-z]+ \d{1,2}, \d{4} \(not in Sonarr yet\)\. Monitor it so it downloads when it comes out\?$/,
    );
    expect(job.steps.map((x) => x.label)).toEqual([
      expect.stringMatching(/^Add Signal Hill \(2018\) to Sonarr/),
      expect.stringMatching(/^Monitor season 3 of Signal Hill in Sonarr/),
    ]);
    expect(job.steps.every((x) => x.serviceId === sonarr)).toBe(true);
    // Looking again never makes a second card.
    await expect(check).toHaveText("Check now", { timeout: 10_000 });
    await check.click();
    await expect(check).toHaveText("Checked", { timeout: 30_000 });
    expect((await view()).shows.find((x) => x.showKey === SHOW)!.jobId).toBe(mine.jobId);

    // Ember sees the season and that an approval waits, never who watched what.
    const forEmber = await view("/api/home-rows/new-seasons");
    expect(forEmber.shows.find((x) => x.showKey === SHOW)).toMatchObject({ card: "waiting" });
    expect(JSON.stringify(forEmber)).not.toContain("Alex");

    // Review opens the plan; approving runs it against Sonarr.
    await show.getByTestId("new-season-review").click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${mine.jobId}`));
    await expect(page.getByText("Monitor season 3 of Signal Hill").first()).toBeVisible({
      timeout: 20_000,
    });
    await page.getByRole("button", { name: /Approve and run/ }).click({ timeout: 20_000 });
    await expect
      .poll(
        async () =>
          ((await (await request.get(`/api/jobs/${mine.jobId}`)).json()) as { status: string })
            .status,
        { timeout: 60_000 },
      )
      .toBe("succeeded");

    // Back on the card: Sonarr has the show now, monitoring season 3 and nothing else.
    await page.goto(`/?panels=${encodeURIComponent(`tool:home-rows@${plex}`)}`);
    const after = page
      .getByTestId("season-followers")
      .first()
      .locator(`[data-testid="new-season"][data-show="${SHOW}"]`);
    await expect(after.getByTestId("new-season-state")).toHaveText("Monitored in Sonarr", {
      timeout: 30_000,
    });
    expect((await view()).shows.find((x) => x.showKey === SHOW)).toMatchObject({
      season: 3,
      status: "monitored",
      card: "approved",
    });
    const done = testInfo.outputPath("new-seasons-monitored.png");
    await page.getByTestId("season-followers").first().screenshot({ path: done });
    await testInfo.attach("new-seasons-monitored", { path: done, contentType: "image/png" });
  } finally {
    await resumeOthers(request, paused);
    for (const id of [plex, sonarr, seerr])
      await request.post(`/api/services/${id}/remove`, { data: {} });
    await request.post("/api/test/fake-apps", { data: { reset: true } });
    await request.post("/api/test/season-news-reset", { data: {} });
  }
});
