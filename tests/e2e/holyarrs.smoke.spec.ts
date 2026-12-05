import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// HolyArrs from Hearth: one panel for everything it watches, against a stand-in HolyArrs 1.3.26
// (DC_FAKE_APPS, port 6262) whose answers copy HolyArrs' own JSON.

test("HolyArrs panel: requests, problems, library, downloads, this week and the rest", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const run = `${testInfo.project.name}${Date.now() % 100000}`;
  const host = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.14`;
  const request = page.request;
  await request.post("/api/test/fake-apps", { data: { reset: true } });
  const res = await request.post("/api/services", {
    data: {
      name: `Home HolyArrs ${run}`,
      kind: "web",
      address: `http://${host}:6262`,
      category: "Media",
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const holy = ((await res.json()) as { id: string }).id;
  await request.post("/api/vault/secrets", {
    data: {
      name: "HolyArrs test key",
      kind: "api-key",
      tier: "automation",
      scope: "read",
      serviceId: holy,
      value: "e2e-holyarrs-key",
    },
  });
  try {
    await page.goto(`/?service=${holy}`);
    const panel = page.getByTestId("holyarrs-dashboard");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByTestId("holyarrs-waiting-count")).toHaveText("2");
    await expect(panel.getByTestId("holyarrs-update")).toContainText("1.3.27 is out");
    await expect(panel.getByTestId("holyarrs-library")).toContainText("130 missing");
    const problems = panel.getByTestId("holyarrs-problems");
    await expect(problems).toContainText("TV disk");
    await expect(problems).toContainText("Needs a decision: Nosferatu (2024)");
    await expect(problems).toContainText("Reported: No sound");
    await expect(problems).toContainText("Source Indexer B");
    await expect(panel.getByTestId("holyarrs-ask").first()).toContainText("Arrival (2016)");
    await expect(panel.getByTestId("holyarrs-download")).toContainText("64%");
    await expect(panel.getByTestId("holyarrs-upcoming-item").first()).toContainText("S05E09");
    await expect(panel.getByTestId("holyarrs-arrived")).toContainText("Season 5 is here");
    await expect(panel.getByTestId("holyarrs-activity")).toContainText("Imported Conclave");
    await expect(panel.getByTestId("holyarrs-jobs")).toContainText("Refresh titles");
    await expect(panel.getByTestId("holyarrs-subtitles")).toContainText("4 for 2 titles");
    await expect(panel.getByTestId("holyarrs-server")).toContainText("Plex");
    await page.screenshot({
      path: `test-results/screens/${testInfo.project.name}/holyarrs-panel.png`,
      fullPage: true,
    });

    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(
      axe.violations
        .filter((v) => v.impact === "serious" || v.impact === "critical")
        .map((v) => v.id),
    ).toEqual([]);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  } finally {
    await request.post(`/api/services/${holy}/remove`, { data: {} });
    await request.post("/api/test/fake-apps", { data: { reset: true } });
    for (const g of (await (await request.get("/api/desk/groups")).json()) as { id: string }[])
      await request.delete(`/api/desk/groups/${g.id}`);
  }
});
