import { describe, expect, it } from "vitest";
import {
  COUNCIL_DEFAULT_TEAM,
  councilProfiles,
  teamSeats,
  type PastChat,
} from "@dragon-control/core";
import {
  addRefusal,
  councilFromProject,
  councilHomeRank,
  draftProblem,
  draftSeats,
  newTeamDraft,
  seatChoices,
  seatNameProblem,
  setKnows,
  setSeatChat,
  setSeatName,
  setSeatPicture,
  startProblem,
  startsTeam,
  stepDraft,
  stepHint,
  takenPictures,
  teamNames,
  teamStatus,
  type TeamDraft,
} from "./team";

// Choosing a team where a project is started (Home's "Start a project", the War Room's "New
// project", the Council's own page): the rules behind the steppers and what the form sends.

const chat = (id: string, title: string): PastChat => ({
  id,
  cli: "claude",
  title,
  firstMessage: title,
  folder: "/home/owner/garden",
  updatedAt: "2026-12-23T10:00:00.000Z",
});

/** Press one kind's plus or minus a few times, as the owner would. */
const press = (d: TeamDraft, ...steps: [Parameters<typeof stepDraft>[1], 1 | -1][]) =>
  steps.reduce((now, [agent, by]) => stepDraft(now, agent, by), d);

describe("the team's steppers", () => {
  it("start at one of each: four seats, every one a new chat", () => {
    const d = newTeamDraft();
    expect(d.team).toEqual(COUNCIL_DEFAULT_TEAM);
    expect(d.chats).toEqual({});
    // Each with a friendly name and a picture of its own, ready to be changed.
    expect(seatChoices(d)).toEqual({
      "claude-code": { mode: "new", name: "Ash", image: "forge" },
      claude: { mode: "new", name: "Cinder", image: "todo" },
      codex: { mode: "new", name: "Spark", image: "studio" },
      chatgpt: { mode: "new", name: "Kindle", image: "curator" },
    });
    // A fresh draft each time: one form's choices never leak into the next.
    d.team.codex = 0;
    expect(newTeamDraft().team.codex).toBe(1);
  });

  it("stop at two of a kind and at six seats, and say why", () => {
    // One of each leaves room for two more.
    const four = newTeamDraft();
    expect(stepHint(four.team, "claude-code", 1)).toBe("One more Claude Code");
    expect(teamStatus(four.team)).toBe("4 of 6 seats.");
    // Six of six: a plus does nothing until a seat is given up, and the reason is in words.
    const full = press(four, ["claude-code", 1], ["claude", 1]);
    expect(teamSeats(full.team)).toHaveLength(6);
    expect(press(full, ["codex", 1]).team).toEqual(full.team);
    expect(stepHint(full.team, "codex", 1)).toBe("The team is full at 6");
    expect(teamStatus(full.team)).toBe("6 of 6 seats. Take one away to add another.");
    expect(addRefusal(full.team, "codex")).toBe(
      "A team has at most 6 agents. Take one away to add another.",
    );
    expect(addRefusal(full.team, "claude")).toBe("Two Claude seats is the most.");
    expect(addRefusal(four.team, "codex")).toBeNull();

    const two = press(four, ["chatgpt", -1], ["claude-code", 1]);
    expect(two.team).toEqual({ "claude-code": 2, claude: 1, codex: 1, chatgpt: 0 });
    expect(teamSeats(two.team)).toEqual(["claude-code", "claude-code-2", "claude", "codex"]);
    expect(teamNames(two.team)).toBe("Claude Code, Claude Code 2, Claude and Codex");
    // A third of one kind is never possible, even with a seat free.
    const room = press(two, ["codex", -1]);
    expect(press(room, ["claude-code", 1]).team["claude-code"]).toBe(2);
    expect(stepHint(room.team, "claude-code", 1)).toBe("Two Claude Code seats is the most");
    expect(stepHint(room.team, "codex", 1)).toBe("One more Codex");
    expect(teamStatus(room.team)).toBe("3 of 6 seats.");
  });

  it("never go under two seats, or under none of a kind", () => {
    const pair = press(newTeamDraft(), ["codex", -1], ["chatgpt", -1]);
    expect(pair.team).toEqual({ "claude-code": 1, claude: 1, codex: 0, chatgpt: 0 });
    expect(press(pair, ["claude", -1]).team).toEqual(pair.team);
    expect(press(pair, ["codex", -1]).team).toEqual(pair.team);
    expect(stepHint(pair.team, "claude", -1)).toBe("A team needs at least 2");
    expect(stepHint(pair.team, "codex", -1)).toBe("No Codex in the team");
    expect(stepHint(newTeamDraft().team, "claude", -1)).toBe("One fewer Claude");
    expect(teamStatus(pair.team)).toBe("2 of 6 seats. A team needs at least 2.");
    // Two of one kind and nobody else is a team too.
    const twins = press(pair, ["claude", -1], ["claude-code", 1], ["claude", -1]);
    expect(twins.team).toEqual({ "claude-code": 2, claude: 0, codex: 0, chatgpt: 0 });
    expect(teamNames(twins.team)).toBe("Claude Code and Claude Code 2");
  });

  it("leave the draft they were given as it was", () => {
    const d = newTeamDraft();
    const next = stepDraft(d, "chatgpt", -1);
    expect(d.team.chatgpt).toBe(1);
    expect(next).not.toBe(d);
    expect(next.team).not.toBe(d.team);
  });
});

