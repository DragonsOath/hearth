import { expect, test } from "@playwright/test";
// The owner password the claim step sets (claim.setup.ts).
const OWNER_PASSWORD = "e2e owner password";

// The TV app (docs/design/TV_APP.md): the TV shows a code and a QR, the owner approves it on a
// phone, and the TV signs itself in with nothing typed on it.

test("a TV signs in by approving its code on your phone, and reaches only the TV screens", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  // The TV: a fresh browser at TV size, nobody signed in.
  const tvContext = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1920, height: 1080 },
  });
  const tv = await tvContext.newPage();
  await tv.goto(`${baseURL}/tv`);
  await expect(tv.getByTestId("tv-sign-in")).toBeVisible();
  const code = (await tv.getByTestId("tv-user-code").textContent())!.trim();
  expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const qr = await tv.getByTestId("qr-code").getAttribute("data-text");
  expect(qr).toBe(`${baseURL}/tv/approve?code=${code}`);
  if (testInfo.project.name === "desktop")
    await tv.screenshot({ path: testInfo.outputPath("tv-sign-in.png") });

  // Your phone opens the QR's link and names the device. Approving is a sensitive step: prove
  // it is you first (as the page would ask).
  expect(
    (await page.request.post("/api/auth/login", { data: { password: OWNER_PASSWORD } })).status(),
  ).toBe(204);
  await page.goto(qr!);
  await expect(page.getByTestId("tv-approve")).toContainText(code);
  await page.getByTestId("tv-approve-label").fill("Living room TV");
  await page.getByTestId("tv-approve-yes").click();
  await expect(page.getByTestId("tv-approve-done")).toContainText("Living room TV");

  // The TV notices by itself and opens the TV screens.
  await expect(tv.getByTestId("tv-home")).toBeVisible({ timeout: 15_000 });
  // It stays on the TV screens whatever address it is sent to, and the rest of Hearth refuses it.
  await tv.goto(`${baseURL}/settings`);
  await expect(tv).toHaveURL(new RegExp(`${baseURL}/tv$`));
  expect((await tv.request.get("/api/workspace")).status()).toBe(403);

  // It shows in your devices by the name you gave it.
  await page.goto("/devices");
  await expect(page.getByTestId("devices")).toContainText("Living room TV");
  await tvContext.close();
});

/** A TV at TV size, signed in through the approve page (as the test above walks through). */
async function signedInTv(
  page: import("@playwright/test").Page,
  browser: import("@playwright/test").Browser,
  baseURL: string,
) {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1920, height: 1080 },
  });
  const tv = await context.newPage();
  await tv.goto(`${baseURL}/tv`);
  const qr = await tv.getByTestId("qr-code").getAttribute("data-text");
  await page.request.post("/api/auth/login", { data: { password: OWNER_PASSWORD } });
  await page.goto(qr!);
  await page.getByTestId("tv-approve-yes").click();
  await expect(page.getByTestId("tv-approve-done")).toBeVisible();
  await expect(tv.getByTestId("tv-home")).toBeVisible({ timeout: 15_000 });
  return { tv, context };
}

test("the TV screens: the remote's arrows move between ideas, Ember picks posters, Request asks you", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  // Your Seerr (the sample one) and the scripted stand-in for Ember (no real AI is used).
  await page.request.post("/api/test/fake-apps", { data: { media: { reset: true } } });
  const run = `tv${Date.now() % 100000}`;
  const host = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.9`;
  const seerr = await page.request.post("/api/services", {
    data: { name: `Seerr ${run}`, kind: "web", address: `http://${host}:5055`, category: "Media" },
  });
  expect(seerr.status(), await seerr.text()).toBe(201);
  const id = ((await seerr.json()) as { id: string }).id;
  await page.request.post("/api/vault/secrets", {
    data: {
      name: `Seerr ${run} key`,
      kind: "api-key",
      tier: "automation",
      scope: "approved-changes",
      serviceId: id,
      value: `e2e-recommend-${run}`,
    },
  });
  // Ember needs an AI: the stand-in. Whatever was connected before is put back at the end, so the
  // tests after this one start as they expect.
  const before = (await (await page.request.get("/api/workspace")).json()) as {
    operator: { agentId: string | null };
  };
  await page.request.post("/api/agent/providers/claude-code/connect", { data: {} });

  const { tv, context } = await signedInTv(page, browser, baseURL!);
  try {
    // Focus starts on the first idea; Right moves to the next one. Nothing needs a mouse.
    const ideas = tv.getByTestId("tv-ideas").getByRole("button");
    await expect(ideas.first()).toBeFocused();
    await tv.keyboard.press("ArrowRight");
    await expect(ideas.nth(1)).toBeFocused();
    await tv.keyboard.press("ArrowLeft");
    await tv.keyboard.press("Enter");

    // Ember's picks, as posters in a grid; focus lands on the first.
    const picks = tv.getByTestId("tv-picks").getByRole("button");
    await expect(picks.filter({ hasText: "Harbor Lights" })).toBeVisible({ timeout: 30_000 });
    await expect(picks.first()).toBeFocused();
    if (testInfo.project.name === "desktop")
      await tv.screenshot({ path: testInfo.outputPath("tv-picks.png") });

    // Open one you don't have, and ask for it: a plan waiting on your phone.
    await picks.filter({ hasText: "Harbor Lights" }).click();
    await expect(tv.getByTestId("tv-title")).toContainText("A quiet coastal story");
    if (testInfo.project.name === "desktop")
      await tv.screenshot({ path: testInfo.outputPath("tv-title.png") });
    await tv.getByTestId("tv-request").click();
    await expect(tv.getByTestId("tv-requested")).toBeVisible();

    // Back goes back; My requests shows it waiting for you.
    await tv.keyboard.press("Escape");
    await expect(tv.getByTestId("tv-ideas")).toBeVisible();
    await tv.getByRole("button", { name: "My requests" }).click();
    await expect(tv.getByTestId("tv-requests")).toContainText("Harbor Lights");
    await expect(tv.getByTestId("tv-requests")).toContainText("Waiting for your OK");
    // The page's Back (what the remote's Back key does in the Android app) returns to Ask Ember,
    // and stays inside Hearth's TV screens.
    await tv.goBack();
    await expect(tv.getByTestId("tv-ideas")).toBeVisible();
    await expect(tv).toHaveURL(/\/tv$/);

    // On your side it is an ordinary plan to approve.
    const jobs = (await (await page.request.get("/api/jobs")).json()) as {
      title: string;
      status: string;
    }[];
    expect(jobs.find((j) => j.title.startsWith("Request Harbor Lights"))?.status).toBe(
      "awaiting-approval",
    );
  } finally {
    await context.close();
    if (before.operator.agentId)
      await page.request.post(`/api/agent/providers/${before.operator.agentId}/connect`, {
        data: {},
      });
    else await page.request.post("/api/agent/disconnect", { data: {} });
  }
});
