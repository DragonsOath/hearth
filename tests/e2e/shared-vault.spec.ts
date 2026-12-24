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
  // No outside access at first in this one (an invite needs it).
  await request.post("/api/test/fake-apps", {
    data: { vaultBases: { invite: null, photos: null } },
  });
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
  // Made: the dialog closes (no Make it left to press twice) and the folder is listed at once.
  await expect(dialog).toBeHidden();
  await expect(panel.getByTestId("vault-folder").filter({ hasText: name })).toBeVisible({
    timeout: 10_000,
  });
  // The same name again is caught before any plan.
  await panel.getByTestId("vault-new-folder").click();
  await dialog.getByTestId("vault-folder-name").fill(name.toUpperCase());
  await expect(dialog.getByTestId("vault-folder-duplicate")).toBeVisible();
  await expect(dialog.getByTestId("vault-folder-make")).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // Sam and Jordan share into it; the card says who added what.
  const seeded = await request.post("/api/test/fake-apps", { data: { immichVault: name } });
  expect(seeded.ok()).toBe(true);
  await page.reload();
  const card = page.getByTestId("vault-folder").filter({ hasText: name });
  await expect(card).toContainText("15 photos Â· 2 videos", { timeout: 20_000 });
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
  // A readable name, and the owner's own one sticks.
  await expect(viewer.getByTestId("vault-viewer-title")).toContainText(/ Â· Jordan Â· /);
  await shot(page, "shared-vault-viewer");
  await viewer.getByTestId("vault-rename-item").click();
  const naming = page.getByTestId("vault-name-dialog");
  await naming.getByLabel("Name").fill("Jordan at the lake");
  await naming.getByRole("button", { name: "Save" }).click();
  await expect(naming).toBeHidden();
  await expect(viewer.getByTestId("vault-viewer-title")).toHaveText("Jordan at the lake");
  // Back to its readable name (the other device's run sees the same photo).
  const href = String(await viewer.getByTestId("vault-download").getAttribute("href"));
  const reset = await page.request.put(href.replace(/\/original\/([^/]+)$/, "/items/$1/name"), {
    data: { name: null },
  });
  expect(reset.ok()).toBe(true);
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

  // No invite without outside access: its link could never be shown. With it, an invite is made
  // and can be cancelled from Manage People.
  await panel.getByTestId("vault-send-invite").click();
  const invite = page.getByTestId("vault-invite-dialog");
  await invite.getByTestId("vault-invite-name").fill(`Mindy ${run}`);
  await expect(invite.getByTestId("vault-invite-needs-outside")).toBeVisible();
  await expect(invite.getByTestId("vault-invite-make")).toBeDisabled();
  await invite.getByRole("button", { name: "Cancel" }).click();
  await request.post("/api/test/fake-apps", {
    data: { vaultBases: { invite: "https://join.example.com", photos: null } },
  });
  await page.reload();
  // The stand-in Immich is 3.2: long videos can't come in from outside until it is updated.
  const old = panel.getByTestId("vault-immich-old");
  await expect(old).toContainText("Long videos over 100 MB need Immich 4.0 or newer");
  await expect(old.getByTestId("vault-immich-update")).toBeEnabled();
  await panel.getByTestId("vault-send-invite").click();
  await invite.getByTestId("vault-invite-name").fill(`Mindy ${run}`);
  await invite.getByRole("combobox").selectOption({ label: name });
  await invite.getByTestId("vault-invite-make").click();
  await expect(invite.getByTestId("vault-invite-message")).toContainText(`invited you to ${name}`);
  await invite.getByRole("button", { name: "Close" }).click();
  await panel.getByTestId("vault-manage-people").click();
  const person = page.getByTestId("vault-person").filter({ hasText: `Mindy ${run}` });
  await expect(person).toContainText("Invited, not joined yet");
  await shot(page, "shared-vault-people");
  await person.getByTestId("vault-cancel-invite").click();
  await expect(person).toBeHidden();
});

