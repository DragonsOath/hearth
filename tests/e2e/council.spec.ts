import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The Council: the owner and a team of AI agents on one task (docs/design/COUNCIL.md). In tests the
// `claude` and `codex` programs are a stand-in that answers the way the real ones do
// (apps/server/src/council/fake-cli.cjs), run through the Council's real seats, and "Resume a
// past chat" reads stand-in chats shaped like the programs' own stores, never this machine's.

// Every Council keeps a War Room project of its own, which is a card on Home. Home has only a few
// spots, and other specs look for their own cards there: each test here takes its Councils and
// their projects away again.
/** Made-up sample files for a room's Documents: a note, a picture, and a folder of two more. */
function sampleDocuments() {
  const dir = mkdtempSync(path.join(tmpdir(), "hearth-e2e-docs-"));
  const folder = path.join(dir, "Market stall");
  mkdirSync(path.join(folder, "Prices"), { recursive: true });
  writeFileSync(path.join(folder, "opening-hours.md"), "# Opening hours\n\nSaturday, 8 to 2.\n");
  writeFileSync(path.join(folder, "Prices", "price-list.csv"), "item,price\nloaf,4\nbun,1\n");
  return {
    folder,
    note: {
      name: "stall-notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Riverbend Bakery stall: two tables, one awning.\n"),
    },
    picture: {
      name: "stall-photo.png",
      mimeType: "image/png",
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
    },
  };
}

