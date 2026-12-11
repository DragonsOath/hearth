import { expect, test } from "@playwright/test";

// The build is finished (11-22, the owner: "have Ember say congratulations, everything is built.
// I got nothing"). On any page, once: the congratulations, what was built, and Open for the
// media app; Close says so to the server. The build's state is a stand-in answer.

const done = (id: string, name: string) => ({ id, name, what: "", status: "done" });

test("a finished build congratulates them on any page, once", async ({ page }, testInfo) => {
  let closed = false;
  await page.route("**/api/plan/build/celebrated", (r) => {
    closed = true;
    return r.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/plan/build", (r) =>
    r.fulfill({
      json: {
        steps: [
          done("docker", "Docker"),
          { ...done("jellyfin", "Jellyfin"), url: "http://localhost:8096" },
          done("seerr", "Seerr"),
          done("radarr", "Radarr"),
          done("sonarr", "Sonarr"),
        ],
        notBuilt: [],
        appsFolder: "/home/sam/hearth-apps",
        done: true,
        finishedAt: new Date().toISOString(),
        ...(closed ? { celebrated: true } : {}),
      },
    }),
  );
  await page.goto("/");
  const card = page.getByRole("dialog", { name: "Congratulations, everything is built!" });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toContainText("Jellyfin, Seerr, Radarr and Sonarr");
  await expect(card.getByRole("button", { name: "Open Jellyfin" })).toBeVisible();
  await page.screenshot({
    path: `test-results/screens/${testInfo.project.name}/build-finished.png`,
  });
  // Esc closes it too, and like every way on it leads into "Make it yours" (12-06).
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(page).toHaveURL(/\/welcome\?step=you$/);
  expect(closed).toBe(true);
  await page.goto("/");
  await expect(page.getByTestId("build-finished")).toHaveCount(0);
});

test("after the congratulations, the next step is making Hearth yours", async ({ page }) => {
  // 12-05, the owner: a first build should go on to naming the computer and picking its icon,
  // their picture, the AI's look and personality, and a theme.
  let closed = false;
  await page.route("**/api/plan/build/celebrated", (r) => {
    closed = true;
    return r.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/plan/build", (r) =>
    r.fulfill({
      json: {
        steps: [
          done("docker", "Docker"),
          { ...done("jellyfin", "Jellyfin"), url: "http://x:8096" },
        ],
        notBuilt: [],
        appsFolder: "/home/sam/hearth-apps",
        done: true,
        finishedAt: new Date().toISOString(),
        ...(closed ? { celebrated: true } : {}),
      },
    }),
  );
  await page.goto("/");
  const card = page.getByRole("dialog", { name: "Congratulations, everything is built!" });
  await expect(card).toBeVisible({ timeout: 15_000 });
  const next = card.getByTestId("build-finished-yours");
  await expect(next).toBeFocused();
  // Every way on leads into "Make it yours" (12-06): no Close that skips it.
  await expect(card.getByTestId("build-finished-close")).toHaveCount(0);
  await next.click();
  await expect(page).toHaveURL(/\/welcome\?step=you$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Let's start with you");
  expect(closed).toBe(true);
  // At the end of those steps: into Hearth, never "Build my setup" again.
  await page.goto("/welcome?step=done");
  const paths = page.getByTestId("welcome-paths");
  await expect(paths.getByRole("button", { name: "Enter Hearth" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(paths.getByRole("button", { name: "Build my setup" })).toHaveCount(0);
  // Back to the app afterwards, so other tests start there.
  await page.request.patch("/api/settings", { data: { onboardingDone: true } });
});