test("Shared Vault: outside access through Cloudflare, and the invite page a person opens", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const run = String(Date.now()).slice(-6);
  const name = `Lake trip ${run}`;
  await addImmich(request, `o${run}`);
  // photos.example.com already reaches a site at home (through a wildcard, as on a real domain).
  await request.post("/api/test/fake-apps", {
    data: { vaultNamesInUse: { "photos.example.com": 'a page called "Immich"' } },
  });
  const panel = await openPanel(page);

  // Outside access is off: the card says what it is, and Cloudflare is added with a pasted token.
  const card = panel.getByTestId("vault-outside-off-card");
  await expect(card).toContainText("never the rest of Hearth");
  await card.getByTestId("vault-outside-setup").click();
  const dialog = page.getByTestId("vault-outside-dialog");
  const token = dialog.getByTestId("vault-cf-token");
  if (await token.isVisible().catch(() => false)) {
    await shot(page, "shared-vault-outside-token");
    await token.fill(`e2e-cf-token-${run}-0123456789`);
    await dialog.getByRole("button", { name: "Add Cloudflare" }).click();
  }
  // Then the domain and two addresses nothing uses yet, suggested from the domain.
  await expect(dialog.getByTestId("vault-outside-zone")).toHaveValue("example.com", {
    timeout: 20_000,
  });
  await expect(dialog.getByTestId("vault-outside-join")).toHaveValue("vault.example.com");
  await expect(dialog.getByTestId("vault-outside-photos")).toHaveValue("vault-photos.example.com");
  await shot(page, "shared-vault-outside-choose");
  // A name that already reaches something: said plainly, and Set it up waits for a choice.
  const go = dialog.getByTestId("vault-outside-go");
  await dialog.getByTestId("vault-outside-photos").fill("photos.example.com");
  const warning = dialog.getByTestId("vault-outside-photos-warning");
  await expect(warning).toContainText(
    'photos.example.com already reaches something (a page called "Immich")',
    { timeout: 15_000 },
  );
  await expect(warning).toContainText("continue only if that is Immich");
  await expect(go).toBeDisabled();
  await shot(page, "shared-vault-outside-in-use");
  await warning.getByLabel("Use photos.example.com anyway").check();
  await expect(go).toBeEnabled();
  // Or back to the free name: no warning.
  await dialog.getByTestId("vault-outside-photos").fill("vault-photos.example.com");
  await expect(warning).toBeHidden({ timeout: 15_000 });
  await expect(go).toBeEnabled({ timeout: 15_000 });
  await go.click();
  // Both steps are planned together. The test machine has Administration switched off (and no
  // Docker), so the tunnel app's install is refused, with where to allow it; the Cloudflare step
  // itself is covered by apps/cloudflare.test.ts against the stand-in Cloudflare.
  await expect(dialog).toContainText("Settings > Ember > Administration", { timeout: 15_000 });
  await shot(page, "shared-vault-outside-plan");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.reload();

  // A folder, and an invite whose link opens the invite page (its own server, what the tunnel
  // reaches). The addresses are set as the tunnel would set them.
  const join = `http://127.0.0.1:${process.env.DC_E2E_JOIN}`;
  await request.post("/api/test/fake-apps", {
    data: { vaultBases: { invite: join, photos: "https://photos.example.com" } },
  });
  await panel.getByTestId("vault-new-folder").click();
  const pop = page.getByTestId("approve-here");
  const make = page.getByTestId("vault-new-folder-dialog");
  await make.getByTestId("vault-folder-name").fill(name);
  await make.getByTestId("vault-folder-make").click();
  await pop.getByTestId("approve-here-approve").click();
  await expect(pop).toContainText(/Immich confirms it/, { timeout: 30_000 });
  await pop.getByTestId("approve-here-close").click();
  await page.reload();
  await panel.getByTestId("vault-send-invite").click();
  const invite = page.getByTestId("vault-invite-dialog");
  await invite.getByTestId("vault-invite-name").fill(`Robin ${run}`);
  await invite.getByRole("combobox").selectOption({ label: name });
  await invite.getByTestId("vault-invite-make").click();
  await expect(invite.getByTestId("vault-invite-message")).toContainText(`invited you to ${name}`);
  const link = (await invite.getByTestId("qr-code").getAttribute("data-text"))!;
  expect(link.startsWith(`${join}/join/`)).toBe(true);

  // The person opens it: the steps for their phone, and the link still works after opening.
  const guest = await page
    .context()
    .browser()!
    .newContext({
      ...(device() === "mobile"
        ? { userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile" }
        : {}),
      viewport: device() === "mobile" ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    });
  const visit = await guest.newPage();
  await visit.goto(link);
  await expect(visit.getByRole("heading", { level: 1 })).toContainText(`invited you to ${name}`);
  if (device() === "mobile") await expect(visit.getByTestId("join-open-app")).toBeVisible();
  else await expect(visit.getByTestId("join-qr")).toContainText("Scan this with your phone");
  await visit.screenshot({
    path: `test-results/screens/${device()}/shared-vault-invite-page.png`,
    fullPage: true,
  });
  // Nothing else of Hearth is on that server.
  expect((await visit.goto(`${join}/api/health`))?.status()).toBe(404);
  expect((await visit.goto(`${join}/`))?.status()).toBe(404);

  // The app accepts it once: Robin joins, and the link stops working.
  const accepted = await request.post(`${link}/accept`);
  expect(accepted.status(), await accepted.text()).toBe(200);
  expect(await accepted.json()).toMatchObject({ server: "https://photos.example.com" });
  expect((await request.post(`${link}/accept`)).status()).toBe(409);
  await visit.goto(link);
  await expect(visit.locator("body")).toContainText("already used");
  await guest.close();
  await invite.getByRole("button", { name: "Close" }).click();

  // An iPhone guest (round two, B): sign in with Copy, open the folder in Immich, and the steps
  // fill a progress bar until "All done".
  await panel.getByTestId("vault-send-invite").click();
  await invite.getByTestId("vault-invite-name").fill(`Kim ${run}`);
  await invite.getByRole("combobox").selectOption({ label: name });
  await invite.getByTestId("vault-invite-make").click();
  const kimLink = (await invite.getByTestId("qr-code").getAttribute("data-text"))!;
  const phone = await page
    .context()
    .browser()!
    .newContext({
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148",
      viewport: { width: 390, height: 844 },
    });
  const kim = await phone.newPage();
  await kim.goto(kimLink);
  await kim.getByTestId("join-iphone-signin").click();
  await expect(kim.getByTestId("iphone-signin")).toContainText("Server address");
  await expect(kim.getByTestId("iphone-open-album")).toHaveAttribute(
    "href",
    /^immich:\/\/album\?id=/,
  );
  for (const n of [1, 2, 3, 4]) await kim.getByTestId(`iphone-done-${n}`).click();
  await expect(kim.locator('[data-testid="iphone-progress"] span.on')).toHaveCount(4);
  await expect(kim.getByTestId("iphone-all-done")).toBeVisible();
  await kim.screenshot({
    path: `test-results/screens/${device()}/shared-vault-iphone-signin.png`,
    fullPage: true,
  });
  await phone.close();
  await invite.getByRole("button", { name: "Close" }).click();
  await page.reload();
  await panel.getByTestId("vault-manage-people").click();
  await expect(
    page.getByTestId("vault-person").filter({ hasText: `Robin ${run}` }),
  ).not.toContainText("Invited, not joined yet");

  await request.post("/api/test/fake-apps", {
    data: { vaultBases: { invite: null, photos: null } },
  });
});

