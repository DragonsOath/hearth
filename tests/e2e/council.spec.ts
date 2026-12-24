import { expect, test } from "@playwright/test";

// The Council: the owner and a team of AI agents on one task (docs/design/COUNCIL.md). In tests the
// `claude` and `codex` programs are a stand-in that answers the way the real ones do
// (apps/server/src/council/fake-cli.cjs), run through the Council's real seats, and "Resume a
// past chat" reads stand-in chats shaped like the programs' own stores, never this machine's.

// Every Council keeps a War Room project of its own, which is a card on Home. Home has only a few
// spots, and other specs look for their own cards there: each test here takes its Councils and
// their projects away again.
test.afterEach(async ({ page }) => {
  const res = await page.request.get("/api/council?brief=1");
  if (!res.ok()) return;
  const { councils } = (await res.json()) as { councils: { id: string; project: string }[] };
  for (const c of councils) {
    await page.request.delete(`/api/council/${c.id}`);
    await page.request.delete(`/api/engine/projects/${c.project}`);
  }
});

test("Council: make one with a seat resumed from a past chat, see the rounds, approve the plan", async ({
  page,
}, info) => {
  const phone = info.project.name === "mobile";
  const title = `Plan a garden ${info.project.name} ${Date.now() % 100000}`;
  const shots = `test-results/screens/${info.project.name}`;
  await page.goto("/council");
  await expect(page.getByTestId("council-page")).toContainText(
    "You and a team of two to four AI agents on one task",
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
  // The team starts as one of each, each with what it can do.
  await expect(form.getByTestId("seat-claude-code")).toContainText("Works in the Council's folder");
  await expect(form.getByTestId("seat-claude")).toContainText("Talks only. No tools.");
  await expect(form.getByTestId("seat-chatgpt")).toContainText("Talks only. No tools.");
  for (const kind of ["claude-code", "claude", "codex", "chatgpt"])
    await expect(form.getByTestId(`team-count-${kind}`)).toHaveText("1");
  await expect(form.getByTestId("team-status")).toContainText("4 of 4 seats.");

  // Codex joins from a chat the owner already had: the picker lists that PC's chats.
  await expect(form.getByTestId("seat-resume-codex")).toBeHidden();
  await form.getByTestId("team-chats-toggle").click();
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
  await expect(form.getByTestId("seat-row-codex").getByTestId("seat-chat")).toContainText(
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
  // Before it starts there is one Start, with the team it would start.
  await expect(room.getByTestId("council-continue")).toHaveCount(0);
  await expect(room.getByTestId("council-seat")).toHaveCount(4);
  await room.getByTestId("council-begin").click();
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

// Starting a team where a project is started (12-23): Home's "Start a project" asks, for a War
// Room project, one agent or a team, then how many of each kind. The Council's room opens with
// exactly those seats, and nothing runs until Start is pressed there.

const SHOTS = process.env.DC_E2E_TEAM_SHOTS;

test("Start a project: War Room, a team of chosen seats, and the Council's room opens", async ({
  page,
}, info) => {
  const phone = info.project.name === "mobile";
  const title = `Plan the bake sale ${info.project.name} ${Date.now() % 100000}`;
  // (A moment first, so a picture shows the page at rest, not halfway through opening.)
  const shot = async (name: string) => {
    if (!SHOTS || phone) return;
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${SHOTS}/${name}.png` });
  };
  await page.goto("/");
  await page.getByTestId("hub-start-project").click();
  const dialog = page.getByTestId("start-project");
  await expect(dialog.getByTestId("start-zone-lair")).toHaveAttribute("aria-checked", "true");
  // The Lair has one worker, Ember: nothing is asked about agents.
  await expect(dialog.getByTestId("start-agents")).toBeHidden();
  if (phone) {
    // No War Room on a phone, so no team from here either (the Council's own page still works).
    await expect(dialog.getByTestId("start-zone-war-room")).toHaveCount(0);
    return;
  }

  // Picking the War Room brings its own question: one agent, as before, or a team.
  await dialog.getByTestId("start-zone-war-room").click();
  await expect(dialog.getByTestId("start-agents")).toBeVisible();
  await expect(dialog.getByTestId("start-agents-one")).toHaveAttribute("aria-checked", "true");
  await expect(dialog.getByTestId("start-agents-one")).toContainText("One agent");
  await expect(dialog.getByTestId("start-agents-team")).toContainText("A team (Council)");
  await expect(dialog.getByTestId("team-seats")).toBeHidden();
  await expect(dialog.getByTestId("start-submit")).toHaveText("Start in the War Room");
  await expect(dialog.getByTestId("start-pc")).toBeVisible();
  await shot("start-team-1-one-or-team");

  // A team: the seat pickers open, one of each to begin with, which is a full team.
  await dialog.getByTestId("start-agents-team").click();
  await expect(dialog.getByTestId("start-agents-team")).toHaveAttribute("aria-checked", "true");
  const seats = dialog.getByTestId("team-seats");
  await expect(seats).toBeVisible();
  for (const kind of ["claude-code", "claude", "codex", "chatgpt"])
    await expect(seats.getByTestId(`team-count-${kind}`)).toHaveText("1");
  await expect(seats.getByTestId("team-status")).toContainText(
    "4 of 4 seats. Take one away to add another.",
  );
  await expect(seats.getByTestId("team-more-claude-code")).toBeDisabled();
  await expect(dialog.getByTestId("start-submit")).toHaveText("Start with a team");
  // A team works on the PC Hearth runs on: there is no PC to choose.
  await expect(dialog.getByTestId("start-pc")).toHaveCount(0);
  await shot("start-team-2-steppers");

  // Two Claude Codes and a ChatGPT: take Claude and Codex away, add a second Claude Code.
  await seats.getByTestId("team-less-claude").click();
  await seats.getByTestId("team-less-codex").click();
  await expect(seats.getByTestId("team-status")).toContainText(
    "2 of 4 seats. A team needs at least 2.",
  );
  // Never under two: both seats left cannot be taken away.
  await expect(seats.getByTestId("team-less-claude-code")).toBeDisabled();
  await expect(seats.getByTestId("team-less-chatgpt")).toBeDisabled();
  await seats.getByTestId("team-more-claude-code").click();
  await expect(seats.getByTestId("team-count-claude-code")).toHaveText("2");
  // Two of a kind is the most.
  await expect(seats.getByTestId("team-more-claude-code")).toBeDisabled();
  await expect(seats.getByTestId("team-more-chatgpt")).toBeEnabled();
  await expect(seats.getByTestId("team-status")).toContainText("3 of 4 seats.");

  // The second Claude Code joins from a past chat, as a copy. Each seat has its own line.
  await seats.getByTestId("team-chats-toggle").click();
  await expect(seats.getByTestId("seat-row-claude-code")).toContainText("Claude Code");
  await expect(seats.getByTestId("seat-row-claude-code-2")).toContainText("Claude Code 2");
  await expect(seats.getByTestId("seat-row-claude")).toHaveCount(0);
  await seats.getByTestId("seat-resume-claude-code-2").click();
  const picker = page.getByTestId("past-chats");
  await expect(picker).toContainText("These are Claude Code's chats");
  await picker.getByTestId("past-chat").filter({ hasText: "Plan a vegetable garden" }).click();
  await expect(seats.getByTestId("seat-row-claude-code-2").getByTestId("seat-chat")).toContainText(
    "Resumes “Plan a vegetable garden”. Joins as a copy; your original chat stays as it is.",
  );
  await dialog.getByTestId("start-name").fill(title);
  await dialog.getByTestId("start-about").fill("Price list, a flyer, and who brings what.");
  // The dialog stays inside the window, however tall the team makes it.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await shot("start-team-3-seats-chosen");
  await dialog.getByTestId("start-submit").click();

  // The Council's room, with the chosen seats and nothing running yet.
  const room = page.getByTestId("council-room");
  await expect(page).toHaveURL(/\/council\/[0-9a-f-]{36}$/);
  await expect(room).toContainText(title);
  await expect(room.getByTestId("council-phase")).toHaveText("Not started");
  await expect(room).toHaveAttribute("data-running", "false");
  const seated = room.getByTestId("council-seat");
  await expect(seated).toHaveCount(3);
  expect(await seated.evaluateAll((els) => els.map((e) => e.getAttribute("data-seat")))).toEqual([
    "claude-code",
    "claude-code-2",
    "chatgpt",
  ]);
  await expect(room.getByTestId("council-seats")).toContainText("Claude Code 2");
  // The project's description is the task.
  await expect(room.getByTestId("council-task-text")).toHaveText(
    "Price list, a flyer, and who brings what.",
  );
  const team = room.getByTestId("council-draft");
  await expect(team.getByTestId("draft-seat-claude-code-2")).toContainText(
    "Resumes “Plan a vegetable garden”. Joins as a copy; your original chat stays as it is.",
  );
  await expect(team.getByTestId("draft-seat-chatgpt")).toContainText("Talks only. No tools.");
  await expect(room.locator("[data-testid=council-message]")).toHaveCount(0);
  await shot("start-team-4-room");

  // Start: each of the three writes its own plan, under its own name.
  await team.getByTestId("council-begin").click();
  for (const seat of ["claude-code", "claude-code-2", "chatgpt"])
    await expect(
      room.locator(`[data-testid=council-message][data-author=${seat}][data-kind=proposal]`),
    ).toHaveCount(1);
  await expect(
    room.locator("[data-testid=council-message][data-author=claude][data-kind=proposal]"),
  ).toHaveCount(0);
  const second = room.locator(
    "[data-testid=council-message][data-author=claude-code-2][data-kind=proposal]",
  );
  await expect(second).toContainText("Claude Code 2's own plan");
  await expect(second).toContainText(
    'I remember our earlier chat: "Help me plan a small vegetable garden',
  );
  // The first Claude Code is its own agent: it has no such memory.
  await expect(
    room.locator("[data-testid=council-message][data-author=claude-code][data-kind=proposal]"),
  ).not.toContainText("I remember our earlier chat");
  // One devil's advocate a round, and a plan whose steps go to seats of this team.
  await expect(room.getByTestId("council-phase")).toHaveText("Your decision", { timeout: 30_000 });
  await expect(room.getByText("Devil's advocate").first()).toBeVisible();
  const plan = room.getByTestId("council-plan");
  await expect(plan).toContainText("Drafted by Claude Code.");
  await expect(plan.getByTestId("council-step")).toHaveCount(2);
  await expect(plan.getByTestId("council-step").nth(1)).toContainText("Claude Code 2");
  await plan.scrollIntoViewIfNeeded();
  await shot("start-team-5-plan");

  // The second seat is called by its number, and only it answers.
  await room.getByTestId("council-input").fill("@Claude Code 2 is that list short enough?");
  await room.getByTestId("council-send").click();
  await expect(
    room.locator("[data-testid=council-message][data-author=claude-code-2][data-kind=answer]"),
  ).toContainText("Claude Code 2 here: yes, that works.");
  await expect(room.locator("[data-testid=council-message][data-kind=answer]")).toHaveCount(1);
});

test("War Room: New project offers a team, and the Open menu lists Councils", async ({
  page,
}, info) => {
  test.skip(info.project.name === "mobile", "The War Room is not on phones.");
  const title = `Sort the seed packets ${Date.now() % 100000}`;
  const shot = async (name: string) => {
    if (!SHOTS) return;
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${SHOTS}/${name}.png` });
  };
  await page.goto("/war-room");
  await expect(page.getByTestId("ember-room")).toBeVisible();
  await page.getByTestId("ember-new-project").click();
  const card = page.getByTestId("np-card");
  // One agent is today's project, unchanged, and what is chosen to begin with.
  await expect(card.getByTestId("np-agents-one")).toHaveAttribute("aria-checked", "true");
  await expect(card.getByTestId("team-seats")).toBeHidden();
  await expect(card.getByTestId("np-submit")).toHaveText("Create project");
  await card.getByTestId("np-agents-team").click();
  const seats = card.getByTestId("team-seats");
  await expect(seats).toBeVisible();
  await expect(card.getByTestId("np-submit")).toHaveText("Start with a team");
  await expect(card).toContainText("Nothing runs until you press Start there.");
  // Two Codexes and a Claude.
  await seats.getByTestId("team-less-claude-code").click();
  await seats.getByTestId("team-less-chatgpt").click();
  await seats.getByTestId("team-more-codex").click();
  await expect(seats.getByTestId("team-count-codex")).toHaveText("2");
  await expect(seats.getByTestId("team-status")).toContainText("3 of 4 seats.");
  await card.locator("#np-name").fill(title);
  await card.locator("#np-desc").fill("Sort them by the month they are planted.");
  await shot("start-team-6-war-room-new-project");
  await card.getByTestId("np-submit").click();

  const room = page.getByTestId("council-room");
  await expect(page).toHaveURL(/\/council\/[0-9a-f-]{36}$/);
  await expect(room).toContainText(title);
  expect(
    await room
      .getByTestId("council-seat")
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-seat"))),
  ).toEqual(["claude", "codex", "codex-2"]);
  await expect(room.getByTestId("council-phase")).toHaveText("Not started");

  // Back in the War Room, the Open menu lists it under Councils, and leads to all of them.
  await page.goto("/war-room");
  await page.getByTestId("ember-open-menu").click();
  const councils = page.getByTestId("pmenu-councils");
  await expect(councils.getByTestId("pmenu-council-room").first()).toContainText(title);
  await expect(councils.getByTestId("pmenu-council-room").first()).toContainText(
    "Team of 3 · Not started",
  );
  await expect(councils.getByTestId("pmenu-council")).toContainText("All Councils");
  await shot("start-team-7-war-room-open-menu");
  await councils.getByTestId("pmenu-council-room").first().click();
  await expect(page).toHaveURL(/\/council\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("council-room")).toContainText(title);

  // On Home, a Council's own project card opens its room, not an empty War Room tab.
  await page.goto("/");
  const home = page.getByTestId("war-room-project-card").filter({ hasText: title });
  if (await home.count()) {
    await expect(home).toHaveAttribute("data-council", /[0-9a-f-]{36}/);
    await expect(home).toContainText("Team of 3");
    await home.click();
    await expect(page).toHaveURL(/\/council\/[0-9a-f-]{36}$/);
  }
});

test("Start a project: the team's pickers fit a tablet, with full-size buttons, the keyboard, and calm motion", async ({
  page,
}, info) => {
  test.skip(info.project.name === "mobile", "The War Room is not on phones.");
  // A tablet held upright, with reduced motion asked for.
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByTestId("hub-start-project").click();
  const dialog = page.getByTestId("start-project");
  // Closed, the War Room's question cannot be reached at all: not seen, not tabbed to.
  await expect(dialog.getByTestId("start-agents-reveal")).toHaveAttribute("aria-hidden", "true");
  await expect(dialog.getByTestId("start-agents-team")).toBeHidden();
  await dialog.getByTestId("start-zone-war-room").click();
  // The keyboard picks a team as well as a finger does: Tab goes on from the War Room's card to
  // the question it opened.
  await expect(dialog.getByTestId("start-agents-team")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(dialog.getByTestId("start-agents-one")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByTestId("start-agents-team")).toBeFocused();
  await page.keyboard.press("Enter");
  const reveal = dialog.getByTestId("start-team-reveal");
  await expect(reveal).toHaveAttribute("data-open", "true");
  const seats = dialog.getByTestId("team-seats");
  await expect(seats).toBeVisible();
  // Reduced motion: the pickers are simply there, nothing grows or slides.
  expect(
    await reveal.evaluate((el) =>
      Math.max(...getComputedStyle(el).transitionDuration.split(",").map(parseFloat)),
    ),
  ).toBeLessThan(0.001);
  expect(
    await seats
      .getByTestId("seat-claude-code")
      .evaluate((el) => getComputedStyle(el).animationName),
  ).toBe("none");

  // Every minus and plus is a full touch target, and so is the past-chat line.
  for (const kind of ["claude-code", "claude", "codex", "chatgpt"])
    for (const way of ["less", "more"]) {
      const box = (await seats.getByTestId(`team-${way}-${kind}`).boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
  expect(
    (await seats.getByTestId("team-chats-toggle").boundingBox())!.height,
  ).toBeGreaterThanOrEqual(44);
  // Two columns of tiles on a tablet, and nothing spills sideways.
  const first = (await seats.getByTestId("seat-claude-code").boundingBox())!;
  const second = (await seats.getByTestId("seat-claude").boundingBox())!;
  expect(second.y).toBe(first.y);
  expect(second.x).toBeGreaterThan(first.x + first.width);
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  // The steppers by keyboard: Space on a minus, Enter on a plus, and the count is read out.
  await seats.getByTestId("team-less-chatgpt").focus();
  await page.keyboard.press("Space");
  await expect(seats.getByTestId("team-count-chatgpt")).toHaveText("0");
  await expect(seats.getByTestId("team-count-chatgpt")).toHaveAttribute("aria-label", "0 ChatGPT");
  await seats.getByTestId("team-more-codex").focus();
  await page.keyboard.press("Enter");
  await expect(seats.getByTestId("team-count-codex")).toHaveText("2");
  await expect(seats.getByTestId("team-status")).toContainText("4 of 4 seats.");
  // Start stays in reach without scrolling the dialog.
  await expect(dialog.getByTestId("start-submit")).toBeInViewport();
  if (SHOTS) {
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/start-team-8-tablet.png` });
  }

  // One agent again: the pickers fold away, and the project is a plain War Room project.
  await dialog.getByTestId("start-agents-one").click();
  await expect(seats).toBeHidden();
  await expect(dialog.getByTestId("start-submit")).toHaveText("Start in the War Room");
  await expect(dialog.getByTestId("start-pc")).toBeVisible();
});