test.afterEach(async ({ page }) => {
  // The War Room's agents go back to their programs' names, and its sandbox to no Documents and
  // nobody who knows the owner: other specs look for them as they always were.
  const war = { headers: { "X-Ember-Client": "hearth" } };
  for (const [engine, name] of [
    ["claude-code", "Claude Code"],
    ["codex", "Codex"],
    ["ollama", "Ollama"],
  ])
    await page.request.put(`/api/engine/agents/${engine}`, { ...war, data: { name } });
  await page.request.delete("/api/engine/projects/sandbox/knows", war);
  const kept = await page.request.get("/api/documents/war-room/sandbox");
  if (kept.ok())
    for (const d of ((await kept.json()) as { documents: { path: string }[] }).documents)
      await page.request.delete(
        `/api/documents/war-room/sandbox?path=${encodeURIComponent(d.path)}`,
      );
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
  // Kept outside the repo for the owner to look at (setup and a chat, phone and desktop).
  const kept = `${process.env.DC_E2E_SCREENS ?? "test-results/screens"}/${info.project.name}`;
  await page.goto("/council");
  await expect(page.getByTestId("council-page")).toContainText(
    "You and a team of two to six AI agents on one task",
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
  await expect(form.getByTestId("team-status")).toContainText("4 of 6 seats.");

  // Every seat has a friendly name already, and one of Ember's pictures, no two the same.
  const seatNames = ["Ash", "Cinder", "Spark", "Kindle"];
  const kinds = ["claude-code", "claude", "codex", "chatgpt"];
  for (const [i, kind] of kinds.entries())
    await expect(form.getByTestId(`seat-name-${kind}`)).toHaveValue(seatNames[i]!);
  const worn = async () =>
    Promise.all(
      kinds.map((kind) =>
        form.getByTestId(`seat-picture-${kind}`).locator("img").getAttribute("src"),
      ),
    );
  expect(new Set(await worn()).size).toBe(4);
  // A picture another seat wears cannot be taken; a free one can.
  await form.getByTestId("seat-picture-claude").click();
  const pictures = form.getByTestId("seat-picture-claude-grid");
  await expect(pictures.locator("[data-picture=forge]")).toBeDisabled();
  await expect(pictures.locator("[data-picture=forge]")).toHaveAttribute("title", "Worn by Ash");
  await pictures.locator("[data-picture=messenger]").click();
  await expect(form.getByTestId("seat-picture-claude").locator("img")).toHaveAttribute(
    "src",
    "/brand/ember-messenger.png",
  );
  expect(new Set(await worn()).size).toBe(4);
  // Two seats cannot share a name: the row says so, and the form does not go.
  await form.getByTestId("seat-name-codex").fill("ash");
  await expect(form.getByTestId("seat-row-codex").getByRole("alert")).toHaveText(
    "Two agents cannot both be called ash.",
  );
  await form.getByTestId("seat-name-codex").fill("Rowan");
  await expect(form.getByTestId("seat-row-codex").getByRole("alert")).toHaveCount(0);

  // Rowan (Codex) joins from a chat the owner already had: the picker lists that PC's chats.
  // "Knows me" is only offered once a seat has a chat to know the owner from.
  await expect(form.getByTestId("seat-knows-codex")).toHaveCount(0);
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
  // It is the seat that knows the owner.
  await form.getByTestId("seat-knows-codex").check();
  await expect(form.getByTestId("seat-knows-codex")).toBeChecked();
  await form.getByTestId("council-rounds").selectOption("3");
  if (phone) await page.screenshot({ path: `${shots}/council-new.png`, fullPage: true });
  await form.getByTestId("team-seats").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${kept}/council-setup.png`, fullPage: true });
  await form.getByTestId("council-start").click();

  // The room: round 1 is each agent's own plan, then the debate with one devil's advocate.
  const room = page.getByTestId("council-room");
  await expect(page).toHaveURL(/\/council\/[0-9a-f-]{36}$/);
  await expect(room).toContainText(title);
  // The room reads one round at a time; this walk through it reads the whole conversation, which
  // is the other way to read it (the rounds have their own test below).
  await expect(room).toHaveAttribute("data-view", "rounds");
  await room.getByTestId("council-view-all").click();
  await expect(room).toHaveAttribute("data-view", "all");
  // The seat that knows the owner speaks first, before anyone plans, from the chat it came from.
  await expect(room.getByTestId("council-divider").first()).toHaveText(
    "Before the plans: what the team should know about you",
  );
  const briefing = room.locator("[data-testid=council-message][data-kind=briefing]");
  await expect(briefing).toHaveCount(1);
  await expect(briefing).toHaveAttribute("data-author", "codex");
  await expect(briefing).toContainText("Rowan, on the owner:");
  await expect(briefing).toContainText(
    'I remember our earlier chat: "Sort my seed packets by planting month."',
  );
  await expect(briefing.getByTestId("agent-knows-you")).toHaveText("Knows you");
  // Each round has a heading of its own.
  await expect(
    room.getByTestId("council-divider").filter({ hasText: "Round 1: each agent's own plan" }),
  ).toHaveCount(1);
  // Who is talking is on every message: the seat's picture, its name, and what it runs on.
  const talking = [
    ["claude-code", "Ash", "Claude Code"],
    ["claude", "Cinder", "Claude"],
    ["codex", "Rowan", "Codex"],
    ["chatgpt", "Kindle", "ChatGPT"],
  ] as const;
  const faces = new Set<string>();
  for (const [seat, name, runsOn] of talking) {
    const said = room.locator(
      `[data-testid=council-message][data-author=${seat}][data-kind=proposal]`,
    );
    await expect(said).toHaveCount(1);
    await expect(said.getByTestId("council-message-name")).toHaveText(name);
    await expect(said.getByTestId("agent-badge")).toHaveText(`Runs on ${runsOn}`);
    await expect(said).toContainText(`${name}'s own plan:`);
    await expect(said.getByTestId("agent-knows-you")).toHaveCount(seat === "codex" ? 1 : 0);
    faces.add((await said.locator("img").first().getAttribute("src")) ?? "");
  }
  expect(faces.size).toBe(4);
  expect([...faces]).toContain("/brand/ember-messenger.png");
  await expect(room.getByTestId("council-seats")).toContainText("Rowan");
  await room
    .locator("[data-testid=council-message][data-kind=proposal]")
    .first()
    .scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${kept}/council-chat.png` });
  // The round headings and the devil's advocate are all there.
  await expect(
    room.getByTestId("council-divider").filter({ hasText: "Round 2: debate" }),
  ).toHaveCount(1);
  await expect(room.getByText("Devil's advocate").first()).toBeAttached();

  // It stops at the round cap, with one plan, and waits for the owner.
  await expect(room.getByTestId("council-phase")).toHaveText("Your decision", { timeout: 30_000 });
  await expect(room).toContainText("That was round 3 of 3, the last one.");
  await expect(room).not.toContainText("Round 4");
  // The plan is one line in the room, with a small count of what waits for him, and opens only
  // when he asks for it (12-25: "out of sight").
  const plan = room.getByTestId("council-plan");
  await expect(plan).toHaveCount(0);
  await expect(room.getByTestId("council-plan-line")).toHaveText(
    "Plan: 2 steps, ready for your approval",
  );
  await expect(room.getByTestId("council-plan-count")).toHaveText("2");
  await room.getByTestId("council-plan-open").click();
  await expect(plan).toContainText("Drafted by Ash. Nothing is done until you approve it.");
  await expect(plan.getByTestId("council-step")).toHaveCount(2);
  await expect(plan.getByTestId("council-step").first()).toContainText("Ash");
  await expect(plan.getByTestId("council-step").nth(1)).toContainText("Rowan");
  await expect(plan.getByTestId("council-step").first()).toContainText("Write the plan to plan.md");
  await expect(room.getByTestId("council-stop")).toHaveCount(0);
  if (phone) await page.screenshot({ path: `${shots}/council-plan.png` });
  await page.keyboard.press("Escape");
  await expect(plan).toHaveCount(0);

  // Phone: one column that fits, and the message box stays in reach above the tab bar.
  if (phone) {
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await expect(room.getByTestId("council-input")).toBeInViewport();
  }

  // Documents: the owner's files, for every seat, behind Task and files. Picked here (a phone
  // has no drag and drop).
  const sample = sampleDocuments();
  await room.getByTestId("council-details-open").click();
  const docs = room.getByTestId("documents-section");
  await expect(docs).toContainText("Every agent in this room can read these at any time.");
  await expect(docs).toContainText("Removing a document deletes Hearth's copy only.");
  await expect(docs.getByTestId("documents-empty")).toBeVisible();
  await docs.getByTestId("documents-file-input").setInputFiles([sample.note, sample.picture]);
  await expect(docs.getByTestId("documents-row")).toHaveCount(2);
  await expect(docs.getByTestId("documents-row").first()).toContainText("stall-notes.txt");
  // This Council has seats that only talk: a file they cannot read says so, in words.
  const unread = docs.locator("[data-testid=documents-row][data-chat-readable=false]");
  await expect(unread).toHaveCount(1);
  await expect(unread).toContainText("stall-photo.png");
  await expect(unread.getByTestId("documents-chat-note")).toContainText("cannot");
  if (!phone) {
    // A whole folder, with the folders inside it kept.
    await docs.getByTestId("documents-folder-input").setInputFiles(sample.folder);
    await expect(docs.getByTestId("documents-row")).toHaveCount(4);
    await expect(
      docs.locator("[data-testid=documents-row][data-path='Market stall/Prices/price-list.csv']"),
    ).toHaveCount(1);
  }
  await docs.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${kept}/council-documents.png` });
  // Removing one takes Hearth's copy away, and the list says so at once.
  await unread.getByTestId("documents-remove").click();
  await expect(docs.locator("[data-testid=documents-row][data-chat-readable=false]")).toHaveCount(
    0,
  );
  await expect(docs.getByTestId("documents-row")).toHaveCount(phone ? 1 : 3);
  // Nothing spills sideways on a phone with the section filled.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.keyboard.press("Escape");
  await expect(docs).toHaveCount(0);

  // The owner can speak at any time; the agent addressed answers.
  // The owner is on their own side, under "You", with no badge. The @name buttons are behind the
  // @ in the message box, and close again once a name is picked.
  await expect(room.getByTestId("council-call")).toHaveCount(0);
  await room.getByTestId("council-call-open").click();
  await expect(room.getByTestId("council-call")).toHaveCount(4);
  await room.getByTestId("council-call").filter({ hasText: "@Rowan" }).click();
  await expect(room.getByTestId("council-call")).toHaveCount(0);
  await expect(room.getByTestId("council-input")).toBeFocused();
  await expect(room.getByTestId("council-input")).toHaveValue("@Rowan ");
  await room.getByTestId("council-input").fill("@Rowan is two steps enough?");
  await room.getByTestId("council-send").click();
  await expect(
    room.locator("[data-testid=council-message][data-author=owner]").last(),
  ).toContainText("is two steps enough?");
  await expect(
    room.locator("[data-testid=council-message][data-author=codex][data-kind=answer]"),
  ).toContainText("Rowan here: yes, that works.");
  await expect(room.getByTestId("council-input")).toHaveValue("");
  const mine = room.locator("[data-testid=council-message][data-author=owner]").last();
  await expect(mine.getByTestId("council-message-name")).toHaveText("You");
  await expect(mine.getByTestId("agent-badge")).toHaveCount(0);
  await mine.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${kept}/council-chat-owner.png` });

  // Approve: the two doers carry out their steps, and the chat seats review each one. The plan
  // is put away again once he has decided, and its line says how far the work is.
  await room.getByTestId("council-plan-open").click();
  await plan.getByTestId("council-approve").click();
  await expect(plan).toHaveCount(0);
  await expect(room.getByTestId("council-phase")).toHaveText("Done", { timeout: 30_000 });
  await expect(room.getByTestId("council-plan-line")).toHaveText("Plan: 2 steps, all done");
  await expect(room.getByTestId("council-plan-count")).toHaveCount(0);
  await room.getByTestId("council-plan-open").click();
  await expect(room.locator("[data-testid=council-step][data-status=done]")).toHaveCount(2);
  await page.screenshot({ path: `${shots}/council-done.png` });
  await page.keyboard.press("Escape");
  await expect(room).toContainText("You approved the plan. The work starts now");
  await expect(room).toContainText("Done with step 2. Open plan.md to see it.");
  await expect(
    room.locator("[data-testid=council-message][data-kind=review]").first(),
  ).toContainText("LOOKS GOOD");
  await expect(room).toContainText("Every step is finished.");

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
  // Send it back: one more round, then a new draft by the next agent. The plan is put away and
  // the room goes to the round that follows.
  await room.getByTestId("council-plan-open").click();
  await room.getByTestId("council-send-back").click();
  await room.getByTestId("council-send-back-note").fill("Say who brings what.");
  await room.getByTestId("council-send-back-go").click();
  await expect(room.getByTestId("council-plan")).toHaveCount(0);
  await expect(room.getByTestId("council-page-title")).toHaveText("Round 3: debate", {
    timeout: 30_000,
  });
  await expect(room.getByTestId("council-phase")).toHaveText("Your decision", { timeout: 30_000 });
  await room.getByTestId("council-plan-open").click();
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

test("War Room: every agent has a name, a picture and a badge, one can know you, and the project has Documents", async ({
  page,
}, info) => {
  test.skip(info.project.name === "mobile", "The War Room is not on phones.");
  const kept = `${process.env.DC_E2E_SCREENS ?? "test-results/screens"}/${info.project.name}`;
  await page.goto("/war-room");
  await expect(page.getByTestId("ember-room")).toBeVisible();
  await page.getByTestId("ember-tab-sandbox").click();

  // The agents: each is called what its program is called until it is named, and no two wear
  // the same picture.
  await page.getByTestId("room-agents-open").click();
  const sheet = page.getByTestId("room-agents");
  const engines = ["claude-code", "codex", "ollama"];
  await expect(sheet.getByTestId("room-agent-name-claude-code")).toHaveValue("Claude Code");
  const worn = async () =>
    Promise.all(
      engines.map((e) =>
        sheet.getByTestId(`room-agent-picture-${e}`).locator("img").getAttribute("src"),
      ),
    );
  expect(new Set(await worn()).size).toBe(3);
  await sheet.getByTestId("room-agent-name-claude-code").fill("Ash");
  await sheet.getByTestId("room-agent-name-claude-code").press("Enter");
  // A name another agent has is refused, in words, beside the field.
  await sheet.getByTestId("room-agent-name-codex").fill("ash");
  await sheet.getByTestId("room-agent-name-codex").press("Enter");
  await expect(sheet.getByTestId("room-agent-codex").getByRole("alert")).toHaveText(
    "Two agents cannot both be called ash.",
  );
  await sheet.getByTestId("room-agent-name-codex").fill("Cinder");
  await sheet.getByTestId("room-agent-name-codex").press("Enter");
  await expect(sheet.getByTestId("room-agent-codex").getByRole("alert")).toHaveCount(0);
  // A picture another agent wears cannot be taken.
  const mine = await sheet
    .getByTestId("room-agent-picture-claude-code")
    .locator("img")
    .getAttribute("src");
  await sheet.getByTestId("room-agent-picture-codex").click();
  const grid = sheet.getByTestId("room-agent-picture-codex-grid");
  const ashWears = /ember-([a-z-]+)\./.exec(mine ?? "")![1]!;
  await expect(grid.locator(`[data-picture=${ashWears}]`)).toBeDisabled();
  await expect(grid.locator(`[data-picture=${ashWears}]`)).toHaveAttribute("title", "Worn by Ash");
  await grid.locator("[data-picture=messenger]").click();
  await expect(sheet.getByTestId("room-agent-picture-codex").locator("img")).toHaveAttribute(
    "src",
    "/brand/ember-messenger.png",
  );
  expect(new Set(await worn()).size).toBe(3);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${kept}/war-room-agents.png` });
  await sheet.getByTestId("room-agents-done").click();

  // Ash carries on from a past chat, and that chat is the one that knows the owner.
  await page.getByTestId("resume-past-chat").click();
  const picker = page.getByTestId("past-chats");
  await picker.getByTestId("past-chats-knows").check();
  await picker.getByTestId("past-chat").filter({ hasText: "Plan a vegetable garden" }).click();
  const convo = page.getByTestId("ember-convo");
  await expect(convo).toContainText(
    'Your next message to Ash continues from a copy of "Plan a vegetable garden". The original chat stays as it is.',
  );
  await expect(convo).toContainText(
    "Ash is the one that knows you in this project. The other agents are told to ask it about you.",
  );
  await page.getByTestId("ember-input").fill("What should I plant first?");
  await page.getByTestId("ember-send").click();
  await expect(convo).toContainText("Heard you: What should I plant first?");
  // Who wrote it is on the message: the agent's picture, its name, what it runs on, and the mark.
  const head = convo.getByTestId("room-message-head").last();
  await expect(head.getByTestId("room-message-name")).toHaveText("Ash");
  await expect(head.getByTestId("agent-badge")).toHaveText("Runs on Claude Code");
  await expect(head.getByTestId("agent-knows-you")).toHaveText("Knows you");
  await expect(convo.getByTestId("message-picture-ai").last().locator("img")).toHaveAttribute(
    "src",
    mine!,
  );

  // The project's Documents: picked or dropped in, listed, and removable.
  // They sit folded in the right column, beside the project's files, until they are wanted.
  const sample = sampleDocuments();
  const fold = page.getByTestId("documents-fold");
  await expect(fold.getByTestId("documents-fold-count")).toContainText("none yet");
  await fold.locator("summary").click();
  const docs = page.getByTestId("documents-section");
  await expect(docs).toBeVisible();
  await expect(docs).toContainText("Every agent in this room can read these at any time.");
  await docs.getByTestId("documents-file-input").setInputFiles([sample.note]);
  await expect(docs.getByTestId("documents-row")).toHaveCount(1);
  await docs.getByTestId("documents-folder-input").setInputFiles(sample.folder);
  await expect(docs.getByTestId("documents-row")).toHaveCount(3);
  await expect(
    docs.locator("[data-testid=documents-row][data-path='Market stall/opening-hours.md']"),
  ).toHaveCount(1);
  await expect(fold.getByTestId("documents-fold-count")).toHaveText("3 for every agent here");
  // Every agent here can open files, so nothing is marked as unreadable.
  await expect(docs.getByTestId("documents-chat-note")).toHaveCount(0);
  // Hearth's copies are in the project folder for the agents, and the next turn says so.
  const files = await page.request.get("/api/engine/projects/sandbox/files", {
    headers: { "X-Ember-Client": "hearth" },
  });
  expect(JSON.stringify(await files.json())).toContain("Documents/stall-notes.txt");
  await docs.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${kept}/war-room-chat-and-documents.png` });
  await docs
    .locator("[data-testid=documents-row][data-path='stall-notes.txt']")
    .getByTestId("documents-remove")
    .click();
  await expect(docs.getByTestId("documents-row")).toHaveCount(2);

  // The mark can be taken away again, from the agents' own sheet.
  await page.getByTestId("room-agents-open").click();
  await page.getByTestId("room-agent-knows-claude-code").click();
  await expect(page.getByTestId("room-agent-knows-claude-code")).toHaveCount(0);
  await page.getByTestId("room-agents-done").click();
  await expect(convo.getByTestId("agent-knows-you")).toHaveCount(0);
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
  // A phone has its own test below: a team, and no War Room project.
  if (phone) return;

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

  // A team: the seat pickers open, one of each to begin with, with room for two more.
  await dialog.getByTestId("start-agents-team").click();
  await expect(dialog.getByTestId("start-agents-team")).toHaveAttribute("aria-checked", "true");
  const seats = dialog.getByTestId("team-seats");
  await expect(seats).toBeVisible();
  for (const kind of ["claude-code", "claude", "codex", "chatgpt"])
    await expect(seats.getByTestId(`team-count-${kind}`)).toHaveText("1");
  await expect(seats.getByTestId("team-status")).toContainText("4 of 6 seats.");
  await expect(seats.getByTestId("team-more-claude-code")).toBeEnabled();
  await expect(dialog.getByTestId("start-submit")).toHaveText("Start with a team");
  // A team works on the PC Hearth runs on: there is no PC to choose.
  await expect(dialog.getByTestId("start-pc")).toHaveCount(0);
  await shot("start-team-2-steppers");

  // Six is the most (12-25). A seventh is not added, and pressing the plus says why in words.
  await seats.getByTestId("team-more-claude-code").click();
  await seats.getByTestId("team-more-claude").click();
  await expect(seats.getByTestId("team-status")).toContainText(
    "6 of 6 seats. Take one away to add another.",
  );
  await expect(seats.getByTestId("team-full")).toHaveCount(0);
  await seats.getByTestId("team-more-codex").click({ force: true });
  await expect(seats.getByTestId("team-full")).toHaveText(
    "A team has at most 6 agents. Take one away to add another.",
  );
  await expect(seats.getByTestId("team-count-codex")).toHaveText("1");
  await expect(seats.getByTestId("team-chats").locator("> li")).toHaveCount(6);
  await shot("start-team-2b-six-is-the-most");
  // Taking one away clears the notice.
  await seats.getByTestId("team-less-claude-code").click();
  await expect(seats.getByTestId("team-full")).toHaveCount(0);
  await seats.getByTestId("team-less-claude").click();
  await expect(seats.getByTestId("team-status")).toContainText("4 of 6 seats.");

  // Two Claude Codes and a ChatGPT: take Claude and Codex away, add a second Claude Code.
  await seats.getByTestId("team-less-claude").click();
  await seats.getByTestId("team-less-codex").click();
  await expect(seats.getByTestId("team-status")).toContainText(
    "2 of 6 seats. A team needs at least 2.",
  );
  // Never under two: both seats left cannot be taken away.
  await expect(seats.getByTestId("team-less-claude-code")).toBeDisabled();
  await expect(seats.getByTestId("team-less-chatgpt")).toBeDisabled();
  await seats.getByTestId("team-more-claude-code").click();
  await expect(seats.getByTestId("team-count-claude-code")).toHaveText("2");
  // Two of a kind is the most.
  await expect(seats.getByTestId("team-more-claude-code")).toBeDisabled();
  await expect(seats.getByTestId("team-more-chatgpt")).toBeEnabled();
  await expect(seats.getByTestId("team-status")).toContainText("3 of 6 seats.");

  // Each seat has its own line, with a name and a picture. The seat that joined took the first
  // name and picture the seats that left gave back.
  await expect(seats.getByTestId("seat-name-claude-code")).toHaveValue("Ash");
  await expect(seats.getByTestId("seat-name-claude-code-2")).toHaveValue("Cinder");
  await expect(seats.getByTestId("seat-name-chatgpt")).toHaveValue("Kindle");
  await expect(seats.getByTestId("seat-row-claude-code-2").getByTestId("agent-badge")).toHaveText(
    "Runs on Claude Code",
  );
  await expect(seats.getByTestId("seat-row-claude")).toHaveCount(0);
  // The second Claude Code joins from a past chat, as a copy.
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
  await expect(room.getByTestId("council-seats")).toContainText("Cinder");
  // The project's description is the task, behind Task and files.
  await room.getByTestId("council-details-open").click();
  await expect(room.getByTestId("council-task-text")).toHaveText(
    "Price list, a flyer, and who brings what.",
  );
  await page.keyboard.press("Escape");
  await expect(room.getByTestId("council-task-text")).toHaveCount(0);
  const team = room.getByTestId("council-draft");
  await expect(team.getByTestId("draft-seat-claude-code-2")).toContainText(
    "Resumes “Plan a vegetable garden”. Joins as a copy; your original chat stays as it is.",
  );
  await expect(team.getByTestId("draft-seat-chatgpt")).toContainText("Talks only. No tools.");
  await expect(room.locator("[data-testid=council-message]")).toHaveCount(0);
  await shot("start-team-4-room");

  // Start: each of the three writes its own plan, under its own name. (Read here as the whole
  // conversation, so every message is on the page at once.)
  await room.getByTestId("council-view-all").click();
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
  await expect(second).toContainText("Cinder's own plan");
  await expect(second.getByTestId("council-message-name")).toHaveText("Cinder");
  await expect(second.getByTestId("agent-badge")).toHaveText("Runs on Claude Code");
  await expect(second).toContainText(
    'I remember our earlier chat: "Help me plan a small vegetable garden',
  );
  // The first Claude Code is its own agent: it has no such memory.
  await expect(
    room.locator("[data-testid=council-message][data-author=claude-code][data-kind=proposal]"),
  ).not.toContainText("I remember our earlier chat");
  // One devil's advocate a round, and a plan whose steps go to seats of this team.
  await expect(room.getByTestId("council-phase")).toHaveText("Your decision", { timeout: 30_000 });
  await expect(room.getByText("Devil's advocate").first()).toBeAttached();
  await room.getByTestId("council-plan-open").click();
  const plan = room.getByTestId("council-plan");
  await expect(plan).toContainText("Drafted by Ash.");
  await expect(plan.getByTestId("council-step")).toHaveCount(2);
  await expect(plan.getByTestId("council-step").nth(1)).toContainText("Cinder");
  await shot("start-team-5-plan");
  await page.keyboard.press("Escape");
  await expect(plan).toHaveCount(0);

  // The second seat still answers to its kind and number (as well as to its name), and only it
  // answers.
  await room.getByTestId("council-input").fill("@Claude Code 2 is that list short enough?");
  await room.getByTestId("council-send").click();
  await expect(
    room.locator("[data-testid=council-message][data-author=claude-code-2][data-kind=answer]"),
  ).toContainText("Cinder here: yes, that works.");
  await expect(room.locator("[data-testid=council-message][data-kind=answer]")).toHaveCount(1);
});

test("Start a project on a phone: a team (Council), no PC to pick, and its room fits", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "mobile", "The phone's own way to start a team.");
  // The owner's phone, held upright.
  await page.setViewportSize({ width: 390, height: 844 });
  const title = `Plan the street party ${Date.now() % 100000}`;
  const shot = async (name: string) => {
    if (!SHOTS) return;
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${SHOTS}/${name}.png` });
  };
  const fits = async () =>
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  await page.goto("/");
  await page.getByTestId("hub-start-project").click();
  const dialog = page.getByTestId("start-project");
  await expect(dialog.getByTestId("start-zone-lair")).toHaveAttribute("aria-checked", "true");
  // No War Room project on a phone (its page is for a tablet or computer), but a team is offered.
  await expect(dialog.getByTestId("start-zone-war-room")).toHaveCount(0);
  const teamCard = dialog.getByTestId("start-zone-team");
  await expect(teamCard).toContainText("A team (Council)");
  await expect(teamCard).toBeEnabled();
  await expect(dialog.getByTestId("start-engine-down")).toHaveCount(0);
  await shot("phone-start-1-choices");

  // Picking it opens the seat pickers at once: there is no "one agent" to choose on a phone.
  await teamCard.click();
  await expect(teamCard).toHaveAttribute("aria-checked", "true");
  await expect(dialog.getByTestId("start-agents")).toHaveCount(0);
  const seats = dialog.getByTestId("team-seats");
  await expect(seats).toBeVisible();
  for (const kind of ["claude-code", "claude", "codex", "chatgpt"])
    await expect(seats.getByTestId(`team-count-${kind}`)).toHaveText("1");
  // A team works on the PC Hearth runs on: there is no PC to choose.
  await expect(dialog.getByTestId("start-pc")).toHaveCount(0);
  await expect(dialog.getByTestId("start-submit")).toHaveText("Start with a team");
  // Every stepper is whole on the screen, and full-size for a thumb.
  for (const kind of ["claude-code", "claude", "codex", "chatgpt"]) {
    const more = seats.getByTestId(`team-more-${kind}`);
    await more.scrollIntoViewIfNeeded();
    const box = await more.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 390 && box.height >= 44).toBe(true);
  }
  // Claude Code and ChatGPT: take Claude and Codex away.
  await seats.getByTestId("team-less-claude").click();
  await seats.getByTestId("team-less-codex").click();
  await expect(seats.getByTestId("team-status")).toContainText("2 of 6 seats.");
  await dialog.getByTestId("start-name").fill(title);
  await dialog.getByTestId("start-about").fill("Who brings tables, and a flyer for the doors.");
  await fits();
  // Start stays in reach at the foot of the dialog, however tall the team makes it.
  await expect(dialog.getByTestId("start-submit")).toBeInViewport();
  await shot("phone-start-2-team");
  await dialog.getByTestId("start-submit").click();

  // The Council's room, not started, with both seats readable and Start in reach.
  const room = page.getByTestId("council-room");
  await expect(page).toHaveURL(/\/council\/[0-9a-f-]{36}$/);
  await expect(room).toContainText(title);
  await expect(room.getByTestId("council-phase")).toHaveText("Not started");
  const seated = room.getByTestId("council-seat");
  await expect(seated).toHaveCount(2);
  for (const box of await seated.evaluateAll((els) =>
    els.map((e) => e.getBoundingClientRect().toJSON() as DOMRect),
  ))
    expect(box.left >= 0 && box.right <= 390).toBe(true);
  await fits();
  // Before Start the team already answers, and the box says so (12-24).
  const hint = room.getByTestId("council-draft-hint");
  await expect(hint).toHaveText(
    "Ask the team anything now. Press Start the discussion when you want them to plan.",
  );
  await expect(hint).toBeInViewport();
  await room.getByTestId("council-input").fill("@Kindle can you see this before we start?");
  await room.getByTestId("council-send").click();
  await expect(
    room.locator("[data-testid=council-message][data-author=chatgpt][data-kind=answer]"),
  ).toContainText("Kindle here: yes, that works.");
  await expect(room.locator("[data-testid=council-message][data-kind=answer]")).toHaveCount(1);
  // Answering did not start it.
  await expect(room).toHaveAttribute("data-running", "false");
  await expect(room.getByTestId("council-phase")).toHaveText("Not started");
  await fits();
  const begin = room.getByTestId("council-begin");
  await begin.scrollIntoViewIfNeeded();
  await expect(begin).toBeInViewport();
  await shot("phone-start-3-room");
  // A real tap: nothing (the message box above the tab bar) sits over the button.
  await begin.click();
  // Round 1, one agent's card at a time: each agent's chip shows its own plan.
  await expect(room.getByTestId("council-page-title")).toHaveText("Round 1: each agent's own plan");
  for (const seat of ["claude-code", "chatgpt"]) {
    await room.locator(`[data-testid=council-agent-chip][data-seat=${seat}]`).click();
    await expect(
      room.locator(`[data-testid=council-message][data-author=${seat}][data-kind=proposal]`),
    ).toHaveCount(1);
  }
  await fits();
  await expect(room.getByTestId("council-input")).toBeInViewport();
  await expect(hint).toHaveCount(0);
  await shot("phone-start-4-talking");
});