// "Can you set up the shared vault for me?" (round two, part E): Ember walks it with the owner,
// one step at a time, doing all it can. The owner only pastes the Cloudflare token into the secure
// field and approves plans; the token and the invite link never reach the AI.
test("Ember sets up Shared Vault with the owner, one step at a time", async ({ page, request }) => {
  test.skip(device() === "mobile", "one conversation is enough");
  test.setTimeout(240_000);
  const run = String(Date.now()).slice(-6);
  await request.post("/api/test/fake-apps", {
    data: { vaultReset: true, vaultTunnel: null, vaultBases: { invite: null, photos: null } },
  });
  await request.post("/api/agent/providers/claude-code/connect", { data: {} });
  const immichId = await addImmich(request, `e${run}`);
  // Ember's plans for Immich need its area at "ask first" (the test install keeps it at Diagnose,
  // where Hearth refuses them, as it should); put back as it was at the end.
  const ws = (await (await request.get("/api/workspace")).json()) as {
    services: { id: string; autonomyArea: string }[];
    autonomyDefault: string;
    autonomyRules: { id: string; level: string }[];
  };
  const autonomy = {
    default: ws.autonomyDefault,
    rules: ws.autonomyRules.map((r) => ({ id: r.id, level: r.level })),
  };
  const area = ws.services.find((x) => x.id === immichId)!.autonomyArea;
  await request.put("/api/autonomy", {
    data: {
      default: autonomy.default,
      rules: [...autonomy.rules.filter((r) => r.id !== area), { id: area, level: "ask" }],
    },
  });
  // The owner starts from the panel: Set it up with Ember asks in the chat beside it.
  const panel = await openPanel(page);
  // The chat moves beside the panel when Ember opens Shared Vault: answers are found by what
  // they say, wherever the chat is.
  const ask = async (words: string, says: string) => {
    const answer = page.getByTestId("answer").filter({ hasText: says });
    const before = await answer.count();
    await page.locator("textarea").first().fill(words);
    await page.getByRole("button", { name: "Send" }).first().click();
    await expect(answer).toHaveCount(before + 1, { timeout: 40_000 });
  };

  // 1. Outside access needs Cloudflare: Ember opens the secure field; the owner pastes the token.
  const token = `e2e-cf-token-${run}-0123456789`;
  const first = page.getByTestId("answer").filter({ hasText: "Make a token on Cloudflare" });
  const firstBefore = await first.count();
  await panel.getByTestId("vault-setup-ember").first().click();
  await expect(first).toHaveCount(firstBefore + 1, { timeout: 40_000 });
  const setup = page.getByTestId("vault-outside-dialog");
  await expect(setup).toBeVisible({ timeout: 20_000 });
  await setup.getByTestId("vault-cf-token").fill(token);
  await setup.getByRole("button", { name: "Add Cloudflare" }).click();
  await expect(setup.getByTestId("vault-outside-zone")).toHaveValue("example.com", {
    timeout: 20_000,
  });
  await shot(page, "shared-vault-ember-token");
  await setup.getByRole("button", { name: "Cancel" }).click();

  // 2. Ember checks the names and plans outside access for the owner to approve.
  await ask(
    "It's in. Where were we with Shared Vault?",
    "vault.example.com and vault-photos.example.com are free",
  );
  // The plan went to Hearth. The test machine has Administration switched off (and no Docker),
  // so Hearth refuses the tunnel app's install and says where to allow it; on a real Hearth the
  // owner approves it here.
  await expect(
    page.getByTestId("answer").filter({ hasText: "Hearth on the plan" }).last(),
  ).toContainText("Administration");
  // The test machine can't run the tunnel app (no Docker): the tunnel is marked on, as the
  // finished plan leaves it.
  await request.post("/api/test/fake-apps", {
    data: {
      vaultTunnel: {
        zone: "example.com",
        joinHost: "vault.example.com",
        photosHost: "vault-photos.example.com",
      },
    },
  });

  // 3. The first folder, approved in the chat.
  await ask("Where were we with Shared Vault?", "Your first folder, Family");
  const plan = page.getByTestId("cave-job").last();
  await expect(plan).toContainText('Make the Shared Vault folder "Family"');
  await plan.scrollIntoViewIfNeeded();
  await plan
    .getByRole("button", { name: /^Approve/ })
    .first()
    .click();
  await expect(plan.getByTestId("job-approved")).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(
      async () =>
        (
          (await (await request.get("/api/shared-vault")).json()) as { folders: { name: string }[] }
        ).folders.map((f) => f.name),
      { timeout: 30_000 },
    )
    .toContain("Family");

  // 4. The first invite: Ember gets it ready; only the owner makes and sees the link.
  await ask("Where were we with Shared Vault?", "Robin's invite is ready");
  const invite = page.getByTestId("vault-invite-dialog");
  await expect(invite).toBeVisible({ timeout: 20_000 });
  await expect(invite.getByTestId("vault-invite-name")).toHaveValue("Robin");
  await invite.getByTestId("vault-invite-make").click();
  await expect(invite.getByTestId("vault-invite-message")).toContainText("invited you to Family");
  const link = (await invite.getByTestId("qr-code").getAttribute("data-text"))!;
  await invite.getByRole("button", { name: "Close" }).click();

  // 5. Done.
  await ask("Where were we with Shared Vault?", "Shared Vault is set up");
  await shot(page, "shared-vault-ember-done");

  // The token and the invite link never reached the AI: not in what it was told, nor in its
  // tools' answers shown in the conversation.
  const list = (await (await request.get("/api/agent/conversations")).json()) as {
    conversations?: { id: string }[];
  } & { id: string }[];
  const convs = Array.isArray(list) ? list : (list.conversations ?? []);
  expect(convs.length).toBeGreaterThan(0);
  const all = await Promise.all(
    convs
      .slice(0, 3)
      .map(async (c) => (await request.get(`/api/agent/conversations/${c.id}`)).text()),
  );
  // The conversation is really there (Ember's own words), and holds neither.
  expect(all.join("")).toContain("Robin's invite is ready");
  for (const text of all) {
    expect(text).not.toContain(token);
    expect(text).not.toContain(link.split("/join/")[1]!);
  }

  // Put back what the other tests expect: no tunnel, no outside addresses, the same levels.
  await request.put("/api/autonomy", {
    data: { default: autonomy.default, rules: autonomy.rules },
  });
  await request.post("/api/test/fake-apps", {
    data: { vaultTunnel: null, vaultBases: { invite: null, photos: null } },
  });
});

