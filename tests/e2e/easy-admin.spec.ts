import { mkdirSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

// Admin rights for Ember (the owner, 12-25): "It should just be a toggle in settings." Ember asks
// with Yes and No, Yes opens the switch, the owner turns it on with a passkey tap and the
// computer's password, and the work carries on. The computer here is simulated
// (DC_FAKE_ADMIN_RIGHTS: a stand-in sudo that knows one password, and a stand-in admin helper);
// the switch, the passkey check, the routes and Ember's own tool are the real ones.
//
// Passkeys need a name, not a number address, so this journey opens Hearth at localhost and
// signs in there. A virtual authenticator stands in for a fingerprint.
test.describe.configure({ mode: "serial" });

/** The main test Hearth's owner (claim.setup.ts). */
const OWNER_PASSWORD = "e2e owner password";

/** The only password the simulated computer accepts (admin/admin-rights-sample.ts). */
const COMPUTER_PASSWORD = "the computer's password";
const QUESTION =
  "I need admin rights for this: updating Sonarr's Compose file, which belongs to root. Give me admin rights? You'll be asked for your computer's password once.";

/** Where the owner asked for the screenshots (a folder of this run's own when not set). */
const SHOTS = process.env.HEARTH_SHOTS_DIR ?? "test-results/screens/easy-admin";

let context: BrowserContext;
let page: Page;
let device: "desktop" | "mobile";
let aiWasConnected = false;

const shot = async (name: string, of: Page = page) => {
  mkdirSync(SHOTS, { recursive: true });
  await of.screenshot({ path: path.join(SHOTS, `easy-admin-${name}-${device}.png`) });
};

async function serious(of: Page = page) {
  await of.waitForTimeout(400); // let the short entrances finish before measuring contrast
  const axe = await new AxeBuilder({ page: of }).withTags(["wcag2a", "wcag2aa"]).analyze();
  return axe.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

const rights = () => page.getByTestId("admin-rights");
/** How much wider than the window the page is: it should never scroll sideways. */
const sideways = (of: Page = page) =>
  of.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
/** How far the app's own frame was moved sideways (a link to a section must leave it at 0). */
const frameShift = (of: Page = page) =>
  of.evaluate(() => document.querySelector<HTMLElement>(".cc-backdrop")?.scrollLeft ?? 0);

test.beforeAll(async ({ browser }, info) => {
  device = info.project.name === "mobile" ? "mobile" : "desktop";
  const use = info.project.use;
  const port = new URL(use.baseURL!).port;
  context = await browser.newContext({
    baseURL: `http://localhost:${port}`,
    viewport: use.viewport ?? { width: 1440, height: 900 },
    ...(use.userAgent ? { userAgent: use.userAgent } : {}),
    ...(use.deviceScaleFactor ? { deviceScaleFactor: use.deviceScaleFactor } : {}),
    ...(use.isMobile ? { isMobile: true } : {}),
    ...(use.hasTouch ? { hasTouch: true } : {}),
    serviceWorkers: "block",
  });
  await context.addInitScript(() => {
    try {
      localStorage.setItem("settings-fold-default", "open");
      localStorage.setItem("dc-ember-mark-seen", "1");
    } catch {
      /* a page without storage */
    }
  });
  const signIn = await context.request.post("/api/auth/login", {
    data: { password: OWNER_PASSWORD },
  });
  expect(signIn.status(), await signIn.text()).toBeLessThan(300);
  // The test AI answers (connected for this journey, put back as it was after).
  const ws = (await (await context.request.get("/api/workspace")).json()) as {
    operator: { agentId?: string | null };
  };
  aiWasConnected = Boolean(ws.operator.agentId);
  await context.request.post("/api/agent/providers/claude-code/connect", { data: {} });
  // A Hearth where nothing was ever turned on or asked, whatever ran before.
  expect((await context.request.post("/api/test/admin-rights-reset")).status()).toBe(204);
  page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: true,
    },
  });
});

