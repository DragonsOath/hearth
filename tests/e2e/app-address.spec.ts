import { expect, test, type Page } from "@playwright/test";

// The Hearth app on the wrong address is never a dead end (the owner's live test, 12-25: the app
// had been pointed at the internet address, where a device cannot be signed in with a code and
// the Request line cannot run; the only way out was clearing the app's data). Here the page is
// opened as the app would open it: with the app's own bridge (window.HearthApp), which records
// what the page asks of it.

const HOME = "http://192.168.1.77:7600";
const TAILSCALE = "http://100.101.5.9:7600";
const INTERNET = "https://hearth-home.example.com";

/** The app's bridge, as the page sees it. What the page asks is kept in window.__asked. */
async function insideTheApp(page: Page, homes: string[]) {
  await page.addInitScript(
    ({ homes, internet }) => {
      const asked: unknown[][] = [];
      let known = homes;
      (window as unknown as { __asked: unknown[][] }).__asked = asked;
      (window as unknown as { HearthApp: object }).HearthApp = {
        version: () => "0.126.0",
        address: () => internet,
        addressKind: () => "internet",
        homeAddresses: () => JSON.stringify(known),
        rememberHomes: (json: string) => {
          known = JSON.parse(json) as string[];
          asked.push(["rememberHomes", known]);
        },
        useHome: (code: string) => asked.push(["useHome", code]),
        changeAddress: () => asked.push(["changeAddress"]),
        disconnect: () => asked.push(["disconnect"]),
        requestLineStatus: () =>
          JSON.stringify({ supported: true, on: false, permission: false, phone: "Pixel 7" }),
        requestLineStart: (key: string) => asked.push(["requestLineStart", key.slice(0, 4)]),
        requestLineStop: () => asked.push(["requestLineStop"]),
      };
    },
    { homes, internet: INTERNET },
  );
}
const asked = (page: Page) =>
  page.evaluate(() => (window as unknown as { __asked: unknown[][] }).__asked);

test("signing in with a code at the internet address offers the home address, not a dead end", async ({
  page,
}, testInfo) => {
  await insideTheApp(page, [HOME, TAILSCALE]);
  // What Hearth answers when a device tries to sign in with a code from the internet.
  await page.route("**/api/auth/pair", (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({
        error: "forbidden",
        message: "That only works on your home network or Tailscale.",
      }),
    }),
  );
  await page.goto("/pair?code=ABCD-EFGH");
  const help = page.getByTestId("pair-home-only");
  await expect(help).toBeVisible({ timeout: 20_000 });
  await expect(help).toContainText("This is your Hearth's internet address");
  // The app says where it is, with a way to change it that keeps its data.
  await expect(page.getByTestId("app-address")).toContainText(
    `This app opens Hearth at ${INTERNET}`,
  );
  await page.screenshot({
    path: `test-results/screens/${testInfo.project.name}/app-address-pair.png`,
  });
  // One tap: the app moves to the home address and signs in there with the same code.
  await help.getByRole("button", { name: "Use the home address instead" }).click();
  expect(await asked(page)).toEqual([["useHome", "ABCD-EFGH"]]);
  await page.getByTestId("app-address").getByRole("button", { name: "Change address" }).click();
  expect((await asked(page)).at(-1)).toEqual(["changeAddress"]);
});

test("an app that knows no home address is told how, and can change its address", async ({
  page,
}) => {
  await insideTheApp(page, []);
  await page.route("**/api/auth/pair", (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({
        error: "forbidden",
        message: "That only works on your home network or Tailscale.",
      }),
    }),
  );
  await page.goto("/pair?code=ABCD-EFGH");
  const help = page.getByTestId("pair-home-only");
  await expect(help).toContainText("change this app's address to your Hearth's home address", {
    timeout: 20_000,
  });
  await expect(help.getByRole("button", { name: "Use the home address instead" })).toHaveCount(0);
  await help.getByRole("button", { name: "Change address" }).click();
  expect(await asked(page)).toEqual([["changeAddress"]]);
});

test("the Request line on the internet address: Use the home address instead, then the phone", async ({
  page,
}, testInfo) => {
  await insideTheApp(page, []);
  await page.goto("/settings#request-line");
  const line = page.getByTestId("request-line");
  await expect(line).toBeVisible({ timeout: 20_000 });
  const stuck = line.getByTestId("request-line-internet");
  await expect(stuck).toBeVisible();
  await expect(stuck).toContainText("This app is on your Hearth's internet address");
  await expect(stuck).toContainText(`it is using ${INTERNET} now`);
  // No key is ever asked for there: the button that would is not offered.
  await expect(line.getByTestId("request-line-use-this-phone")).toHaveCount(0);
  await stuck.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({
    path: `test-results/screens/${testInfo.project.name}/app-address-request-line.png`,
  });
  // The addresses Hearth knows for itself, as this test's Hearth answers them.
  await page.route("**/api/devices/codes", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        code: "WXYZ-1234",
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        localOnly: false,
        addresses: [
          { url: HOME, kind: "home", label: "Home network", signIn: true },
          { url: TAILSCALE, kind: "tailscale", label: "Tailscale", signIn: true },
          { url: INTERNET, kind: "internet", label: "The internet address", signIn: false },
        ],
      }),
    }),
  );
  await stuck.getByRole("button", { name: "Use the home address instead" }).click();
  // The app is told the home addresses (never the internet one) and moves, signed in by a code.
  await expect
    .poll(() => asked(page))
    .toEqual([
      ["rememberHomes", [HOME, TAILSCALE]],
      ["useHome", "WXYZ-1234"],
    ]);
});
