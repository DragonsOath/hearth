import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// Security checklist F31: a step that needs administrator rights waits for the owner's passkey,
// showing exactly what it will do. The root helper isn't running in these tests, so the waiting
// request is a stand-in answer; the prompt, the passkey request and Decline are the real ones.

async function seriousViolations(page: Page) {
  await page.waitForTimeout(300);
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  return axe.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

const WAITING = {
  id: "a1b2c3",
  jobId: "job-1",
  step: 2,
  what: ["Write a file: /srv/compose/sonarr/compose.yml"],
  until: new Date(Date.now() + 15 * 60_000).toISOString(),
};

test("a root step waits for the passkey, says what it will do, and Decline changes nothing", async ({
  page,
}, testInfo) => {
  let pending = [WAITING];
  const declined: string[] = [];
  await page.route("**/api/admin/root-approvals", (r) => r.fulfill({ json: { pending } }));
  await page.route("**/api/admin/root-approvals/a1b2c3/options", (r) =>
    r.fulfill({
      json: {
        challenge: "q2sjYHmq8vV2yQh0jJ3kVfE8sG1ZpVY3l5ZtHqk1Xw4",
        rpId: new URL(page.url() || testInfo.project.use.baseURL!).hostname,
        allowCredentials: [{ id: "AAAAAAAAAAAAAAAAAAAAAA", type: "public-key" }],
        userVerification: "required",
        timeout: 5_000,
      },
    }),
  );
  await page.route("**/api/admin/root-approvals/a1b2c3", (r) => {
    if (r.request().method() === "DELETE") {
      declined.push("a1b2c3");
      pending = [];
      return r.fulfill({ status: 204, body: "" });
    }
    return r.fulfill({ status: 500, body: "" });
  });
  // A passkey device that has no passkey for this request: the browser says no.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  await page.goto("/");
  const prompt = page.getByTestId("root-approval");
  await expect(prompt).toBeVisible({ timeout: 15_000 });
  await expect(prompt.getByRole("heading")).toHaveText("A step of your plan needs your passkey");
  await expect(prompt).toContainText("Write a file: /srv/compose/sonarr/compose.yml");
  await expect(prompt).toContainText("then stops without changing anything");
  expect(await seriousViolations(page)).toEqual([]);
  await prompt.screenshot({
    path: `test-results/screens/${testInfo.project.name}/root-approval.png`,
  });

  // The passkey can't be used here (these tests open Hearth at a number address): said plainly,
  // with what to do, and nothing is approved.
  await prompt.getByTestId("root-approval-sign").click();
  await expect(prompt.getByRole("alert")).toContainText(
    /Passkeys work only when Hearth is open at its name|passkey wasn't used/,
    { timeout: 15_000 },
  );
  await expect(prompt).toBeVisible();

  await prompt.getByTestId("root-approval-decline").click();
  await expect(prompt).toBeHidden();
  expect(declined).toEqual(["a1b2c3"]);
});
