import { expect, test, type Page } from "@playwright/test";

// 12-05 beginner test, the owner: "have it always come back to the chat ... a new user is going
// to be confused". Approving a setup step took them to the job page with no way back. Now every
// approval in setup happens in a pop-up right where you are, and a page you do land on (a job, Connect
// your AI) leads back. The build and its Docker step are stand-ins (the real build only runs on
// Linux), so nothing is installed and nothing is approved.

const jobId = "job-setup-docker";
const job = (conversationId?: string) => ({
  id: jobId,
  title: "Your homelab: install Docker",
  reason: "The next step of your homelab plan: The engine every app runs in.",
  requestedBy: "owner",
  ...(conversationId ? { conversationId } : {}),
  status: "awaiting-approval",
  createdAt: new Date().toISOString(),
  approval: { fingerprint: "fp", expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  steps: [
    {
      seq: 1,
      kind: "build-docker",
      serviceId: "this-host",
      params: {},
      label: "Install Docker on this computer",
      serviceName: "This computer",
      changes: true,
      policy: "approve-first",
      policyReason: "Installs system software with administrator rights.",
      verify: "Docker answers Hearth.",
      rollback: "Not removed automatically.",
      status: "pending",
    },
  ],
});

async function stand(page: Page, conversationId?: string) {
  await page.route("**/api/plan/build", (r) =>
    r.fulfill({
      json: {
        notBuilt: [],
        appsFolder: "/home/sam/hearth-apps",
        done: false,
        passwords: "generate",
        username: "sam",
        ...(conversationId ? { conversationId } : {}),
        steps: [
          {
            id: "docker",
            name: "Docker",
            what: "The engine every app runs in.",
            status: "awaiting-approval",
            jobId,
          },
          { id: "jellyfin", name: "Jellyfin", what: "", status: "waiting" },
        ],
      },
    }),
  );
  await page.route(`**/api/jobs/${jobId}`, (r) => r.fulfill({ json: job(conversationId) }));
}

async function stays(page: Page, url: RegExp, open: () => Promise<void>) {
  await open();
  const dialog = page.getByTestId("approve-here");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Approve" })).toBeVisible();
  await expect(page).toHaveURL(url);
  await dialog.getByTestId("approve-here-cancel").click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(url);
}

test("setup's Review and approve opens a pop-up on the plan page", async ({ page }, testInfo) => {
  await page.request.delete("/api/plan");
  await page.request.post("/api/plan/scan", { data: {} });
  await page.request.put("/api/plan", {
    data: { answers: { wants: ["watch"], devices: [] }, removed: [], confirmed: true },
  });
  await page.request.put("/api/plan/accounts", {
    data: { email: "sam@example.com", username: "sam", passwords: "generate" },
  });
  await stand(page);
  await page.goto("/plan?step=build");
  const step = page.getByTestId("build-step-docker");
  await expect(step).toBeVisible({ timeout: 15_000 });
  await stays(page, /\/plan/, async () => {
    await step.getByRole("button", { name: "Review and approve it" }).click();
    await page.screenshot({
      path: `test-results/screens/${testInfo.project.name}/setup-approve-in-place.png`,
    });
  });
});

test("in the build chat, Approve opens a pop-up in the chat", async ({ page }) => {
  const made = await page.request.post("/api/agent/conversations", {
    data: { text: "Let's build my homelab plan." },
  });
  const { conversationId } = (await made.json()) as { conversationId: string };
  await stand(page, conversationId);
  await page.goto(`/ask/${encodeURIComponent(conversationId)}`);
  const approve = page.getByTestId("build-approve").last();
  await expect(approve).toBeVisible({ timeout: 15_000 });
  await stays(page, new RegExp(`/ask/${conversationId}`), () => approve.click());
});

test("a job page opened from the chat leads back to it", async ({ page }) => {
  await stand(page);
  await page.goto(`/jobs/${encodeURIComponent(jobId)}?back=${encodeURIComponent("/ask/abc")}`);
  const back = page.getByTestId("return-to-chat").getByRole("link", { name: /^Back to / });
  await expect(back).toBeVisible({ timeout: 15_000 });
  await expect(back).toHaveAttribute("href", "/ask/abc");
});

test("a setup step's job page leads back to setup even without a link", async ({ page }) => {
  await stand(page);
  await page.goto(`/jobs/${encodeURIComponent(jobId)}`);
  await expect(page.getByTestId("return-to-chat").getByRole("link")).toBeVisible({
    timeout: 15_000,
  });
});

test("Connect your AI, reached from the chat, leads back to it", async ({ page }) => {
  await page.goto(`/agent?back=${encodeURIComponent("/ask/abc")}`);
  await expect(
    page.getByTestId("return-to-chat").getByRole("link", { name: /^Back to / }),
  ).toHaveAttribute("href", "/ask/abc", { timeout: 15_000 });
});

test("once saved, with an AI connected, Build it with Ember is the one next button", async ({
  page,
}, testInfo) => {
  // 12-05, the owner: Save, Build it with Ember and Docker's Install were all orange at once.
  const ws = (await (await page.request.get("/api/workspace")).json()) as {
    operator: { agentId?: string | null };
  };
  await page.request.post("/api/agent/providers/claude-code/connect", { data: {} });
  try {
    await page.request.delete("/api/plan");
    await page.request.post("/api/plan/scan", { data: {} });
    await page.request.put("/api/plan", {
      data: { answers: { wants: ["watch"], devices: [] }, removed: [], confirmed: true },
    });
    await page.request.put("/api/plan/accounts", {
      data: { email: "sam@example.com", username: "sam", passwords: "generate" },
    });
    await page.route("**/api/plan/build", (r) =>
      r.fulfill({
        json: {
          notBuilt: [],
          appsFolder: "/home/sam/hearth-apps",
          steps: [
            { id: "docker", name: "Docker", what: "", status: "needs-you", detail: "Needs you" },
            { id: "jellyfin", name: "Jellyfin", what: "", status: "waiting" },
          ],
        },
      }),
    );
    await page.goto("/plan?step=7");
    await expect(page.getByTestId("build-start")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
    const list = page.getByTestId("build-step-by-step");
    await expect(list).toBeVisible();
    await expect(list).not.toHaveAttribute("open", "");
    await expect(page.getByTestId("build-steps")).toBeHidden();
    await page.getByTestId("your-homelab").screenshot({
      path: `test-results/screens/${testInfo.project.name}/plan-one-next-button.png`,
    });
  } finally {
    if (!ws.operator.agentId) await page.request.post("/api/agent/disconnect", { data: {} });
  }
});