test("Start a project: when the agents' side of Hearth isn't answering, it says why and checks again", async ({
  page,
}, info) => {
  const phone = info.project.name === "mobile";
  // The War Room's engine (which a Council needs too) does not answer, for now.
  await page.route("**/api/engine/health", (r) =>
    r.fulfill({ status: 503, contentType: "application/json", body: "{}" }),
  );
  await page.goto("/");
  await page.getByTestId("hub-start-project").click();
  const dialog = page.getByTestId("start-project");
  const card = dialog.getByTestId(phone ? "start-zone-team" : "start-zone-war-room");
  await expect(card).toBeDisabled();
  const why = dialog.getByTestId("start-engine-down");
  await expect(why).toContainText(
    phone ? "A team can't start right now" : "A War Room project or a team can't start right now",
  );
  await expect(why).toContainText("Hearth may be restarting, so try again in a minute.");
  await expect(why).toContainText("A project in the Lair works now.");
  // The Lair still works meanwhile.
  await expect(dialog.getByTestId("start-zone-lair")).toBeEnabled();

  // It answers again: Check again brings the card back.
  await page.unroute("**/api/engine/health");
  await why.getByTestId("start-engine-retry").click();
  await expect(card).toBeEnabled();
  await expect(why).toHaveCount(0);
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
  await expect(seats.getByTestId("team-status")).toContainText("3 of 6 seats.");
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
    (await seats.getByTestId("seat-resume-claude-code").boundingBox())!.height,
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
  await expect(seats.getByTestId("team-status")).toContainText("4 of 6 seats.");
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

// Pictures of the room for the owner to look at (a folder outside the repo), when asked for.
const COUNCIL_SHOTS = process.env.DC_E2E_COUNCIL_SHOTS;

/**
 * Nothing in the room scrolls sideways (the owner's standing rule): not the page, not the column
 * the room sits in, not anything inside the room, and nothing in it reaches past the window.
 */
async function noSideScroll(page: Page) {
  const problems = await page.evaluate(() => {
    const out: string[] = [];
    const name = (el: Element) =>
      el.getAttribute("data-testid") ?? `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 60);
    const doc = document.documentElement;
    if (doc.scrollWidth > window.innerWidth + 1)
      out.push(`the page is ${doc.scrollWidth} wide in a window of ${window.innerWidth}`);
    const room = document.querySelector("[data-testid=council-room]");
    if (!room) return ["no room on the page"];
    const within = [room, ...room.querySelectorAll("*")];
    for (let p = room.parentElement; p; p = p.parentElement) within.push(p);
    for (const el of within) {
      const x = getComputedStyle(el).overflowX;
      if ((x === "auto" || x === "scroll") && el.scrollWidth > el.clientWidth + 1)
        out.push(`${name(el)} scrolls sideways: ${el.scrollWidth} in ${el.clientWidth}`);
    }
    for (const el of room.querySelectorAll("*")) {
      // Words for a screen reader only are a pixel wide and are not laid out to be seen.
      if (el.closest(".sr-only") || !(el as HTMLElement).offsetParent) continue;
      const r = el.getBoundingClientRect();
      if (r.width && (r.right > window.innerWidth + 1 || r.left < -1))
        out.push(
          `${name(el)} reaches past the window: ${Math.round(r.left)} to ${Math.round(r.right)}`,
        );
    }
    return out.slice(0, 6);
  });
  expect(problems).toEqual([]);
}

/** How far the whole conversation is from its newest message (0 at the bottom), and a way up. */
const scroller = `(() => {
  const from = document.querySelector("[data-testid=council-transcript]");
  for (let p = from && from.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight + 1) return p;
  }
  return document.scrollingElement;
})()`;
const fromBottom = (page: Page) =>
  page.evaluate(
    `(() => { const b = ${scroller}; return b.scrollHeight - b.scrollTop - b.clientHeight; })()`,
  );
const scrollToTop = (page: Page) => page.evaluate(`(() => { ${scroller}.scrollTop = 0; })()`);

const FOUR = {
  "claude-code": { mode: "new", name: "Ash" },
  claude: { mode: "new", name: "Cinder" },
  codex: { mode: "new", name: "Rowan" },
  chatgpt: { mode: "new", name: "Kindle" },
};

test("Council room: one round at a time, a card for each agent in its own color, Read full answer, the plan and the questions behind a button, Latest, and the whole conversation", async ({
  page,
}, info) => {
  test.setTimeout(240_000);
  const phone = info.project.name === "mobile";
  const tag = phone ? "mobile" : "desktop";
  const shot = async (name: string) => {
    if (!COUNCIL_SHOTS) return;
    await page.waitForTimeout(450);
    await page.screenshot({ path: `${COUNCIL_SHOTS}/council-columns-${name}-${tag}.png` });
  };
  // His own picture, as in Settings (a made-up one-pixel picture).
  const pic = await page.request.put("/api/owner/avatar", {
    data: {
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    },
  });
  // Long answers ("Answer in detail." asks the stand-in agents for them), so a card has more to
  // say than fits and the reader has something to read.
  const made = await page.request.post("/api/council", {
    data: {
      title: `Plan the summer fair ${tag} ${Date.now() % 100000}`,
      task: "Plan a summer fair for the street. Answer in detail.",
      maxRounds: 3,
      seats: FOUR,
    },
  });
  const { id } = (await made.json()) as { id: string };
  try {
    // An old /council link: a tablet or computer opens it in the War Room's frame; a phone keeps
    // its own layout.
    await page.goto(`/council/${id}`);
    const room = page.getByTestId("council-room");
    await expect(room.getByTestId("council-phase")).toHaveText("Not started");
    if (phone) {
      await expect(page).toHaveURL(new RegExp(`/council/${id}$`));
      await expect(page).not.toHaveURL(/war-room/);
      await expect(page.getByTestId("council-war-room")).toHaveCount(0);
    } else {
      await expect(page).toHaveURL(new RegExp(`/war-room/council/${id}$`));
      await expect(page.getByTestId("council-war-room")).toBeVisible();
      await expect(page.getByTestId("council-to-war-room")).toBeVisible();
    }
    // One round at a time is how the room reads unless he chooses otherwise.
    await expect(room).toHaveAttribute("data-view", "rounds");
    await expect(room.getByTestId("council-view-rounds")).toHaveAttribute("aria-checked", "true");

    // The message box: Enter sends and Shift+Enter is a new line with a keyboard; a phone's
    // on-screen keyboard keeps Enter for a new line and sends with the button.
    const input = room.getByTestId("council-input");
    await input.click();
    await input.pressSequentially("Hello team");
    await input.press("Shift+Enter");
    await input.pressSequentially("one more line");
    await expect(input).toHaveValue("Hello team\none more line");
    if (phone) {
      await input.press("Enter");
      await expect(input).toHaveValue("Hello team\none more line\n");
      await room.getByTestId("council-send").click();
    } else {
      await input.press("Enter");
    }
    await expect(input).toHaveValue("");
    const mine = room.locator("[data-testid=council-message][data-author=owner]");
    await expect(mine).toHaveCount(1);
    // His own picture on his message, not the generic icon.
    if (pic.ok()) await expect(mine.getByTestId("council-owner-picture")).toBeVisible();
    // The same parts as the Lair's box: the paperclip (to the Council's Documents), the
    // microphone (or why it is not there yet), Send.
    await expect(room.getByTestId("council-attach")).toBeVisible();
    await expect(
      room.getByTestId("mic-button").or(room.getByTestId("mic-not-set-up")),
    ).toBeVisible();

    // Start. While they work, Stop is in reach at the foot, with where they are, and the round's
    // cards are already there, filling as the answers come.
    await room.getByTestId("council-begin").click();
    await expect(room.getByTestId("council-stop")).toBeInViewport();
    await expect(room.getByTestId("council-running")).toContainText(/Round \d of 3|Answering you/);
    await expect(room.getByTestId("council-page-title")).toContainText(/^Round \d/);
    await expect(room.getByTestId("council-card").first()).toBeVisible();
    await shot("1-round-filling");
    await expect(room.getByTestId("council-phase")).toHaveText("Your decision", {
      timeout: 60_000,
    });

    // Round 1, picked from the round picker: every page of the conversation is one click away.
    const pick = room.getByTestId("council-page-pick");
    await expect(pick.locator("option")).toHaveText([
      "Round 1 of 3",
      "Round 2 of 3",
      "Round 3 of 3",
      "The plan",
    ]);
    await pick.selectOption({ label: "Round 1 of 3" });
    const title = room.getByTestId("council-page-title");
    await expect(title).toHaveText("Round 1: each agent's own plan");
    // His own words sit once, on top of the round they led into.
    await expect(room.getByTestId("council-page-lead")).toContainText("Hello team");
    await expect(mine).toHaveCount(1);

    const cards = room.getByTestId("council-card");
    const chips = room.getByTestId("council-agent-chip");
    const cardOf = (seat: string) => room.locator(`[data-testid=council-card][data-seat=${seat}]`);
    const team = [
      ["claude-code", "Ash", "Claude Code"],
      ["claude", "Cinder", "Claude"],
      ["codex", "Rowan", "Codex"],
      ["chatgpt", "Kindle", "ChatGPT"],
    ] as const;
    /** The colors a set of cards or chips wear: one each, all different. */
    const colors = (of: typeof cards) =>
      of.evaluateAll((els) =>
        els.map((e) => getComputedStyle(e).getPropertyValue("--seat").trim()),
      );
    if (phone) {
      // A phone: one card at a time, under a wrapped row of the agents' chips in their own
      // colors, with Previous agent and Next agent.
      await expect(cards).toHaveCount(1);
      await expect(chips).toHaveCount(4);
      expect(new Set(await colors(chips)).size).toBe(4);
      for (const [seat, name, runsOn] of team) {
        await room.locator(`[data-testid=council-agent-chip][data-seat=${seat}]`).click();
        await expect(cardOf(seat).getByTestId("council-card-name")).toHaveText(name);
        await expect(cardOf(seat).getByTestId("agent-badge")).toHaveText(`Runs on ${runsOn}`);
        await expect(cardOf(seat)).toContainText(`${name}'s own plan:`);
      }
      // Going round the table with the buttons, and back to the first at the end.
      await room.locator("[data-testid=council-agent-chip][data-seat=claude-code]").click();
      for (const seat of ["claude", "codex", "chatgpt", "claude-code"]) {
        await room.getByTestId("council-agent-next").click();
        await expect(cards).toHaveAttribute("data-seat", seat);
      }
      await room.getByTestId("council-agent-prev").click();
      await expect(cards).toHaveAttribute("data-seat", "chatgpt");
      // A swipe does the same as the buttons.
      await room.locator(".council-single").evaluate((el) => {
        const fire = (type: string, x: number) => {
          const t = new Touch({ identifier: 1, target: el, clientX: x, clientY: 320 });
          el.dispatchEvent(
            new TouchEvent(type, {
              touches: type === "touchend" ? [] : [t],
              changedTouches: [t],
              bubbles: true,
            }),
          );
        };
        fire("touchstart", 320);
        fire("touchend", 90);
      });
      await expect(cards).toHaveAttribute("data-seat", "claude-code");
      // An answer he has not opened yet is marked on its chip. Every one is open now.
      await expect(room.locator("[data-testid=council-agent-chip][data-unread=true]")).toHaveCount(
        0,
      );
    } else {
      // A computer: the four cards side by side in one row, each agent in its own place and its
      // own color, with its picture, its name and what it runs on.
      await expect(cards).toHaveCount(4);
      await expect(room.getByTestId("council-cards")).toHaveAttribute("data-columns", "4");
      await expect(room.getByTestId("council-cards")).toHaveAttribute("data-rows", "1");
      expect(
        new Set(
          await cards.evaluateAll((els) =>
            els.map((e) => Math.round(e.getBoundingClientRect().top)),
          ),
        ).size,
      ).toBe(1);
      expect(await cards.evaluateAll((els) => els.map((e) => e.getAttribute("data-seat")))).toEqual(
        team.map(([seat]) => seat),
      );
      expect(new Set(await colors(cards)).size).toBe(4);
      const faces = new Set<string>();
      for (const [seat, name, runsOn] of team) {
        await expect(cardOf(seat).getByTestId("council-card-name")).toHaveText(name);
        await expect(cardOf(seat).getByTestId("agent-badge")).toHaveText(`Runs on ${runsOn}`);
        await expect(cardOf(seat)).toHaveAttribute("data-state", "answered");
        await expect(cardOf(seat)).toContainText(`${name}'s own plan:`);
        faces.add((await cardOf(seat).locator("img").first().getAttribute("src")) ?? "");
      }
      expect(faces.size).toBe(4);
      // The whole round is on the screen at once: nothing to scroll for.
      for (const [seat] of team) await expect(cardOf(seat)).toBeInViewport({ ratio: 0.99 });
      await expect(input).toBeInViewport();
    }
    await noSideScroll(page);
    await shot("2-round-1");

    // A long answer shows its first lines; Read full answer opens the whole of it, with the
    // other agents one press away.
    const ash = cardOf("claude-code");
    await expect(ash).toHaveAttribute("data-more", "true");
    await expect(ash).toHaveAttribute("data-fit", "clip");
    // An agent's name inside what was said wears that agent's color.
    await expect(ash.getByTestId("council-mention").first()).toHaveText("Ash");
    await ash.getByTestId("council-read-full").click();
    await expect(cards).toHaveCount(1);
    await expect(ash).toHaveAttribute("data-fit", "open");
    await expect(ash).toContainText("What Ash is least sure of");
    await expect(chips).toHaveCount(4);
    await shot("3-read-full-answer");
    await room.getByTestId("council-agent-next").click();
    await expect(cards).toHaveAttribute("data-seat", "claude");
    await expect(cards).toHaveAttribute("data-fit", "open");
    await expect(cards).toContainText("What Cinder is least sure of");
    if (!phone) {
      // The arrow keys go between agents while an answer is open, and Escape goes back.
      await page.keyboard.press("ArrowRight");
      await expect(cards).toHaveAttribute("data-seat", "codex");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowLeft");
      await expect(cards).toHaveAttribute("data-seat", "claude-code");
      await page.keyboard.press("Escape");
      await expect(cards).toHaveCount(4);
      await cardOf("claude-code").getByTestId("council-read-full").click();
    } else {
      await room.getByTestId("council-agent-prev").click();
    }
    await expect(cards).toHaveAttribute("data-seat", "claude-code");

    // Questions: each one in an answer can be answered by itself, and the reply quotes it.
    const question = ash.getByTestId("council-answer").first();
    await expect(question).toContainText("How many people are coming?");
    await question.click();
    const replying = room.getByTestId("council-replying");
    await expect(replying).toContainText("Answering");
    await expect(replying.getByTestId("council-replying-quote")).toHaveText(
      "How many people are coming?",
    );
    await expect(input).toBeFocused();
    await input.fill("About forty.");
    await room.getByTestId("council-send").click();
    // The room goes to what he just said: his words on top with what they answer, and under them
    // the one who asked, nobody else.
    await expect(title).toHaveText("Your message, and the answers");
    const reply = room.getByTestId("council-page-lead").locator("[data-author=owner]");
    await expect(reply.getByTestId("council-reply-quote")).toContainText(
      "How many people are coming?",
    );
    await expect(
      room.locator("[data-testid=council-message][data-author=claude-code][data-kind=answer]"),
    ).toContainText("here: yes, that works.", { timeout: 20_000 });
    await expect(cards).toHaveCount(1);
    await shot("4-his-question-on-top");
    // Tapping the quote goes back to the message it answers: its round, and its agent's card.
    await reply.getByTestId("council-reply-quote").click();
    await expect(title).toHaveText("Round 1: each agent's own plan");
    await expect(ash).toBeVisible();
    // That question is ticked where it was asked.
    if (phone) await ash.getByTestId("council-card-questions").click();
    else await ash.getByTestId("council-read-full").click();
    await expect(ash.locator("[data-testid=council-question][data-answered=true]")).toContainText(
      "How many people are coming?",
    );
    // A whole message can be replied to as well, with X to let it go.
    await ash.getByTestId("council-reply").click();
    await expect(replying).toContainText("Replying to");
    await room.getByTestId("council-replying-cancel").click();
    await expect(replying).toHaveCount(0);
    await room.getByTestId("council-reader-close").click();
    await expect(ash).toHaveAttribute("data-fit", "clip");

    // Read aloud: every answer has Play, and the round has Play round, which marks the answer
    // being read and can be stopped.
    if (await ash.getByTestId("play-message").count()) {
      await room.getByTestId("council-play-round").click();
      await expect(room.getByTestId("council-player")).toContainText("Reading Round 1 of 3");
      await shot("5-play-round");
      await room.getByTestId("council-player-stop").click();
      await expect(room.getByTestId("council-player")).toHaveCount(0);
    }

    // Moving between rounds by buttons: Next, Previous, Latest. The arrow keys do the same.
    await room.getByTestId("council-page-next").click();
    await expect(title).toHaveText("Round 2: debate");
    // One devil's advocate a round, marked on its card.
    if (!phone) await expect(room.getByText("Devil's advocate")).toHaveCount(1);
    await shot("6-round-2");
    await room.getByTestId("council-page-prev").click();
    await expect(title).toHaveText("Round 1: each agent's own plan");
    await expect(room.getByTestId("council-page-prev")).toBeDisabled();
    if (!phone) {
      await title.click();
      await page.keyboard.press("ArrowRight");
      await expect(title).toHaveText("Round 2: debate");
      await page.keyboard.press("ArrowRight");
      await expect(title).toHaveText("Round 3: debate");
      await page.keyboard.press("ArrowLeft");
      await expect(title).toHaveText("Round 2: debate");
      // Typing in the message box is typing: the arrows stay in the box.
      await input.fill("ab");
      await input.press("ArrowLeft");
      await expect(title).toHaveText("Round 2: debate");
      await input.fill("");
    } else {
      await room.getByTestId("council-page-next").click();
      await expect(title).toHaveText("Round 2: debate");
    }
    const latest = room.getByTestId("council-latest");
    await expect(latest).toBeEnabled();
    await expect(latest).not.toHaveAttribute("data-fresh", "true");
    // Something new while he reads an older round: nothing moves, and Latest lights up.
    await page.request.post(`/api/council/${id}/message`, {
      data: { text: "@Kindle has the far end of the street been asked?" },
    });
    await expect(latest).toHaveAttribute("data-fresh", "true", { timeout: 20_000 });
    await expect(title).toHaveText("Round 2: debate");
    await shot("7-latest-lit");
    await latest.focus();
    await page.keyboard.press("Enter");
    await expect(title).toHaveText("Your message, and the answers");
    await expect(room.getByTestId("council-page-lead")).toContainText(
      "has the far end of the street been asked?",
    );
    await expect(latest).not.toHaveAttribute("data-fresh", "true");
    await expect(latest).toBeDisabled();
    await expect(room.getByTestId("council-page-next")).toBeDisabled();
    await expect(cardOf("chatgpt")).toContainText("Kindle here: yes, that works.", {
      timeout: 20_000,
    });

    // The questions waiting for him: a button with a small count, and the list behind it.
    await expect(room.getByTestId("council-questions-count")).toHaveText("7");
    await expect(room.getByTestId("council-questions-sheet")).toHaveCount(0);
    await room.getByTestId("council-questions-open").click();
    const asked = room.getByTestId("council-questions-sheet");
    await expect(asked.getByTestId("council-questions-waiting").locator("> li")).toHaveCount(7);
    await expect(asked.locator("[data-testid=council-question][data-answered=true]")).toHaveCount(
      1,
    );
    await shot("8-questions");
    await asked.getByTestId("council-answer").first().click();
    await expect(asked).toHaveCount(0);
    await expect(replying).toContainText("Answering");
    await expect(input).toBeFocused();
    await room.getByTestId("council-replying-cancel").click();

    // The plan: one line in the room with a small count, never spread out in the reading area.
    const plan = room.getByTestId("council-plan");
    await expect(plan).toHaveCount(0);
    await expect(room.getByTestId("council-plan-line")).toHaveText(
      "Plan: 2 steps, ready for your approval",
    );
    await expect(room.getByTestId("council-plan-count")).toHaveText("2");
    await shot("9-plan-one-line");
    await room.getByTestId("council-plan-open").click();
    await expect(plan).toBeVisible();
    // Each step is approved, skipped or changed by itself.
    const steps = plan.getByTestId("council-step");
    await expect(steps).toHaveCount(2);
    await expect(plan.getByTestId("council-approve")).toHaveText("Approve all 2 steps");
    await expect(plan.getByTestId("council-plan-help")).toContainText(
      "Start the work on the steps you kept, one at a time.",
    );
    await expect(plan.getByTestId("council-plan-help")).toContainText(
      "The agents discuss once more with your note and bring a new plan.",
    );
    await steps.nth(1).getByTestId("council-step-skip").click();
    await expect(steps.nth(1).getByTestId("council-step-skipped")).toHaveText(
      "Skipped by you. It will not be done.",
    );
    await expect(plan.getByTestId("council-approve")).toHaveText("Approve 1 step");
    await steps.first().getByTestId("council-step-change").click();
    await steps
      .first()
      .getByTestId("council-step-change-text")
      .fill("Write the fair plan to plan.md");
    await shot("10-plan-open");
    await plan.getByTestId("council-approve").click();
    // Decided: the plan is put away, and the room shows the work.
    await expect(plan).toHaveCount(0);
    await expect(room.getByTestId("council-phase")).toHaveText("Done", { timeout: 45_000 });
    await expect(room.getByTestId("council-plan-line")).toHaveText("Plan: 2 steps, all done");
    await expect(room.getByTestId("council-plan-count")).toHaveCount(0);
    await expect(title).toContainText("Step 1: Write the fair plan to plan.md");
    await room.getByTestId("council-plan-open").click();
    const done = plan.getByTestId("council-step");
    await expect(done.first()).toHaveAttribute("data-status", "done");
    await expect(done.first()).toContainText("Write the fair plan to plan.md");
    await expect(done.nth(1)).toHaveAttribute("data-status", "skipped");
    await expect(done.nth(1).getByTestId("council-step-skipped")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(plan).toHaveCount(0);

    // The whole conversation, for anyone who would rather scroll: it opens at the newest message.
    await room.getByTestId("council-view-all").click();
    await expect(room).toHaveAttribute("data-view", "all");
    await expect.poll(() => fromBottom(page)).toBeLessThan(4);
    await expect(room.locator("[data-testid=council-message]").last()).toBeInViewport();
    await expect(room).toContainText("You approved 1 of 2 steps and skipped 1.");
    await expect(room.getByTestId("council-copy-all")).toHaveText("Copy all");
    await expect(room.getByTestId("council-jump-latest")).toHaveCount(0);
    // At the bottom of a long conversation the bar is still in sight (12-25: pinned at the top):
    // the plan, the questions, Copy all and the switch back to rounds.
    await expect(room.getByTestId("council-toolbar")).toBeInViewport();
    await expect(room.getByTestId("council-view-rounds")).toBeInViewport();
    await expect(room.getByTestId("council-copy-all")).toBeInViewport();
    await noSideScroll(page);
    await shot("11-whole-conversation");
    // Scrolled up, Latest is there, and takes him back down. The keyboard reaches it.
    await scrollToTop(page);
    const jump = room.getByTestId("council-jump-latest");
    await expect(jump).toBeVisible();
    await expect(jump).toBeInViewport();
    await expect(jump).toHaveText("Latest");
    await shot("12-jump-to-latest");
    // While he reads further up, a new message does not move the page: Latest counts it.
    await page.request.post(`/api/council/${id}/message`, { data: { text: "@Ash thank you." } });
    await expect(jump).toContainText(/Latest: \d new message/, { timeout: 20_000 });
    expect(await fromBottom(page)).toBeGreaterThan(300);
    await jump.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => fromBottom(page)).toBeLessThan(4);
    await expect(jump).toHaveCount(0);
    // It opens at the newest message every time, and remembers how he likes to read.
    await page.reload();
    await expect(room).toHaveAttribute("data-view", "all");
    await expect(room.locator("[data-testid=council-message]").first()).toBeAttached();
    await expect.poll(() => fromBottom(page)).toBeLessThan(4);
    // Back to one round at a time: the newest page.
    await room.getByTestId("council-view-rounds").click();
    await expect(room).toHaveAttribute("data-view", "rounds");
    await expect(room.getByTestId("council-latest")).toBeDisabled();
    await expect(title).toHaveText("Your message, and the answers");

    // Nothing scrolls sideways at a phone's width, a tablet's, or a computer's, in either way of
    // reading. (A narrow window gets the phone's layout; a tablet held upright seats four agents
    // two and two.)
    const sizes = phone
      ? [{ width: 390, height: 844 }]
      : [
          { width: 1440, height: 900 },
          { width: 768, height: 1024 },
          { width: 390, height: 844 },
        ];
    for (const size of sizes) {
      await page.setViewportSize(size);
      await expect(room).toBeVisible();
      await room.getByTestId("council-page-pick").selectOption({ label: "Round 1 of 3" });
      await expect(title).toHaveText("Round 1: each agent's own plan");
      if (size.width === 768) {
        await expect(room.getByTestId("council-cards")).toHaveAttribute("data-columns", "2");
        await expect(room.getByTestId("council-cards")).toHaveAttribute("data-rows", "2");
        await expect(cards).toHaveCount(4);
      }
      if (size.width === 390) await expect(chips).toHaveCount(4);
      await noSideScroll(page);
      if (size.width !== 1440)
        await page.screenshot({
          path: COUNCIL_SHOTS
            ? `${COUNCIL_SHOTS}/council-columns-13-width-${size.width}-${tag}.png`
            : `test-results/screens/${info.project.name}/council-width-${size.width}.png`,
        });
      await room.getByTestId("council-view-all").click();
      await expect.poll(() => fromBottom(page)).toBeLessThan(4);
      await noSideScroll(page);
      await room.getByTestId("council-view-rounds").click();
    }
  } finally {
    await page.request.delete("/api/owner/avatar");
  }
});