test("Shared Vault: a folder deleted from its card, and from inside it", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const run = String(Date.now()).slice(-6);
  await request.post("/api/test/fake-apps", {
    data: { vaultBases: { invite: null, photos: null } },
  });
  await addImmich(request, run);
  const panel = await openPanel(page);
  const pop = page.getByTestId("approve-here");
  const make = async (name: string) => {
    await panel.getByTestId("vault-new-folder").click();
    const dialog = page.getByTestId("vault-new-folder-dialog");
    await dialog.getByTestId("vault-folder-name").fill(name);
    const everyday = dialog.getByLabel(/The everyday folder/);
    if (await everyday.isChecked()) await everyday.uncheck();
    await dialog.getByTestId("vault-folder-make").click();
    await pop.getByTestId("approve-here-approve").click();
    await expect(pop).toContainText(/Immich confirms it/, { timeout: 30_000 });
    await pop.getByTestId("approve-here-close").click();
    await expect(dialog).toBeHidden();
  };
  const cardOne = `Garden party ${run}`;
  const cardTwo = `School play ${run}`;
  await make(cardOne);
  await make(cardTwo);
  const card = (name: string) => panel.getByTestId("vault-folder").filter({ hasText: name });
  const trash = page.getByRole("button", { name: `Delete ${cardOne}` });

  // The trash sits on the card (shown on hover with a mouse, always on a phone).
  await card(cardOne).hover();
  await expect(trash).toBeVisible();
  await shot(page, "shared-vault-delete-card");

  // Its approval says plainly what happens; cancelling changes nothing and never opens it.
  await trash.click();
  await expect(pop).toContainText(`Delete the folder "${cardOne}"`, { timeout: 15_000 });
  await expect(pop).toContainText("can't see it any more");
  await expect(pop).toContainText("No photo or video is deleted");
  await shot(page, "shared-vault-delete-approve");
  await pop.getByTestId("approve-here-cancel").click();
  await expect(page.getByTestId("vault-folder-view")).toHaveCount(0);
  await expect(card(cardOne)).toBeVisible();

  // Approved: the card leaves the grid.
  await card(cardOne).hover();
  await trash.click();
  await pop.getByTestId("approve-here-approve").click();
  await expect(pop).toContainText(/is deleted\. Immich confirms it/, { timeout: 30_000 });
  await pop.getByTestId("approve-here-close").click();
  await expect(card(cardOne)).toHaveCount(0, { timeout: 10_000 });

  // Inside a folder: a plain Delete beside Send Invite and Members.
  await card(cardTwo).click();
  const view = page.getByTestId("vault-folder-view");
  await expect(view.getByTestId("vault-folder-delete-open")).toBeVisible();
  await shot(page, "shared-vault-delete-open");
  await view.getByTestId("vault-folder-delete-open").click();
  await expect(pop).toContainText(`Delete the folder "${cardTwo}"`, { timeout: 15_000 });
  await pop.getByTestId("approve-here-approve").click();
  // Gone: the panel is back on the grid of folders, without it.
  await expect(view).toBeHidden({ timeout: 30_000 });
  await expect(panel.getByTestId("vault-new-folder")).toBeVisible();
  await expect(card(cardTwo)).toHaveCount(0, { timeout: 10_000 });
});
