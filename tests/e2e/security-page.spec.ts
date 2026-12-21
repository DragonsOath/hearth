import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// Settings > Security (docs/design/SECURITY_PAGE.md): one dial that sets every row, Custom after
// a single change, Recommended on the Balanced choices, what is always on, and every change behind
// "confirm it's you". Put back to Balanced at the end, so other tests see the defaults.

const OWNER_PASSWORD = "e2e owner password";

async function confirmIfAsked(page: Page) {
  const confirm = page.locator("#confirm-identity");
  if (await confirm.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await confirm.fill(OWNER_PASSWORD);
    await page.getByRole("button", { name: "Confirm" }).click();
  }
}

test("one dial sets every row, a single change is Custom, and always-on protections are listed", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.goto("/settings#security");
  const posture = page.getByTestId("security-posture");
  await expect(posture).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("security-preset-balanced")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(posture.getByText("Recommended").first()).toBeVisible();
  await expect(page.getByTestId("security-always-on")).toContainText(
    "Every update is checked before it runs",
  );

  // Strict asks for a passkey to sign in; with none yet, it says so and changes nothing.
  await page.getByTestId("security-preset-strict").click();
  await confirmIfAsked(page);
  await expect(posture.getByRole("alert")).toContainText("Add a passkey first", {
    timeout: 15_000,
  });
  await expect(page.getByTestId("security-preset-balanced")).toHaveAttribute(
    "aria-checked",
    "true",
  );

  // One row changed: Custom.
  const autonomy = page.getByTestId("security-row-emberAutonomy");
  await autonomy.getByRole("radio", { name: /Diagnose/ }).click();
  await confirmIfAsked(page);
  await expect(autonomy.getByRole("radio", { name: /Diagnose/ })).toHaveAttribute(
    "aria-checked",
    "true",
    { timeout: 15_000 },
  );
  await expect(page.getByTestId("security-custom")).toBeVisible();

  await posture.screenshot({
    path: `test-results/screens/${testInfo.project.name}/security-page.png`,
  });
  const axe = await new AxeBuilder({ page }).include('[data-testid="security-posture"]').analyze();
  expect(axe.violations.filter((v) => v.impact === "critical" || v.impact === "serious")).toEqual(
    [],
  );

  // Back to the defaults for the tests after this one.
  await page.getByTestId("security-preset-balanced").click();
  await confirmIfAsked(page);
  await expect(page.getByTestId("security-preset-balanced")).toHaveAttribute(
    "aria-checked",
    "true",
    { timeout: 15_000 },
  );
});
