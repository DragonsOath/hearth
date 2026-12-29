import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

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
