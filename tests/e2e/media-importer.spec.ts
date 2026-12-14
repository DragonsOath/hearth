import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// The Media Importer (the owner's spec, 12-14; sidelined on its own branch until he has tested
// it). The sample Hearth stands in for the importer container, MusicBrainz and a Plex music
// library: two playlists of made-up songs go in, unsure songs wait for a look, and the playlists
// are made in Plex in order. The importer's settings are one per Hearth, so this runs on desktop.

const ROAD = "https://music.example.com/playlist?list=road-trip";
const KITCHEN = "https://music.example.com/playlist?list=kitchen";

test("Media Importer: playlists in, unsure songs reviewed, playlists made in Plex", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "One importer per Hearth: desktop only.");
  test.setTimeout(180_000);
  const dir = mkdtempSync(path.join(tmpdir(), "importer-music-"));
  await page.goto(`/?panels=${encodeURIComponent("tool:importer")}`);
  const panel = page.getByTestId("importer-panel").first();
  await expect(panel).toBeVisible({ timeout: 20_000 });

  // Set up: a music folder of its own (the folder picker's choice arrives as a full path the same
  // way) and the sample Plex's music library. Nothing else in the sample Hearth is touched, so the
  // other panels' tests see it as they left it.
  await expect(panel.getByTestId("importer-setup")).toBeVisible();
  await expect(panel.getByTestId("importer-plex")).toContainText("Music (Plex)");
  const setup = await page.request.post("/api/importer/setup", {
    data: { library: dir, plex: { serviceId: "sample-plex", section: "9" } },
  });
  expect(setup.ok(), await setup.text()).toBe(true);
  await page.reload();
  await expect(panel.getByTestId("importer-overview")).toBeVisible({ timeout: 20_000 });

  // A link to the home network is refused before it's sent.
  await panel.getByRole("tab", { name: "Import" }).click();
  const links = panel.getByTestId("importer-links");
  await links.fill("http://192.168.1.20/playlist");
  await expect(panel.getByText(/own network/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Start import" })).toBeDisabled();
  await links.fill(`${ROAD}\n${KITCHEN}`);
  await expect(panel.getByText("2 links")).toBeVisible();
  await panel.getByRole("button", { name: "Start import" }).click();

  // Playlists: both read, songs filed without a click; the unavailable one is skipped.
  const road = panel.getByTestId("importer-source").filter({ hasText: "Road Trip" });
  const kitchen = panel.getByTestId("importer-source").filter({ hasText: "Kitchen Radio" });
  await expect(road).toBeVisible({ timeout: 30_000 });
  await expect(kitchen).toContainText(/1 failed/, { timeout: 60_000 });
  await expect(road).toContainText(/needs? a look/, { timeout: 60_000 });

  // Needs a look: the live take is never filed as the studio song; file it with typed details.
  await panel.getByRole("tab", { name: /Needs a look/ }).click();
  const live = panel
    .getByTestId("importer-review-card")
    .filter({ hasText: "Live at the Riverside Hall" });
  await expect(live).toBeVisible();
  await expect(live).toContainText(/live/i);
  await live.getByLabel("Album", { exact: true }).fill("Live Takes");
  await live.getByLabel("Title").fill("Slow Comet (Live)");
  await live.getByRole("button", { name: "File it with these details" }).click();
  await expect(live).toHaveCount(0);
  // The unknown home recording: fixed and filed.
  const home = panel.getByTestId("importer-review-card").filter({ hasText: "Garden Party Waltz" });
  await expect(home).toBeVisible();
  await home.getByLabel("Album", { exact: true }).fill("Home Recordings");
  await home.getByRole("button", { name: "File it with these details" }).click();
  await expect(panel.getByText("Nothing to look at")).toBeVisible({ timeout: 20_000 });

  const results = await new AxeBuilder({ page })
    .include('[data-testid="importer-panel"]')
    .analyze();
  expect(
    results.violations.filter((v) => v.impact === "critical" || v.impact === "serious"),
  ).toEqual([]);

  // Queue: what's in the library, with where it went.
  await panel.getByRole("tab", { name: "Queue" }).click();
  await panel.getByRole("radio", { name: "Done" }).click();
  await expect(
    panel
      .getByTestId("importer-track")
      .filter({ hasText: "The Lanterns/Low Tide/01 - Harbour Lights" }),
  ).toBeVisible({ timeout: 30_000 });

  // Plex: both playlists made (the dropped connection retried after a minute is not waited for).
  await panel.getByRole("tab", { name: "Playlists" }).click();
  await expect(road).toContainText("In Plex", { timeout: 60_000 });
  await expect(kitchen).toContainText("In Plex", { timeout: 60_000 });

  // Removing a playlist keeps its songs.
  await road.getByRole("button", { name: "Edit settings" }).click();
  await road.getByRole("button", { name: "Remove from the importer" }).click();
  await expect(road).toContainText("Songs already in your library stay");
  await road.getByTestId("importer-remove-confirm").click();
  await expect(road).toHaveCount(0);
  const view = (await (await page.request.get("/api/importer")).json()) as {
    overview: { tracks: number };
  };
  expect(view.overview.tracks).toBeGreaterThanOrEqual(6);
});
