import { expect, test } from "@playwright/test";

// An existing Jellyfin keeps its keys in its own database (11-29): instead of copying one from
// Jellyfin's dashboard, you sign in once and Hearth makes its own key there, against the
// stand-in Jellyfin (port 8096; "alex" is an administrator, "kid" is not).

test("Jellyfin: sign in once and Hearth makes its own key", async ({ page }, info) => {
  test.setTimeout(90_000);
  const run = `${info.project.name}${Date.now() % 100000}`;
  const host = `10.${1 + (Date.now() % 250)}.${info.project.name === "mobile" ? 2 : 1}.21`;
  const added = await page.request.post("/api/services", {
    data: {
      name: `Jellyfin ${run}`,
      kind: "web",
      address: `http://${host}:8096`,
      category: "Media",
    },
  });
  expect(added.status(), await added.text()).toBe(201);
  const { id } = (await added.json()) as { id: string };
  try {
    await page.goto("/vault");
    const row = page
      .getByTestId("service-credentials")
      .getByRole("listitem")
      .filter({ hasText: `Jellyfin ${run}` });
    await expect(row).toContainText("No credential yet", { timeout: 20_000 });
    await row.getByRole("button", { name: "Add" }).click();
    const sheet = page.getByRole("dialog", { name: `Add Jellyfin ${run}'s API key` });
    const box = sheet.getByTestId("media-sign-in");
    await expect(box).toContainText("Sign in to Jellyfin");
    // Pasting a key yourself still works, under it.
    await expect(sheet).toContainText("Or paste a key you made yourself");

    // Not an administrator: said plainly, nothing stored.
    await box.getByTestId("media-sign-in-user").fill("kid");
    await box.getByTestId("media-sign-in-password").fill("e2e-pass");
    await box.getByTestId("media-sign-in-submit").click();
    await expect(box.getByRole("alert")).toContainText("isn't an administrator");

    await box.getByTestId("media-sign-in-user").fill("alex");
    await box.getByTestId("media-sign-in-submit").click();
    await expect(sheet.getByTestId("media-sign-in-done")).toContainText("Your login wasn't kept");
    await sheet.screenshot({
      path: `test-results/screens/${info.project.name}/jellyfin-sign-in-key.png`,
    });
    await sheet.getByRole("button", { name: "Done" }).click();
    await expect(row).toContainText("made by signing in to Jellyfin");
    await expect(row).toContainText("Works");
  } finally {
    await page.request.post(`/api/services/${id}/remove`, { data: {} });
  }
});

test("Jellyfin's own panel: Connect Jellyfin signs in there too, no key to copy", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  const run = `${info.project.name}${Date.now() % 100000}p`;
  const host = `10.${1 + ((Date.now() + 7) % 250)}.${info.project.name === "mobile" ? 4 : 3}.21`;
  const added = await page.request.post("/api/services", {
    data: {
      name: `Jellyfin ${run}`,
      kind: "web",
      address: `http://${host}:8096`,
      category: "Media",
    },
  });
  expect(added.status(), await added.text()).toBe(201);
  const { id } = (await added.json()) as { id: string };
  try {
    await page.goto(`/?panels=${encodeURIComponent(`service:${id}@overview`)}`);
    const needs = page.getByTestId("needs-key");
    await expect(needs).toBeVisible({ timeout: 20_000 });
    const box = needs.getByTestId("media-sign-in");
    await expect(box).toContainText("Sign in to Jellyfin");
    await box.getByTestId("media-sign-in-user").fill("alex");
    await box.getByTestId("media-sign-in-password").fill("e2e-pass");
    await box.getByTestId("media-sign-in-submit").click();
    // Connected: the panel reads Jellyfin, and the paste box is gone.
    await expect(page.getByTestId("needs-key")).toHaveCount(0, { timeout: 20_000 });
    await page.screenshot({
      path: `test-results/screens/${info.project.name}/jellyfin-panel-sign-in.png`,
    });
  } finally {
    await page.request.post(`/api/services/${id}/remove`, { data: {} });
  }
});