test.afterAll(async () => {
  // Leave the shared test Hearth as it was: no passkey of ours, the switch never turned on.
  await context.request.post("/api/auth/login", { data: { password: OWNER_PASSWORD } });
  const status = (await (await context.request.get("/api/auth/status")).json()) as {
    passkeys?: { id: string }[];
  };
  for (const p of status.passkeys ?? [])
    await context.request.delete(`/api/auth/passkeys/${encodeURIComponent(p.id)}`);
  await context.request.post("/api/test/admin-rights-reset");
  // ...and none of this journey's conversations in the list the other tests read.
  const chats = (await (await context.request.get("/api/agent/conversations")).json()) as {
    id: string;
    title?: string;
  }[];
  for (const c of chats)
    if (/root-owned compose file/i.test(c.title ?? ""))
      await context.request.delete(`/api/agent/conversations/${encodeURIComponent(c.id)}`);
  if (!aiWasConnected) await context.request.post("/api/agent/disconnect", { data: {} });
  await context.close();
});

test("the switch is off, says what it allows, and can't be turned on without a passkey", async () => {
  await page.goto("/settings#admin-rights");
  await expect(rights()).toBeVisible();
  // The link lands on the switch itself, not somewhere above it.
  await expect(rights()).toBeInViewport();
  await expect(rights()).toHaveAttribute("data-state", "off");
  const sw = rights().getByRole("switch", { name: "Admin rights for Ember" });
  await expect(sw).toHaveAttribute("aria-checked", "false");
  await expect(rights()).toContainText("Every change still needs your approval and your passkey.");
  // Said up front (the owner, 12-25): the computer's password will be asked for.
  await expect(rights().getByTestId("admin-rights-password-note")).toHaveText(
    "You'll be asked for your computer's password once.",
  );
  await expect(rights().getByTestId("admin-rights-state")).toContainText("Off.");
  expect(await serious()).toEqual([]);
  expect(await sideways()).toBeLessThanOrEqual(1);
  await shot("off");

  // No passkey in Hearth yet: the switch says to add one, and nothing can start.
  await sw.click();
  await expect(rights().getByTestId("admin-rights-no-passkey")).toContainText(
    "Add a passkey first",
  );
  await expect(rights().getByTestId("admin-rights-tap")).toHaveCount(0);
  await rights().getByRole("button", { name: "Cancel" }).click();

  // The owner adds one (a fingerprint on this device), further down the same page.
  await page.getByRole("button", { name: "Add a passkey on this device" }).click();
  await expect(page.getByText("Passkey added.")).toBeVisible({ timeout: 15_000 });
});

