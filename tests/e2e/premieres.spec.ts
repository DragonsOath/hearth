import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// The Studio (12-07, the owner): your own videos presented like films. Add a folder of videos,
// open one, give it a title and tagline, pick a still for the poster, and name someone from a
// still so they join the cast and are offered in every video after.

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("Studio: add a folder, open a video, and give it a poster, a story and a cast", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const run = `${testInfo.project.name}${Date.now() % 100000}`;
  const dir = mkdtempSync(path.join(tmpdir(), `premieres-${run}-`));
  const file = path.join(dir, "2024-06-01 Championship day.mp4");
  if (hasFfmpeg)
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=4:size=640x360:rate=10",
        "-pix_fmt",
        "yuv420p",
        file,
      ],
      { stdio: "ignore" },
    );
  else writeFileSync(file, "not really a video");

  // Real folders need your own systems: adopt the synthetic machine first (as the smoke test does).
  const report = await (await page.request.post("/api/discovery/scan")).json();
  const selections = report.findings
    .filter((f: { selectedByDefault: boolean }) => f.selectedByDefault)
    .map((f: { key: string; name: string }) => ({ key: f.key, name: f.name }));
  await page.request.post("/api/discovery/adopt", { data: { reportId: report.id, selections } });

  const loc = await page.request.post("/api/storage/locations", {
    data: { path: dir, label: `Videos ${run}` },
  });
  expect(loc.ok(), await loc.text()).toBe(true);
  const location = (await loc.json()) as { id: string };
  const roots = (await (await page.request.get("/api/files/roots")).json()) as { id: string }[];
  expect(roots.some((r) => r.id === location.id)).toBe(true);
  const added = await page.request.post("/api/premieres/folders", {
    data: { rootId: location.id, path: "", name: `Videos ${run}` },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const folder = (await added.json()) as { id: string };

  try {
    await page.goto(`/?panels=${encodeURIComponent("tool:premieres")}`);
    const panel = page.getByTestId("premieres-panel").first();
    await expect(panel).toBeVisible({ timeout: 20_000 });
    const tile = panel.getByTestId("premieres-video").filter({ hasText: "Championship day" });
    await expect(tile).toBeVisible();
    await expect(tile).toContainText("Not started");
    await tile.click();

    const ws = panel.getByTestId("premiere-workspace");
    await expect(ws.getByTestId("premiere-title")).toHaveValue("Championship day");
    await ws.getByRole("radio", { name: "Sports" }).click();
    await ws.getByTestId("premiere-tagline").fill("One season. One shot.");
    await ws.getByTestId("premiere-maker").fill("Coach Dana");
    const poster = ws.getByTestId("premiere-poster");
    await expect(poster).toContainText("One season. One shot.");
    await expect(poster.getByTestId("premiere-poster-credits")).toContainText("Head coach");
    await expect(ws.getByTestId("premiere-saved")).toHaveText("Saved", { timeout: 10_000 });
    // Gameplay and Adventure (12-13): their own words on the poster, then back to Sports.
    await ws.getByRole("radio", { name: "Gameplay" }).click();
    await expect(poster.getByTestId("premiere-poster-credits")).toContainText("Played by");
    await ws.getByRole("radio", { name: "Adventure" }).click();
    await expect(poster.getByTestId("premiere-poster-credits")).toContainText("Filmed by");
    await ws.getByRole("radio", { name: "Sports" }).click();
    await expect(poster.getByTestId("premiere-poster-credits")).toContainText("Head coach");
    await expect(ws.getByTestId("premiere-saved")).toHaveText("Saved", { timeout: 10_000 });

    if (hasFfmpeg) {
      const stills = ws.getByTestId("premiere-stills");
      await expect(stills.getByRole("button").first()).toBeVisible({ timeout: 60_000 });
      await stills.getByRole("button").nth(3).click();
      await expect(poster.locator("img")).toBeVisible();

      await ws.getByTestId("premiere-name-someone").click();
      const picker = page.getByTestId("premiere-face-picker");
      await expect(picker).toBeVisible();
      const area = picker.getByTestId("premiere-face-area");
      const box = (await area.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 5 });
      await page.mouse.up();
      await picker.getByTestId("premiere-face-name").fill(`Sam ${run}`);
      await picker.getByTestId("premiere-face-save").click();
      await expect(picker).toHaveCount(0);
      await expect(ws.getByTestId("premiere-cast")).toContainText(`Sam ${run}`);
      await expect(poster.getByTestId("premiere-poster-credits")).toContainText(`Sam ${run}`);

      const results = await new AxeBuilder({ page })
        .include('[data-testid="premiere-workspace"]')
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        results.violations
          .filter((v) => v.impact === "serious" || v.impact === "critical")
          .map((v) => `${v.id}: ${v.help}`),
      ).toEqual([]);
      await page.screenshot({
        path: `test-results/screens/${testInfo.project.name}/premieres.png`,
      });

      // Named once: they're in People, offered for every video after.
      await panel.getByRole("tab", { name: "People" }).click();
      await expect(panel.getByTestId("premieres-people")).toContainText(`Sam ${run}`);
      const people = (await (await page.request.get("/api/premieres")).json()) as {
        people: { id: string; name: string }[];
      };
      for (const p of people.people.filter((x) => x.name === `Sam ${run}`))
        await page.request.delete(`/api/premieres/people/${p.id}`);
    } else {
      await expect(ws).toContainText("needs ffmpeg");
    }
  } finally {
    await page.request.delete(`/api/premieres/folders/${folder.id}`);
    await page.request.delete(`/api/storage/locations/${location.id}`);
  }
});