describe("a seat that joins from a past chat", () => {
  it("is sent as a copy of that chat, the others as new", () => {
    const d = setSeatChat(newTeamDraft(), "codex", chat("c-1", "Sort my seed packets"));
    expect(seatChoices(d)).toMatchObject({
      codex: { mode: "resume", session: "c-1" },
      "claude-code": { mode: "new" },
    });
    // Back to a new chat.
    expect(seatChoices(setSeatChat(d, "codex")).codex).toMatchObject({ mode: "new" });
    expect(seatChoices(setSeatChat(d, "codex")).codex).not.toHaveProperty("session");
  });

  it("two seats of a kind each keep their own choice", () => {
    let d = press(newTeamDraft(), ["chatgpt", -1], ["claude", 1]);
    d = setSeatChat(d, "claude-2", chat("c-2", "Bake sale flyer"));
    expect(seatChoices(d)).toMatchObject({
      "claude-code": { mode: "new" },
      claude: { mode: "new" },
      "claude-2": { mode: "resume", session: "c-2" },
      codex: { mode: "new" },
    });
    expect(Object.keys(seatChoices(d))).toHaveLength(4);
  });

  it("a seat that leaves the team takes its past chat with it", () => {
    let d = press(newTeamDraft(), ["chatgpt", -1], ["claude", 1]);
    d = setSeatChat(d, "claude", chat("c-1", "Plan a garden"));
    d = setSeatChat(d, "claude-2", chat("c-2", "Bake sale flyer"));
    // The second Claude goes: only its chat goes with it.
    const one = stepDraft(d, "claude", -1);
    expect(Object.keys(one.chats)).toEqual(["claude"]);
    // And it does not come back when a second Claude is added again.
    expect(seatChoices(stepDraft(one, "claude", 1))["claude-2"]).toMatchObject({ mode: "new" });
    // A step that is refused (a third Claude) loses nothing.
    const full = stepDraft(d, "claude", 1);
    expect(full.chats).toEqual(d.chats);
  });

  it("cannot be chosen for a seat that is not in the team", () => {
    const d = newTeamDraft();
    expect(setSeatChat(d, "codex-2", chat("c-9", "Nope"))).toBe(d);
  });
});

