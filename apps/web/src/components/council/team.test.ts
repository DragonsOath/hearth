import { describe, expect, it } from "vitest";
import { COUNCIL_DEFAULT_TEAM, teamSeats, type PastChat } from "@dragon-control/core";
import {
  councilFromProject,
  councilHomeRank,
  newTeamDraft,
  seatChoices,
  setSeatChat,
  startProblem,
  stepDraft,
  stepHint,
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
    expect(seatChoices(d)).toEqual({
      "claude-code": { mode: "new" },
      claude: { mode: "new" },
      codex: { mode: "new" },
      chatgpt: { mode: "new" },
    });
    // A fresh draft each time: one form's choices never leak into the next.
    d.team.codex = 0;
    expect(newTeamDraft().team.codex).toBe(1);
  });

  it("stop at two of a kind and at four seats, and say why", () => {
    const full = newTeamDraft();
    // Four of four: a plus does nothing until a seat is given up.
    expect(press(full, ["claude-code", 1]).team).toEqual(COUNCIL_DEFAULT_TEAM);
    expect(stepHint(full.team, "claude-code", 1)).toBe("The team is full at 4");
    expect(teamStatus(full.team)).toBe("4 of 4 seats. Take one away to add another.");

    const two = press(full, ["chatgpt", -1], ["claude-code", 1]);
    expect(two.team).toEqual({ "claude-code": 2, claude: 1, codex: 1, chatgpt: 0 });
    expect(teamSeats(two.team)).toEqual(["claude-code", "claude-code-2", "claude", "codex"]);
    expect(teamNames(two.team)).toBe("Claude Code, Claude Code 2, Claude and Codex");
    // A third of one kind is never possible, even with a seat free.
    const room = press(two, ["codex", -1]);
    expect(press(room, ["claude-code", 1]).team["claude-code"]).toBe(2);
    expect(stepHint(room.team, "claude-code", 1)).toBe("Two Claude Code seats is the most");
    expect(stepHint(room.team, "codex", 1)).toBe("One more Codex");
    expect(teamStatus(room.team)).toBe("3 of 4 seats.");
  });

  it("never go under two seats, or under none of a kind", () => {
    const pair = press(newTeamDraft(), ["codex", -1], ["chatgpt", -1]);
    expect(pair.team).toEqual({ "claude-code": 1, claude: 1, codex: 0, chatgpt: 0 });
    expect(press(pair, ["claude", -1]).team).toEqual(pair.team);
    expect(press(pair, ["codex", -1]).team).toEqual(pair.team);
    expect(stepHint(pair.team, "claude", -1)).toBe("A team needs at least 2");
    expect(stepHint(pair.team, "codex", -1)).toBe("No Codex in the team");
    expect(stepHint(newTeamDraft().team, "claude", -1)).toBe("One fewer Claude");
    expect(teamStatus(pair.team)).toBe("2 of 4 seats. A team needs at least 2.");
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
    expect(seatChoices(setSeatChat(d, "codex")).codex).toEqual({ mode: "new" });
  });

  it("two seats of a kind each keep their own choice", () => {
    let d = press(newTeamDraft(), ["chatgpt", -1], ["claude", 1]);
    d = setSeatChat(d, "claude-2", chat("c-2", "Bake sale flyer"));
    expect(seatChoices(d)).toEqual({
      "claude-code": { mode: "new" },
      claude: { mode: "new" },
      "claude-2": { mode: "resume", session: "c-2" },
      codex: { mode: "new" },
    });
  });

  it("a seat that leaves the team takes its past chat with it", () => {
    let d = press(newTeamDraft(), ["chatgpt", -1], ["claude", 1]);
    d = setSeatChat(d, "claude", chat("c-1", "Plan a garden"));
    d = setSeatChat(d, "claude-2", chat("c-2", "Bake sale flyer"));
    // The second Claude goes: only its chat goes with it.
    const one = stepDraft(d, "claude", -1);
    expect(Object.keys(one.chats)).toEqual(["claude"]);
    // And it does not come back when a second Claude is added again.
    expect(seatChoices(stepDraft(one, "claude", 1))["claude-2"]).toEqual({ mode: "new" });
    // A step that is refused (the team is full) loses nothing.
    const full = stepDraft(d, "codex", 1);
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
      seats: {
        "claude-code": { mode: "new" },
        "claude-code-2": { mode: "new" },
        codex: { mode: "new" },
        chatgpt: { mode: "new" },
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
    };
    expect(startProblem({ name: "Garden", agents: "team", draft: one })).toBe(
      "A team needs at least 2 agents.",
    );
    // One agent is a plain War Room project: the team's rules do not apply to it.
    expect(startProblem({ name: "Garden", agents: "one", draft: one })).toBeNull();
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
