import { expect, test, type Page } from "@playwright/test";
import { freshHearth, OWNER_PASSWORD, type FreshHearth } from "./fixtures/fresh-hearth";

// The chaotic new owner on the very first screen (12-13): double clicks, refreshes, the Back
// button and two tabs. Each test claims its own brand new Hearth.

let h: FreshHearth;
test.beforeEach(async () => {
  h = await freshHearth();
});
test.afterEach(async () => h.stop());

async function toPasswordForm(page: Page) {
  await page.goto(`${h.url}/setup?code=${h.setupCode()}`);
  await page.getByTestId("setup-new").click();
  await page.getByLabel("Password", { exact: true }).fill(OWNER_PASSWORD);
  await page.getByLabel("Password again").fill(OWNER_PASSWORD);
}

test("a double click on Secure Hearth makes one account and shows the recovery key", async ({
  page,
}) => {
  await toPasswordForm(page);
  await page.getByRole("button", { name: "Secure Hearth" }).dblclick();
  await expect(page.getByRole("heading", { name: "Save your recovery key" })).toBeVisible();
  await expect(page.getByTestId("recovery-key")).not.toBeEmpty();
  // Nothing went wrong on screen: no second attempt's error.
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a refresh on the recovery key keeps it; closing the tab leaves a reminder until it is saved", async ({
  page,
  browser,
}) => {
  await toPasswordForm(page);
  await page.getByRole("button", { name: "Secure Hearth" }).click();
  const key = page.getByTestId("recovery-key");
  await expect(key).not.toBeEmpty();
  const shown = await key.textContent();
  await page.reload();
  // The same key, still on screen to save.
  await expect(page.getByRole("heading", { name: "Save your recovery key" })).toBeVisible();
  await expect(key).toHaveText(shown!);

  // Another device (nothing kept in its tab): Hearth says the key was never saved.
  const other = await (await browser.newContext()).newPage();
  await other.request.post(`${h.url}/api/auth/login`, { data: { password: OWNER_PASSWORD } });
  await other.goto(`${h.url}/welcome`);
  const reminder = other.getByTestId("recovery-reminder");
  await expect(reminder).toContainText("Your recovery key was never saved");
  await expect(reminder.getByRole("link", { name: "Make a new one now" })).toHaveAttribute(
    "href",
    "/settings#security",
  );

  // Saving it here ends the reminder everywhere.
  await page.getByLabel("I have saved my recovery key somewhere safe.").check();
  await page.getByRole("button", { name: /^(Continue|Next: Your homelab)$/ }).click();
  await other.reload();
  await expect(other.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(other.getByTestId("recovery-reminder")).toHaveCount(0);
});

test("Back on the password form returns to the first choice, not out of Hearth", async ({
  page,
}) => {
  await page.goto(`${h.url}/setup?code=${h.setupCode()}`);
  await page.getByTestId("setup-new").click();
  await expect(page.getByRole("heading", { name: "Secure Hearth" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Welcome to Hearth" })).toBeVisible();
  await expect(page.getByTestId("setup-nas")).toBeVisible();
  // And forward again lands on the same form, with the code still filled in.
  await page.goForward();
  await expect(page.getByLabel("Setup code")).toHaveValue(h.setupCode());
});

test("claiming in two tabs: the second is told to sign in, and there is one owner", async ({
  browser,
}) => {
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  const code = h.setupCode();
  for (const p of [a, b]) {
    await p.goto(`${h.url}/setup?code=${code}`);
    await p.getByTestId("setup-new").click();
    await p.getByLabel("Password", { exact: true }).fill(OWNER_PASSWORD);
    await p.getByLabel("Password again").fill(OWNER_PASSWORD);
  }
  await a.getByRole("button", { name: "Secure Hearth" }).click();
  await expect(a.getByRole("heading", { name: "Save your recovery key" })).toBeVisible();
  await b.getByRole("button", { name: "Secure Hearth" }).click();
  // Plain words and a way on, never a dead end.
  await expect(
    b.getByText("Hearth is already set up. Sign in instead.").or(b.getByText("Welcome back")),
  ).toBeVisible();
  const status = await (await b.request.get(`${h.url}/api/auth/status`)).json();
  expect(status.claimed).toBe(true);
});
