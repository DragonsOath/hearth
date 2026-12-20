import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Shared Vault, against the stand-in Immich (port 2283), never a real library: a folder made
// through one approved plan, people sharing into it, the folder's grid with its filters and the
// viewer, marking it done and back, and an invite made and cancelled.

let hosts = (Date.now() + 23_000) % 60_000;
const host = () => {
  hosts += 1;
  return `10.${1 + ((hosts >> 8) % 250)}.${1 + (hosts % 250)}.29`;
};

async function addImmich(request: APIRequestContext, run: string) {
  const res = await request.post("/api/services", {
    data: {
      name: `Immich vault ${run}`,
      kind: "web",
      address: `http://${host()}:2283`,
      category: "Files & Photos",
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  await request.post("/api/vault/secrets", {
    data: {
      name: `Immich vault ${run} key`,
      kind: "api-key",
      tier: "automation",
      scope: "approved-changes",
      serviceId: id,
      value: "e2e-im-vault",
    },
  });
  return id;
}

const device = () => (test.info().project.name === "mobile" ? "mobile" : "desktop");
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `test-results/screens/${device()}/${name}.png` });

async function openPanel(page: Page) {
  await page.goto(`/?panels=${encodeURIComponent("tool:shared-vault")}`);
  const panel = page.getByTestId("shared-vault-panel");
  await expect(panel).toBeVisible({ timeout: 20_000 });
  return panel;
}

test("Shared Vault: a folder made and approved, people's photos in it, done, and an invite", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const run = String(Date.now()).slice(-6);
  const name = `Beach weekend ${run}`;
  await addImmich(request, run);
  const panel = await openPanel(page);

  // New Folder: an event folder in Sky, approved where it was asked for.
  await panel.getByTestId("vault-new-folder").click();
  const dialog = page.getByTestId("vault-new-folder-dialog");
  await dialog.getByTestId("vault-folder-name").fill(name);
  const everyday = dialog.getByLabel(/The everyday folder/);
  if (await everyday.isChecked()) await everyday.uncheck();
  await dialog.getByRole("button", { name: "Sky" }).click();
  await shot(page, "shared-vault-new-folder");
  await dialog.getByTestId("vault-folder-make").click();
  const pop = page.getByTestId("approve-here");
  await expect(pop).toContainText(`Make the Shared Vault folder "${name}"`, { timeout: 15_000 });
  await pop.getByTestId("approve-here-approve").click();
  await expect(pop).toContainText(/Immich confirms it/, { timeout: 30_000 });
  await pop.getByTestId("approve-here-close").click();

  // Sam and Jordan share into it; the card says who added what.
  const seeded = await request.post("/api/test/fake-apps", { data: { immichVault: name } });
  expect(seeded.ok()).toBe(true);
  await page.reload();
  const card = page.getByTestId("vault-folder").filter({ hasText: name });
  await expect(card).toContainText("15 photos · 2 videos", { timeout: 20_000 });
  await expect(card.getByTestId("vault-activity")).toContainText(
    "Sam added 12 photos and 2 videos, 2 h ago",
  );
  await shot(page, "shared-vault-folders");

  // Inside: everything, videos only, one person; the viewer says who shared it.
  await card.click();
  const view = page.getByTestId("vault-folder-view");
  await expect(view.getByTestId("vault-item")).toHaveCount(17);
  await shot(page, "shared-vault-folder");
  await view.getByRole("radio", { name: "Videos only" }).click();
  await expect(view.getByTestId("vault-item")).toHaveCount(2);
  await view.getByRole("radio", { name: "Everything" }).click();
  await view.getByTestId("vault-filter-person").selectOption({ label: "Jordan" });
  await expect(view.getByTestId("vault-item")).toHaveCount(3);
  await view.getByTestId("vault-item").first().click();
  const viewer = page.getByTestId("vault-viewer");
  await expect(viewer.getByTestId("vault-viewer-who")).toContainText("Shared by Jordan");
  await expect(viewer.getByTestId("vault-download")).toHaveAttribute("href", /\/original\//);
  await shot(page, "shared-vault-viewer");
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();

  // Mark done: it moves to Finished; Reopen brings it back.
  await view.getByTestId("vault-folder-menu").click();
  await page.getByRole("menuitem", { name: "Mark done" }).click();
  await view.getByRole("button", { name: "Folders" }).click();
  await expect(
    page
      .getByRole("list", { name: "Finished folders" })
      .getByTestId("vault-folder")
      .filter({ hasText: name }),
  ).toBeVisible();
  await page.getByTestId("vault-folder").filter({ hasText: name }).click();
  await page.getByTestId("vault-folder-menu").click();
  await page.getByRole("menuitem", { name: "Reopen" }).click();
  await page.getByRole("button", { name: "Folders" }).click();
  await expect(
    page
      .getByRole("list", { name: "Active folders" })
      .getByTestId("vault-folder")
      .filter({ hasText: name }),
  ).toBeVisible();

  // Free up space: Immich's duplicate found, one copy kept, the other deleted through a plan.
  await panel.getByTestId("vault-free-up-space").click();
  const space = page.getByTestId("vault-space");
  await expect(space).toContainText("Shared Vault holds", { timeout: 20_000 });
  await space.getByTestId("vault-pick-dups").click();
  await expect(space.getByTestId("vault-space-total")).toContainText("1 chosen");
  await shot(page, "shared-vault-space");
  await space.getByTestId("vault-space-delete").click();
  await expect(pop).toContainText(/Free up .* in Shared Vault/, { timeout: 15_000 });
  await expect(pop).toContainText("never sent again");
  await pop.getByTestId("approve-here-approve").click();
  await expect(pop).toContainText(/Immich confirms it/, { timeout: 30_000 });
  await pop.getByTestId("approve-here-close").click();
  await expect(space.getByTestId("vault-pick-dups")).toBeHidden({ timeout: 15_000 });
  await panel.getByRole("tab", { name: "Folders" }).click();

  // An invite: made and kept; its link waits for outside access. Cancelled from Manage People.
  await panel.getByTestId("vault-send-invite").click();
  const invite = page.getByTestId("vault-invite-dialog");
  await invite.getByTestId("vault-invite-name").fill(`Mindy ${run}`);
  await invite.getByRole("combobox").selectOption({ label: name });
  await invite.getByTestId("vault-invite-make").click();
  await expect(invite.getByTestId("vault-invite-waiting")).toContainText(
    `Mindy ${run}'s invite is made`,
  );
  await invite.getByRole("button", { name: "Close" }).click();
  await panel.getByTestId("vault-manage-people").click();
  const person = page.getByTestId("vault-person").filter({ hasText: `Mindy ${run}` });
  await expect(person).toContainText("Invited, not joined yet");
  await shot(page, "shared-vault-people");
  await person.getByTestId("vault-cancel-invite").click();
  await expect(person).toBeHidden();
});