describe("what the form sends", () => {
  it("the project's name is the Council's title and its description the task", () => {
    const draft = press(newTeamDraft(), ["claude", -1], ["claude-code", 1]);
    expect(
      councilFromProject({
        name: "  Plan a garden  ",
        about: " A small vegetable garden for the back yard. ",
        draft,
        color: "green",
      }),
    ).toEqual({
      title: "Plan a garden",
      task: "A small vegetable garden for the back yard.",
      background: "",
      team: { "claude-code": 2, claude: 0, codex: 1, chatgpt: 1 },
      // The seat that left gave its name and picture back; the one that joined took them.
      seats: {
        "claude-code": { mode: "new", name: "Ash", image: "forge" },
        "claude-code-2": { mode: "new", name: "Cinder", image: "todo" },
        codex: { mode: "new", name: "Spark", image: "studio" },
        chatgpt: { mode: "new", name: "Kindle", image: "curator" },
      },
      color: "green",
      // The room opens first: nothing runs until the owner presses Start there.
      start: false,
    });
  });

  it("uses the name as the task when there is no description, and keeps a long name in bounds", () => {
    const made = councilFromProject({ name: "Plan a garden", about: "  ", draft: newTeamDraft() });
    expect(made.task).toBe("Plan a garden");
    expect(made).not.toHaveProperty("color");
    const long = councilFromProject({ name: "x".repeat(120), about: "", draft: newTeamDraft() });
    expect(long.title).toHaveLength(80);
    // The task keeps the whole name.
    expect(long.task).toHaveLength(120);
  });

  it("is held back with the reason in words: no name, or a team the rules do not allow", () => {
    const draft = newTeamDraft();
    expect(startProblem({ name: "  ", agents: "team", draft })).toBe("Give it a name.");
    expect(startProblem({ name: "Garden", agents: "team", draft })).toBeNull();
    const one: TeamDraft = {
      team: { "claude-code": 1, claude: 0, codex: 0, chatgpt: 0 },
      chats: {},
      looks: { "claude-code": { name: "Ash", image: "forge" } },
    };
    expect(startProblem({ name: "Garden", agents: "team", draft: one })).toBe(
      "A team needs at least 2 agents.",
    );
    // One agent is a plain War Room project: the team's rules do not apply to it.
    expect(startProblem({ name: "Garden", agents: "one", draft: one })).toBeNull();
  });

  it("on a phone, the War Room's card is a team: one agent in a project folder is not offered", () => {
    // A computer or tablet: the War Room asks one agent or a team, and one agent is where it starts.
    expect(startsTeam({ zone: "war-room", agents: "one", phone: false })).toBe(false);
    expect(startsTeam({ zone: "war-room", agents: "team", phone: false })).toBe(true);
    // A phone: the War Room's page is for a tablet or computer, a Council's room is not.
    expect(startsTeam({ zone: "war-room", agents: "one", phone: true })).toBe(true);
    expect(startsTeam({ zone: "war-room", agents: "team", phone: true })).toBe(true);
    // The Lair is never a team, on any screen.
    for (const phone of [false, true])
      for (const agents of ["one", "team"] as const)
        expect(startsTeam({ zone: "lair", agents, phone })).toBe(false);
  });
});

describe("every seat's name and picture", () => {
  it("a new seat gets the first name and picture nobody has, and keeps them while others change", () => {
    const d = newTeamDraft();
    expect(Object.values(d.looks).map((l) => l.name)).toEqual(["Ash", "Cinder", "Spark", "Kindle"]);
    expect(new Set(Object.values(d.looks).map((l) => l.image)).size).toBe(4);
    // ChatGPT leaves and a second Claude Code joins: it takes what was given back, and the
    // seats that stayed keep theirs.
    const next = press(d, ["chatgpt", -1], ["claude-code", 1]);
    expect(next.looks).toEqual({
      "claude-code": { name: "Ash", image: "forge" },
      "claude-code-2": { name: "Kindle", image: "curator" },
      claude: { name: "Cinder", image: "todo" },
      codex: { name: "Spark", image: "studio" },
    });
    expect(next.looks).not.toHaveProperty("chatgpt");
  });

  it("no two seats wear the same picture", () => {
    const d = newTeamDraft();
    expect(takenPictures(d, "codex")).toEqual({ forge: "Ash", todo: "Cinder", curator: "Kindle" });
    // One another seat wears is not taken; a free one is.
    expect(setSeatPicture(d, "codex", "forge")).toBe(d);
    const next = setSeatPicture(d, "codex", "messenger");
    expect(next.looks.codex).toEqual({ name: "Spark", image: "messenger" });
    // Its old picture is free for the others now.
    expect(takenPictures(next, "claude")).not.toHaveProperty("studio");
    expect(setSeatPicture(next, "claude", "studio").looks.claude!.image).toBe("studio");
    const worn = Object.values(setSeatPicture(next, "claude", "studio").looks).map((l) => l.image);
    expect(new Set(worn).size).toBe(worn.length);
  });

  it("a name is the owner's to change, and one that cannot be told apart stops the form", () => {
    let d = setSeatName(newTeamDraft(), "claude-code", "Rowan");
    expect(seatChoices(d)["claude-code"]).toMatchObject({ name: "Rowan" });
    expect(draftProblem(d)).toBeNull();
    d = setSeatName(d, "codex", "rowan");
    expect(seatNameProblem(d, "codex")).toBe("Two agents cannot both be called rowan.");
    expect(startProblem({ name: "Garden", agents: "team", draft: d })).toBe(
      "Two agents cannot both be called Rowan.",
    );
    expect(seatNameProblem(setSeatName(d, "codex", "  "), "codex")).toBe(
      "Every agent needs a name.",
    );
    expect(seatNameProblem(setSeatName(d, "codex", "You"), "codex")).toBe(
      '"You" already means someone in the room.',
    );
    // What is typed is tidied when it is sent.
    expect(seatChoices(setSeatName(d, "codex", " [Wick]: "))["codex"]).toMatchObject({
      name: "Wick",
    });
  });
});