test("Ember asks with Yes and No; Yes opens the switch; turning it on carries the conversation on", async () => {
  await page.goto("/ask");
  await page.locator("textarea").first().fill("Please fix the root-owned compose file for Sonarr.");
  await page.getByRole("button", { name: "Send" }).first().click();
  // Ember's own words, with the password said up front.
  await expect(page.getByTestId("answer").last()).toContainText(QUESTION, { timeout: 30_000 });
  const ask = page.getByTestId("admin-rights-ask");
  await expect(ask).toHaveAttribute("data-status", "waiting");
  // Under her message the card only asks for the answer, with the password said again.
  await expect(ask).toContainText(
    "Give Ember admin rights? You'll be asked for your computer's password once.",
  );
  await expect(ask.getByTestId("admin-rights-yes")).toHaveText("Yes");
  await expect(ask.getByTestId("admin-rights-no")).toHaveText("No");
  // Asking is all Ember did: the switch is still off.
  const view = (await (await context.request.get("/api/admin/rights")).json()) as {
    state: string;
    requests: { status: string; surface: string }[];
  };
  expect(view.state).toBe("off");
  expect(view.requests).toMatchObject([{ status: "waiting", surface: "lair" }]);
  expect(await serious()).toEqual([]);
  expect(await sideways()).toBeLessThanOrEqual(1);
  await ask.scrollIntoViewIfNeeded();
  await shot("ask-lair");
  const conversation = page.url();

  // The same question waits in Home's "needs you" list, and counts there.
  await page.goto("/#needs-you");
  const waiting = page.locator("#needs-you").getByTestId("admin-rights-ask");
  await expect(waiting).toContainText(QUESTION);
  await expect(waiting.getByTestId("admin-rights-yes")).toBeVisible();
  await shot("needs-you");

  // Yes, from the conversation: straight to the switch, which glows once and says who asked.
  await page.goto(conversation);
  await page.getByTestId("admin-rights-yes").click();
  await expect(page).toHaveURL(/\/settings\?ask=.+&from=.+#admin-rights$/);
  await expect(rights()).toBeVisible();
  await expect(rights()).toHaveClass(/ar-flash/);
  await expect(rights().getByTestId("admin-rights-asked")).toContainText(
    "Ember asked for this: updating Sonarr's Compose file, which belongs to root",
  );
  await expect(rights()).toBeInViewport();
  await shot("deep-link");

  // The switch: what it will include, in plain words, before anything is asked.
  await rights().getByRole("switch", { name: "Admin rights for Ember" }).click();
  const includes = rights().getByTestId("admin-rights-includes");
  await expect(includes).toContainText(
    "Change files and Compose projects in your folders: /srv/docker/compose, /srv/docker/config",
  );
  await expect(includes).toContainText("Read drive health");
  expect(await serious()).toEqual([]);
  await shot("review");

  // A tap of the passkey, then the computer's password.
  await rights().getByTestId("admin-rights-tap").click();
  const password = rights().getByTestId("admin-rights-password");
  await expect(password).toBeVisible({ timeout: 15_000 });
  await expect(rights()).toContainText("on homeserver");
  await expect(rights()).toContainText("It is never saved, and Ember never sees it.");
  await expect(password).toHaveAttribute("type", "password");
  await expect(password).toHaveAttribute("autocomplete", "off");
  expect(await serious()).toEqual([]);
  await shot("password");

  // A wrong one: said plainly beside the field, which shakes; nothing was turned on.
  await password.fill("not the password");
  await rights().getByRole("button", { name: "Turn on" }).click();
  const problem = rights().getByTestId("admin-rights-problem");
  await expect(problem).toContainText("That isn't the password for sam on this computer", {
    timeout: 15_000,
  });
  await expect(password).toHaveClass(/tr-shake/);
  await expect(password).toHaveValue("");
  await expect(password).toBeFocused();
  await expect(rights()).toHaveAttribute("data-state", "off");
  await shot("wrong-password");

  // The right one (a second try starts with a fresh tap, asked for by the same button).
  await password.fill(COMPUTER_PASSWORD);
  await rights().getByRole("button", { name: "Turn on" }).click();
  const done = rights().getByTestId("admin-rights-done");
  await expect(done).toContainText("Admin rights are on.", { timeout: 20_000 });
  await expect(done).toContainText("Ember is carrying on.");
  await expect(rights()).toHaveAttribute("data-state", "on");
  await expect(rights().getByRole("switch", { name: "Admin rights for Ember" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(rights().getByTestId("admin-rights-scope")).toContainText("/srv/docker/compose");
  await expect(rights().getByTestId("admin-rights-scope")).toContainText(
    "Its changes are approved with:",
  );
  expect(await serious()).toEqual([]);
  expect(await sideways()).toBeLessThanOrEqual(1);
  await shot("on");
  // The password is nowhere on the page or in what Hearth recorded.
  expect(await page.content()).not.toContain(COMPUTER_PASSWORD);
  const audit = await (await context.request.get("/api/audit")).text();
  expect(audit).toContain("Turned on admin rights for Ember");
  expect(audit).not.toContain(COMPUTER_PASSWORD);
  expect(audit).not.toContain("not the password");

  // Back in the conversation: Ember was told to carry on, once, and did.
  await done.getByTestId("admin-rights-back").click();
  await expect(page).toHaveURL(conversation);
  await expect(page.getByTestId("your-message").last()).toContainText(
    "Admin rights are on now. Carry on with what you were doing.",
    { timeout: 20_000 },
  );
  await expect(page.getByTestId("answer").last()).toContainText(
    "Admin rights are on, so I carried on",
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("admin-rights-granted")).toContainText("Ember is carrying on.");
  await expect(page.getByTestId("your-message").filter({ hasText: "Carry on" })).toHaveCount(1);
  // A reload does not send it again.
  await page.reload();
  await expect(page.getByTestId("answer").last()).toContainText("so I carried on");
  await expect(page.getByTestId("your-message").filter({ hasText: "Carry on" })).toHaveCount(1);
  await page.getByTestId("admin-rights-granted").scrollIntoViewIfNeeded();
  await shot("resumed");
});

test("off is instant; No leaves the work stopped with a plain note; on again needs only the passkey", async () => {
  await page.goto("/settings#admin-rights");
  const sw = rights().getByRole("switch", { name: "Admin rights for Ember" });
  await expect(sw).toHaveAttribute("aria-checked", "true");
  await sw.click();
  // No passkey, no password: off at once, and it says the helper is still there.
  await expect(rights()).toHaveAttribute("data-state", "paused");
  await expect(rights().getByTestId("admin-rights-state")).toContainText(
    "The admin helper is still on this computer, but Hearth asks nothing of it.",
  );
  await expect(rights().getByTestId("admin-rights-remove")).toHaveText(
    "Remove the helper from this computer",
  );
  await shot("paused");

  await page.goto("/ask");
  await page.locator("textarea").first().fill("Try the root-owned compose file again.");
  await page.getByRole("button", { name: "Send" }).first().click();
  const ask = page.getByTestId("admin-rights-ask").last();
  await expect(ask).toHaveAttribute("data-status", "waiting", { timeout: 30_000 });
  await ask.getByTestId("admin-rights-no").click();
  await expect(page.getByTestId("admin-rights-declined")).toContainText(
    "No admin rights, so this stopped here: updating Sonarr's Compose file, which belongs to root. Nothing was changed.",
  );
  await page.getByTestId("admin-rights-declined").scrollIntoViewIfNeeded();
  await shot("no");
  // Nothing carries on, and nothing was switched.
  await expect(page.getByTestId("your-message").filter({ hasText: "Carry on" })).toHaveCount(0);

  await page.goto("/settings#admin-rights");
  await expect(rights()).toHaveAttribute("data-state", "paused");
  await rights().getByRole("switch", { name: "Admin rights for Ember" }).click();
  await expect(rights()).toContainText("this only needs your passkey");
  await rights().getByTestId("admin-rights-tap").click();
  await expect(rights().getByTestId("admin-rights-done")).toContainText("Admin rights are on.", {
    timeout: 20_000,
  });
  await expect(rights().getByTestId("admin-rights-password")).toHaveCount(0);
  await expect(rights()).toHaveAttribute("data-state", "on");
});

test("what it includes can be changed, and the helper removed, with the same tap and password", async () => {
  await page.goto("/settings#admin-rights");
  await expect(rights()).toHaveAttribute("data-state", "on");
  // The link's own scrolling has settled: on the switch, and the frame was not moved sideways.
  await page.waitForTimeout(1200);
  await expect(rights()).toBeInViewport();
  expect(await frameShift()).toBe(0);
  await rights().getByTestId("admin-rights-change").click();
  const editor = rights().getByTestId("admin-rights-editor");
  await editor.getByTestId("admin-rights-group-software").check();
  await editor.getByLabel("Add a folder (its full path)").fill("/etc/caddy");
  await editor.getByRole("button", { name: "Add", exact: true }).first().click();
  await expect(editor).toContainText("/etc/caddy");
  expect(await serious()).toEqual([]);
  expect(await sideways()).toBeLessThanOrEqual(1);
  await shot("change");
  // A whole system folder is refused in plain words before any password is asked.
  await editor.getByLabel("Add a folder (its full path)").fill("/etc");
  await editor.getByRole("button", { name: "Add", exact: true }).first().click();
  await rights().getByTestId("admin-rights-tap").click();
  await expect(rights().getByTestId("admin-rights-problem")).toContainText(
    "/etc is a whole system folder",
    { timeout: 15_000 },
  );
  await editor.getByRole("button", { name: "Remove /etc", exact: true }).click();

  await rights().getByTestId("admin-rights-tap").click();
  await rights().getByTestId("admin-rights-password").fill(COMPUTER_PASSWORD);
  expect(await sideways()).toBeLessThanOrEqual(1);
  await rights().getByRole("button", { name: "Save", exact: true }).click();
  await expect(rights().getByTestId("admin-rights-done")).toContainText(
    "Saved. That is what admin rights include now.",
    { timeout: 20_000 },
  );
  const scope = rights().getByTestId("admin-rights-scope");
  await expect(scope).toContainText("/etc/caddy");
  await expect(scope).toContainText("Install Docker and Tailscale");

  await rights().getByTestId("admin-rights-remove").click();
  await expect(rights()).toContainText("Its own log and the backups it made are kept.");
  await rights().getByTestId("admin-rights-tap").click();
  await rights().getByTestId("admin-rights-password").fill(COMPUTER_PASSWORD);
  await rights().getByRole("button", { name: "Remove it", exact: true }).click();
  await expect(rights().getByTestId("admin-rights-done")).toContainText(
    "the admin helper is gone from this computer",
    { timeout: 20_000 },
  );
  await expect(rights()).toHaveAttribute("data-state", "off");
  await expect(rights().getByRole("switch", { name: "Admin rights for Ember" })).toHaveAttribute(
    "aria-checked",
    "false",
  );
});

// Where the card shows besides the Lair, and what the switch says where it can't work. The
// questions here are stand-in answers from the server; the cards and pages are the real ones.
const asked = (over: Record<string, unknown>) => ({
  state: "off",
  summary: "Off. Ember can't make changes that need administrator rights.",
  account: "sam",
  computer: "homeserver",
  needsPassword: true,
  passkeys: [],
  suggested: { roots: [], units: [], groups: ["drive-read"] },
  requests: [
    {
      id: "req-1",
      reason: "moving a root-owned folder",
      createdAt: new Date().toISOString(),
      status: "waiting",
      ...over,
    },
  ],
});

test("the War Room shows the question where Ember asked it", async ({ page: fresh }, info) => {
  test.skip(info.project.name === "mobile", "The War Room is a desktop room.");
  await fresh.route("**/api/admin/rights", (r) =>
    r.fulfill({ json: asked({ surface: "war-room" }) }),
  );
  await fresh.goto("/war-room");
  const ask = fresh.getByTestId("ember-convo").getByTestId("admin-rights-ask");
  await expect(ask).toContainText(
    "Give Ember admin rights? You'll be asked for your computer's password once.",
    { timeout: 20_000 },
  );
  await expect(ask.getByTestId("admin-rights-yes")).toHaveAttribute(
    "href",
    /\/settings\?ask=req-1&from=%2Fwar-room#admin-rights/,
  );
  await expect(ask.getByTestId("admin-rights-no")).toBeVisible();
  await ask.scrollIntoViewIfNeeded();
  await shot("ask-war-room", fresh);
});

test("a plan step that needs admin rights waits on every page, with how long it waits", async ({
  page: fresh,
}) => {
  const until = new Date(Date.now() + 15 * 60_000).toISOString();
  let declined = false;
  await fresh.route("**/api/admin/rights", (r) =>
    r.fulfill({
      json: asked({
        surface: "plan",
        jobId: "job-1",
        step: 2,
        reason: "Write a file: /srv/compose/sonarr/compose.yml",
        until,
        ...(declined ? { status: "declined", decidedAt: new Date().toISOString() } : {}),
      }),
    }),
  );
  await fresh.route("**/api/admin/rights/requests/req-1/decline", (r) => {
    declined = true;
    return r.fulfill({ json: {} });
  });
  await fresh.goto("/");
  const prompt = fresh.getByTestId("admin-rights-step");
  await expect(prompt).toBeVisible({ timeout: 15_000 });
  await expect(prompt).toContainText(
    "I need admin rights for this: Write a file: /srv/compose/sonarr/compose.yml.",
  );
  await expect(prompt).toContainText("then stops without changing anything");
  // Checked once it has arrived (while it fades in, its words are fainter than they stay).
  await prompt.evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined))),
  );
  expect(await serious(fresh)).toEqual([]);
  await shot("plan-step", fresh);
  await prompt.getByTestId("admin-rights-no").click();
  await expect(prompt).toBeHidden();
  expect(declined).toBe(true);
});

