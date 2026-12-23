import { expect, test } from "@playwright/test";

// The Council: the owner and four AI agents on one task (docs/design/COUNCIL.md). In tests the
// `claude` and `codex` programs are a stand-in that answers the way the real ones do
// (apps/server/src/council/fake-cli.cjs), run through the Council's real seats, and "Resume a
// past chat" reads stand-in chats shaped like the programs' own stores, never this machine's.

test("Council: make one with a seat resumed from a past chat, see the rounds, approve the plan", async ({
  page,
}, info) => {
  const phone = info.project.name === "mobile";
  const title = `Plan a garden ${info.project.name} ${Date.now() % 100000}`;
  const shots = `test-results/screens/${info.project.name}`;
  await page.goto("/council");
  await expect(page.getByTestId("council-page")).toContainText(
    "You and four AI agents on one task",
  );
  await page.getByTestId("council-new").click();
  const form = page.getByTestId("council-form");

  // A form that can't be sent says why, in words.
  await form.getByTestId("council-start").click();
  await expect(form.getByTestId("council-form-error")).toHaveText("Give the Council a title.");
  await form.getByTestId("council-title").fill(title);
  await form.getByTestId("council-task").fill("Plan a small vegetable garden for the back yard.");
  await form
    .getByTestId("council-background")
    .fill("The yard is shady, the soil is clay, and I have two free weekends.");
  // All four seats are there, each with what it can do.
  await expect(form.getByTestId("seat-claude-code")).toContainText("Works in the Council's folder");
  await expect(form.getByTestId("seat-claude")).toContainText("Talks only. No tools.");
  await expect(form.getByTestId("seat-chatgpt")).toContainText("Talks only. No tools.");

  // Codex joins from a chat the owner already had: the picker lists that PC's chats.
  await form.getByTestId("seat-resume-codex").click();
  const picker = page.getByTestId("past-chats");
  await expect(picker).toContainText("Joins as a copy; your original chat stays as it is.");
  // (A copy made by an earlier Council is a chat of its own, so the list can be longer.)
  const named = picker.getByTestId("past-chat").filter({ hasText: "Bake sale price list" });
  await expect(named).toHaveCount(1);
  await expect(named).toContainText("/home/owner/bake-sale");
  await picker.getByTestId("past-chats-search").fill("price list");
  await expect(picker.getByTestId("past-chat")).toHaveCount(1);
  await picker.getByTestId("past-chats-search").fill("/home/owner/garden");
  await expect(named).toHaveCount(0);
  const seeds = picker.getByTestId("past-chat").filter({ hasText: "Sort my seed packets" });
  await expect(seeds).toHaveCount(1);
  if (phone) await page.screenshot({ path: `${shots}/council-past-chats.png` });
  await seeds.click();
  await expect(form.getByTestId("seat-codex").getByTestId("seat-chat")).toContainText(
    "Resumes “Sort my seed packets by planting month.”. Joins as a copy; your original chat stays as it is.",
  );
  await form.getByTestId("council-rounds").selectOption("3");
  if (phone) await page.screenshot({ path: `${shots}/council-new.png`, fullPage: true });
  await form.getByTestId("council-start").click();

  // The room: round 1 is each agent's own plan, then the debate with one devil's advocate.
  const room = page.getByTestId("council-room");
  await expect(page).toHaveURL(/\/council\/[0-9a-f-]{36}$/);
  await expect(room).toContainText(title);
  await expect(room.getByTestId("council-divider").first()).toHaveText(
    "Round 1: each agent's own plan",
  );
  for (const seat of ["claude-code", "claude", "codex", "chatgpt"])
    await expect(
      room.locator(`[data-testid=council-message][data-author=${seat}][data-kind=proposal]`),
    ).toHaveCount(1);
  // Codex speaks from the chat it was resumed from.
  await expect(
    room.locator("[data-testid=council-message][data-author=codex][data-kind=proposal]"),
  ).toContainText('I remember our earlier chat: "Sort my seed packets by planting month."');
  await expect(room.getByText("Round 2: debate")).toBeVisible();
  await expect(room.getByText("Devil's advocate").first()).toBeVisible();

  // It stops at the round cap, with one plan, and waits for the owner.
  await expect(room.getByTestId("council-phase")).toHaveText("Your decision", { timeout: 30_000 });
  await expect(room).toContainText("That was round 3 of 3, the last one.");
  await expect(room).not.toContainText("Round 4");
  const plan = room.getByTestId("council-plan");
  await expect(plan).toContainText("Drafted by Claude Code. Nothing is done until you approve it.");
  await expect(plan.getByTestId("council-step")).toHaveCount(2);
  await expect(plan.getByTestId("council-step").first()).toContainText("Write the plan to plan.md");
  await expect(room.getByTestId("council-stop")).toHaveCount(0);

  // Phone: one column that fits, and the message box stays in reach above the tab bar.
  if (phone) {
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await expect(room.getByTestId("council-input")).toBeInViewport();
    await page.screenshot({ path: `${shots}/council-plan.png` });
  }

  // The owner can speak at any time; the agent addressed answers.
  await room.getByTestId("council-input").fill("@Codex is two steps enough?");
  await room.getByTestId("council-send").click();
  await expect(
    room.locator("[data-testid=council-message][data-author=owner]").last(),
  ).toContainText("is two steps enough?");
  await expect(
    room.locator("[data-testid=council-message][data-author=codex][data-kind=answer]"),
  ).toContainText("Codex here: yes, that works.");
  await expect(room.getByTestId("council-input")).toHaveValue("");

  // Approve: the two doers carry out their steps, and the chat seats review each one.
  await plan.getByTestId("council-approve").click();
  await expect(room.getByTestId("council-phase")).toHaveText("Done", { timeout: 30_000 });
  await expect(room.locator("[data-testid=council-step][data-status=done]")).toHaveCount(2);
  await expect(room).toContainText("You approved the plan. The work starts now");
  await expect(room).toContainText("Done with step 2. Open plan.md to see it.");
  await expect(
    room.locator("[data-testid=council-message][data-kind=review]").first(),
  ).toContainText("LOOKS GOOD");
  await expect(room).toContainText("Every step is finished.");
  await room.getByTestId("council-plan").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shots}/council-done.png` });

  // It is in the list, finished.
  await page.goto("/council");
  await expect(page.getByTestId("council-list")).toContainText(title);
});

test("Council: the stop button stops it, and Continue picks it up", async ({ page }, info) => {
  const made = await page.request.post("/api/council", {
    data: {
      title: `Launch a bake sale ${info.project.name} ${Date.now() % 100000}`,
      task: "Plan a bake sale for the school.",
      maxRounds: 2,
    },
  });
  const { id } = (await made.json()) as { id: string };
  await page.goto(`/council/${id}`);
  const room = page.getByTestId("council-room");
  await expect(room.getByTestId("council-phase")).toHaveText("Not started");
  await expect(room).toContainText("Nothing has been said yet.");
  await room.getByTestId("council-continue").click();
  // Working: who is thinking is on screen, and so is Stop.
  await expect(room.getByTestId("thinking").first()).toBeVisible();
  await room.getByTestId("council-stop").click();
  await expect(room.getByTestId("council-stopped")).toContainText("You stopped the Council");
  await expect(room.getByTestId("thinking")).toHaveCount(0);
  await room.getByTestId("council-continue").click();
  await expect(room.getByTestId("council-phase")).toHaveText("Your decision", { timeout: 30_000 });
  // Send it back: one more round, then a new draft by the next agent.
  await room.getByTestId("council-send-back").click();
  await room.getByTestId("council-send-back-note").fill("Say who brings what.");
  await room.getByTestId("council-send-back-go").click();
  await expect(room.getByText("Round 3: debate")).toBeVisible({ timeout: 30_000 });
  await expect(room.getByTestId("council-phase")).toHaveText("Your decision", { timeout: 30_000 });
  await expect(room.getByTestId("council-plan")).toContainText("Drafted by Claude.");
});

test("War Room: Resume a past chat joins the project as a copy", async ({ page }, info) => {
  test.skip(info.project.name === "mobile", "The War Room is not on phones.");
  await page.goto("/war-room");
  await expect(page.getByTestId("ember-room")).toBeVisible();
  await page.getByTestId("ember-tab-sandbox").click();
  await page.getByTestId("resume-past-chat").click();
  const picker = page.getByTestId("past-chats");
  await expect(picker).toContainText("Joins as a copy; your original chat stays as it is.");
  const garden = picker.getByTestId("past-chat").filter({ hasText: "Plan a vegetable garden" });
  await expect(garden).toHaveCount(1);
  await garden.click();
  const convo = page.getByTestId("ember-convo");
  await expect(convo).toContainText(
    'Your next message to Claude Code continues from a copy of "Plan a vegetable garden". The original chat stays as it is.',
  );
  await page.getByTestId("ember-input").fill("Where were we with the garden?");
  await page.getByTestId("ember-send").click();
  await expect(convo).toContainText(
    "Heard you: Where were we with the garden? (continuing from a copy of your past chat)",
  );
  // Only the first message copies: the next one carries on in the copy.
  await page.getByTestId("ember-input").fill("And the beans?");
  await page.getByTestId("ember-send").click();
  await expect(convo).toContainText("Heard you: And the beans?");
  await expect(convo.getByText("(continuing from a copy of your past chat)")).toHaveCount(1);
});
