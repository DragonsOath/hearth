import { expect, test, type Page } from "@playwright/test";

// Delete project, at the bottom of a project's edit window on Home (12-24, the owner). The first
// press only opens an "Are you sure?" where Cancel has focus; Delete there is a second, separate
// press. A failure is said in the window and the project stays. Files on disk are never touched.

// The owner's screenshots (desktop 1280x800, phone 390x844), only when asked for.
const SHOTS = process.env.DC_DELETE_SHOTS;

async function shoot(page: Page, name: string, phone: boolean) {
  if (!SHOTS) return;
  // Let the opening motion settle so the picture shows the resting state.
  await page.waitForTimeout(400);
  await page.screenshot({
    path: `${SHOTS}/delete-project-${name}-${phone ? "phone" : "desktop"}.png`,
  });
}

async function openEdit(page: Page, card: ReturnType<Page["getByTestId"]>, name: string) {
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.hover();
  await page.getByRole("button", { name: `Edit ${name}` }).click();
  const dialog = page.getByTestId("edit-project-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

test("a Lair project: Cancel first, a failure keeps it, the second press deletes it", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  const phone = info.project.name === "mobile";
  if (SHOTS)
    await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1280, height: 800 });
  const name = `Plan a garden ${info.project.name} ${Date.now() % 100000}`;
  const lair = (await (
    await page.request.post("/api/projects", {
      data: { name, summary: "Beds, seeds and a watering plan.", phase: "in-progress" },
    })
  ).json()) as { id: string };
  try {
    await page.goto("/");
    const card = page.getByTestId("project-card").filter({ hasText: name });
    const dialog = await openEdit(page, card, name);
    const open = dialog.getByTestId("delete-project-open");
    await expect(open).toHaveText("Delete project");
    await expect(dialog).toContainText("Removes it from Hearth. Your files stay where they are.");
    await shoot(page, "edit", phone);

    // The first press only asks. The confirm names the project, says what goes and what stays,
    // and Cancel has focus, so Enter cancels.
    await open.click();
    const confirm = page.getByTestId("delete-project-confirm");
    await expect(confirm).toBeVisible();
    await expect(page.getByRole("alertdialog")).toContainText(`Delete ${name}?`);
    await expect(confirm).toContainText("Removed from Hearth");
    await expect(confirm).toContainText("Its checklist and its chats with Ember");
    await expect(confirm).toContainText("Files on your drives");
    await expect(confirm).toContainText("Anything outside Hearth");
    const cancel = confirm.getByTestId("delete-project-cancel");
    await expect(cancel).toBeFocused();
    await shoot(page, "confirm", phone);
    await page.keyboard.press("Enter");
    await expect(confirm).toHaveCount(0);
    await expect(dialog).toBeVisible();
    expect((await page.request.get(`/api/projects/${lair.id}`)).ok()).toBe(true);

    // A delete that fails says why in the window, and the project stays.
    await page.route(`**/api/projects/${lair.id}`, (route) =>
      route.request().method() === "DELETE"
        ? route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({
              message:
                "A plan for this project is still finishing its current step, so nothing was deleted. Try again in a minute.",
            }),
          })
        : route.fallback(),
    );
    await open.click();
    await confirm.getByTestId("delete-project-confirm-button").click();
    await expect(confirm.getByRole("alert")).toHaveText(
      "A plan for this project is still finishing its current step, so nothing was deleted. Try again in a minute.",
    );
    await expect(confirm).toBeVisible();
    await shoot(page, "error", phone);
    await page.unroute(`**/api/projects/${lair.id}`);
    expect((await page.request.get(`/api/projects/${lair.id}`)).ok()).toBe(true);

    // The second press, for real: the window closes and the card goes.
    await confirm.getByTestId("delete-project-confirm-button").click();
    await expect(page.getByTestId("edit-project-dialog")).toHaveCount(0);
    await expect(card).toHaveCount(0);
    expect((await page.request.get(`/api/projects/${lair.id}`)).status()).toBe(404);
  } finally {
    await page.request.delete(`/api/projects/${lair.id}`);
  }
});

test("a War Room project and a Council: deleted from Home, the folder kept", async ({
  page,
}, info) => {
  // No War Room projects on a phone's Home (they open on a tablet or computer).
  test.skip(info.project.name === "mobile", "War Room projects show on a computer's Home");
  test.setTimeout(90_000);
  const stamp = `${info.project.name} ${Date.now() % 100000}`;
  const war = (await (
    await page.request.post("/api/engine/projects", {
      data: { name: `Bake sale ${stamp}`, description: "Price list and a flyer." },
    })
  ).json()) as { slug: string; path: string };
  const council = (await (
    await page.request.post("/api/council", {
      data: { title: `Plan a party ${stamp}`, task: "Food and music.", start: false },
    })
  ).json()) as { id: string; project: string };
  try {
    await page.goto("/");
    const warCard = page
      .getByTestId("war-room-project-card")
      .filter({ hasText: `Bake sale ${stamp}` });
    let dialog = await openEdit(page, warCard, `Bake sale ${stamp}`);
    await dialog.getByTestId("delete-project-open").click();
    let confirm = page.getByTestId("delete-project-confirm");
    await expect(confirm).toContainText("Its folder and every file in it");
    await confirm.getByTestId("delete-project-confirm-button").click();
    await expect(page.getByTestId("edit-project-dialog")).toHaveCount(0);
    await expect(warCard).toHaveCount(0);
    const left = (await (await page.request.get("/api/engine/projects")).json()) as {
      slug: string;
    }[];
    expect(left.map((p) => p.slug)).not.toContain(war.slug);

    const councilCard = page.locator(`[data-council="${council.id}"]`);
    dialog = await openEdit(page, councilCard, `Plan a party ${stamp}`);
    await dialog.getByTestId("delete-project-open").click();
    confirm = page.getByTestId("delete-project-confirm");
    await expect(confirm).toContainText("The Council's room, its team and their chats");
    await confirm.getByTestId("delete-project-confirm-button").click();
    await expect(page.getByTestId("edit-project-dialog")).toHaveCount(0);
    await expect(councilCard).toHaveCount(0);
    const councils = (await (await page.request.get("/api/council?brief=1")).json()) as {
      councils: { id: string }[];
    };
    expect(councils.councils.map((c) => c.id)).not.toContain(council.id);
  } finally {
    await page.request.delete(`/api/engine/projects/${war.slug}/keep-files`);
    await page.request.delete(`/api/council/${council.id}/project`);
  }
});
