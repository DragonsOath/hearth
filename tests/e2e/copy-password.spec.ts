import { expect, test } from "@playwright/test";
// The owner the tests sign in as (claim.setup.ts).
const OWNER_PASSWORD = "e2e owner password";

// A strong password per app, without the vault chore (11-29): Copy password beside each app's
// Open button after a build (confirm it's you, then it's on the clipboard), and every login in one
// file a password manager imports.

test("Copy password beside Open, and every login in one file for a password manager", async ({
  page,
  context,
}, info) => {
  test.setTimeout(90_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const run = `${info.project.name}${Date.now() % 100000}`;
  const value = `strong-${run}-Zq9!`;
  const added = await page.request.post("/api/vault/secrets", {
    data: {
      name: `Jellyfin ${run}: your login`,
      kind: "login",
      tier: "automation",
      value,
      username: "sam",
      endpoint: "http://homeserver:8096",
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const { id } = (await added.json()) as { id: string };
  try {
    await page.request.delete("/api/plan");
    await page.request.post("/api/plan/scan", { data: {} });
    await page.request.put("/api/plan", {
      data: { answers: { wants: ["watch"], devices: [] }, removed: [], confirmed: true },
    });
    await page.request.put("/api/plan/accounts", {
      data: { email: "sam@example.com", username: "sam", passwords: "generate" },
    });
    // A built Jellyfin, as the build would show it, with the login it made.
    await page.route("**/api/plan/build", (r) =>
      r.fulfill({
        json: {
          steps: [
            {
              id: "jellyfin",
              name: "Jellyfin",
              what: "Plays your movies and shows.",
              status: "done",
              url: "http://homeserver:8096",
            },
          ],
          notBuilt: [],
          passwords: "generate",
          username: "sam",
          downloads: { setUp: false, wanted: false, vpn: "not asked", keepItFree: true },
        },
      }),
    );
    await page.route("**/api/plan/build/logins", (r) =>
      r.fulfill({
        json: { logins: [{ app: "jellyfin", name: "Jellyfin", username: "sam", secretId: id }] },
      }),
    );
    // When it's been a while since you confirmed it's you, Hearth asks first.
    await page.goto("/plan?step=7");
    const copy = page.getByTestId("build-progress").getByTestId("copy-password");
    await expect(copy).toBeVisible({ timeout: 20_000 });
    await copy.getByTestId("copy-password-button").click();
    const confirm = copy.locator("#confirm-identity");
    if (await confirm.isVisible().catch(() => false)) {
      await confirm.fill(OWNER_PASSWORD);
      await copy.getByRole("button", { name: "Confirm" }).click();
    }
    await expect(copy.getByTestId("copy-password-button")).toHaveText("Password copied");
    await expect(copy).toContainText("clears from the clipboard in 30 seconds");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(value);
    await page.getByTestId("build-progress").screenshot({
      path: `test-results/screens/${info.project.name}/copy-password.png`,
    });

    // The download, for a password manager.
    const box = page.getByTestId("export-logins");
    await expect(box).toContainText("delete it right after importing");
    const download = page.waitForEvent("download");
    await box.getByTestId("export-logins-button").click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("hearth-logins.csv");
    const text = await (await file.createReadStream()).toArray();
    const csv = Buffer.concat(text as Buffer[]).toString("utf8");
    expect(csv).toContain("name,url,username,password,note");
    expect(csv).toContain(`Jellyfin ${run},http://homeserver:8096,sam,${value},Saved by Hearth`);
    await expect(box.getByTestId("export-logins-done")).toContainText("then delete the file");
  } finally {
    await page.request.delete(`/api/vault/secrets/${id}`);
  }
});