test("a folder Ember asked for is offered, named as hers, and added only when you say so", async ({
  page: fresh,
}) => {
  await fresh.route("**/api/admin/rights", (r) =>
    r.fulfill({
      json: {
        ...asked({ surface: "lair", want: { root: "/etc/caddy" } }),
        passkeys: [{ name: "Phone", idEnd: "abcd1234", addedAt: "2026-12-20", here: true }],
        suggested: { roots: ["/srv/docker/compose"], units: [], groups: ["files", "drive-read"] },
      },
    }),
  );
  await fresh.goto("/settings?ask=req-1#admin-rights");
  const section = fresh.getByTestId("admin-rights");
  await section.getByRole("switch", { name: "Admin rights for Ember" }).click();
  const includes = section.getByTestId("admin-rights-includes");
  // What Hearth suggests, without her folder...
  await expect(includes).toContainText("/srv/docker/compose");
  await expect(includes).not.toContainText("/etc/caddy");
  // ...which is offered beside it, marked as Ember's, for the owner to add.
  const offer = section.getByTestId("admin-rights-offer");
  await expect(offer).toContainText("Ember asked");
  await expect(offer).toContainText("Also include the folder /etc/caddy?");
  expect(await serious(fresh)).toEqual([]);
  await shot("ember-asked", fresh);
  await offer.getByTestId("admin-rights-offer-add").click();
  await expect(includes).toContainText("/etc/caddy");
  await expect(offer).toHaveCount(0);
});

test("on Windows the switch says Linux only for now, instead of a toggle that can't work", async ({
  page: fresh,
}) => {
  await fresh.route("**/api/admin/rights", (r) =>
    r.fulfill({
      json: {
        ...asked({}),
        requests: [],
        blocked: {
          kind: "not-linux",
          title: "Linux only for now",
          detail:
            "On Windows, Hearth's admin helper does one job (Storage Spaces) and is set up once in PowerShell as administrator. This switch will come to Windows later.",
          command:
            "powershell -ExecutionPolicy Bypass -File deploy\\windows\\install-elevation.ps1 -Operations storage",
        },
      },
    }),
  );
  await fresh.goto("/settings#admin-rights");
  const section = fresh.getByTestId("admin-rights");
  await expect(section).toContainText("Linux only for now");
  await expect(section.getByRole("switch")).toHaveCount(0);
  await expect(section.getByTestId("admin-rights-blocked")).toContainText(
    "This switch will come to Windows later.",
  );
  await expect(section.getByTestId("admin-rights-command")).toContainText("install-elevation.ps1");
  expect(await serious(fresh)).toEqual([]);
  expect(await sideways(fresh)).toBeLessThanOrEqual(1);
  await shot("linux-only", fresh);
});