test("Council room with six agents: three cards across and two down, six colors, and a phone's wrapped chips", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const phone = info.project.name === "mobile";
  const tag = phone ? "mobile" : "desktop";
  const shot = async (name: string) => {
    if (!COUNCIL_SHOTS) return;
    await page.waitForTimeout(450);
    await page.screenshot({ path: `${COUNCIL_SHOTS}/council-columns-${name}-${tag}.png` });
  };
  const made = await page.request.post("/api/council", {
    data: {
      title: `Open a market stall ${tag} ${Date.now() % 100000}`,
      task: "Plan a market stall for Saturdays. Answer in detail.",
      maxRounds: 2,
      team: { "claude-code": 2, claude: 2, codex: 1, chatgpt: 1 },
      seats: {
        "claude-code": { mode: "new", name: "Ash" },
        "claude-code-2": { mode: "new", name: "Blaze" },
        claude: { mode: "new", name: "Cinder" },
        "claude-2": { mode: "new", name: "Wick" },
        codex: { mode: "new", name: "Rowan" },
        chatgpt: { mode: "new", name: "Kindle" },
      },
    },
  });
  expect(made.ok()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  // A seventh seat is refused by Hearth itself, in the same plain words as the pickers.
  const seven = await page.request.post("/api/council", {
    data: {
      title: "Too many",
      task: "Seven is one too many.",
      team: { "claude-code": 2, claude: 2, codex: 2, chatgpt: 1 },
    },
  });
  expect(seven.ok()).toBe(false);
  expect(await seven.text()).toContain(
    "A team has at most 6 agents. Take one away to add another.",
  );

  await page.goto(`/council/${id}`);
  const room = page.getByTestId("council-room");
  const seats = ["claude-code", "claude-code-2", "claude", "claude-2", "codex", "chatgpt"];
  const names = ["Ash", "Blaze", "Cinder", "Wick", "Rowan", "Kindle"];
  await expect(room.getByTestId("council-seat")).toHaveCount(6);
  for (const name of names) await expect(room.getByTestId("council-seats")).toContainText(name);
  await noSideScroll(page);
  await room.getByTestId("council-begin").click();
  await expect(room.getByTestId("council-phase")).toHaveText("Your decision", { timeout: 90_000 });
  await room.getByTestId("council-page-pick").selectOption({ label: "Round 1 of 2" });
  await expect(room.getByTestId("council-page-title")).toHaveText("Round 1: each agent's own plan");
  const cards = room.getByTestId("council-card");
  const chips = room.getByTestId("council-agent-chip");
  const colors = (of: typeof cards) =>
    of.evaluateAll((els) => els.map((e) => getComputedStyle(e).getPropertyValue("--seat").trim()));
  if (phone) {
    // Six chips, wrapped onto more than one line, each whole on the screen, each its own color.
    await expect(chips).toHaveCount(6);
    await expect(cards).toHaveCount(1);
    expect(new Set(await colors(chips)).size).toBe(6);
    const boxes = await chips.evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return { top: Math.round(r.top), left: r.left, right: r.right, height: r.height };
      }),
    );
    const width = page.viewportSize()!.width;
    expect(new Set(boxes.map((b) => b.top)).size).toBeGreaterThan(1);
    for (const b of boxes) {
      expect(b.left >= 0 && b.right <= width).toBe(true);
      expect(b.height).toBeGreaterThanOrEqual(44);
    }
    // Next agent goes round all six and comes back to the first.
    for (const seat of [...seats.slice(1), seats[0]!]) {
      await room.getByTestId("council-agent-next").click();
      await expect(cards).toHaveAttribute("data-seat", seat);
    }
    await noSideScroll(page);
    await shot("20-six-agents");
    await cards.getByTestId("council-read-full").click();
    await expect(cards).toHaveAttribute("data-fit", "open");
    await expect(cards).toContainText("What Ash is least sure of");
    await noSideScroll(page);
    await shot("21-six-agents-full-answer");
    await page.setViewportSize({ width: 390, height: 844 });
    await noSideScroll(page);
  } else {
    // Six cards: three across and two down, every agent in its own place and its own color.
    await expect(cards).toHaveCount(6);
    await expect(room.getByTestId("council-cards")).toHaveAttribute("data-columns", "3");
    await expect(room.getByTestId("council-cards")).toHaveAttribute("data-rows", "2");
    expect(await cards.evaluateAll((els) => els.map((e) => e.getAttribute("data-seat")))).toEqual(
      seats,
    );
    expect(new Set(await colors(cards)).size).toBe(6);
    const tops = await cards.evaluateAll((els) =>
      els.map((e) => Math.round(e.getBoundingClientRect().top)),
    );
    expect(new Set(tops).size).toBe(2);
    expect(new Set(tops.slice(0, 3)).size).toBe(1);
    for (const [i, name] of names.entries())
      await expect(cards.nth(i).getByTestId("council-card-name")).toHaveText(name);
    await noSideScroll(page);
    await shot("20-six-agents");
    // Read full answer, then round the table with Next agent.
    await cards.first().getByTestId("council-read-full").click();
    await expect(cards).toHaveCount(1);
    await expect(chips).toHaveCount(6);
    await room.getByTestId("council-agent-next").click();
    await expect(cards).toHaveAttribute("data-seat", "claude-code-2");
    await expect(cards).toContainText("What Blaze is least sure of");
    await noSideScroll(page);
    await shot("21-six-agents-full-answer");
    await room.getByTestId("council-reader-close").click();
    // A tablet held upright still seats them three across, with nothing to scroll sideways.
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(room.getByTestId("council-cards")).toHaveAttribute("data-columns", "3");
    await expect(cards).toHaveCount(6);
    await noSideScroll(page);
    await shot("22-six-agents-tablet");
  }
});