describe("the seat that knows the owner", () => {
  it("is one seat at most, and only one that joins from a past chat", () => {
    const d = newTeamDraft();
    // A seat that starts new cannot be it.
    expect(setKnows(d, "codex")).not.toHaveProperty("knows");
    let r = setSeatChat(d, "claude", chat("c-1", "My background"));
    r = setSeatChat(r, "codex", chat("c-2", "Sort my seed packets"));
    r = setKnows(r, "claude");
    expect(r.knows).toBe("claude");
    expect(seatChoices(r).claude).toMatchObject({ mode: "resume", session: "c-1", knowsMe: true });
    expect(seatChoices(r).codex).not.toHaveProperty("knowsMe");
    // Marking another moves the mark.
    const moved = setKnows(r, "codex");
    expect(moved.knows).toBe("codex");
    expect(seatChoices(moved).claude).not.toHaveProperty("knowsMe");
    expect(councilProfiles(draftSeats(moved)).map((p) => p.knowsMe)).toEqual([
      false,
      false,
      true,
      false,
    ]);
    // Unmarked, switched back to a new chat, or gone from the team: nobody knows the owner.
    expect(setKnows(moved)).not.toHaveProperty("knows");
    expect(setSeatChat(moved, "codex")).not.toHaveProperty("knows");
    expect(stepDraft(moved, "codex", -1)).not.toHaveProperty("knows");
    // The team as its room will show it, while it is being chosen.
    expect(councilProfiles(draftSeats(r)).map((p) => [p.name, p.runsOn, p.knowsMe])).toEqual([
      ["Ash", "Claude Code", false],
      ["Cinder", "Claude", true],
      ["Spark", "Codex", false],
      ["Kindle", "ChatGPT", false],
    ]);
  });
});

describe("a Council's project among Home's cards", () => {
  it("comes first while it waits for the owner, and last once it is finished", () => {
    const at = (phase: Parameters<typeof councilHomeRank>[0]["phase"], running = false) =>
      councilHomeRank({ phase, running });
    // The plan waits for a decision, or a step is the owner's: ahead of work in progress.
    expect(at("review")).toBeLessThan(at("rounds", true));
    expect(at("doing")).toBeLessThan(at("doing", true));
    // Working now ranks with any project being worked on, whatever the phase.
    expect([at("rounds", true), at("synthesis", true), at("doing", true)]).toEqual([2, 2, 2]);
    // Not started sits with planned work; a stopped discussion with paused work.
    expect(at("draft")).toBe(3);
    expect(at("rounds")).toBe(5);
    // Finished: it gives its spot to what is live, instead of looking just started for ever.
    expect(at("done")).toBe(6);
    expect(at("done")).toBeGreaterThan(at("draft"));
  });
});
