import { describe, expect, it } from "vitest";
import {
  addressedSeats,
  agrees,
  canAddSeat,
  canRemoveSeat,
  COUNCIL_DEFAULT_SEATS,
  COUNCIL_DEFAULT_TEAM,
  COUNCIL_MAX_STEPS,
  councilLineup,
  councilSeat,
  devilsAdvocate,
  isCouncilSeatId,
  objects,
  parseOutsideActions,
  parsePlan,
  planDrafter,
  readTeam,
  seatAgent,
  stepTeam,
  teamFullReason,
  teamOf,
  teamProblem,
  teamSeats,
  teamSize,
  type CouncilSeatId,
  type CouncilTeam,
} from "./council";

const COUNCIL_SEAT_IDS = COUNCIL_DEFAULT_SEATS;

describe("the Council's rules", () => {
  it("gives every debate round one devil's advocate, rotating through the seats taking part", () => {
    const all = [...COUNCIL_SEAT_IDS];
    // Round 1 is independent: nobody argues against plans that are not written yet.
    expect(devilsAdvocate(1, all)).toBeUndefined();
    expect([2, 3, 4, 5, 6].map((r) => devilsAdvocate(r, all))).toEqual([
      "claude",
      "codex",
      "chatgpt",
      "claude-code",
      "claude",
    ]);
    // With seats sitting out, it rotates through the ones that are there.
    expect([2, 3, 4].map((r) => devilsAdvocate(r, ["claude-code", "claude"]))).toEqual([
      "claude",
      "claude-code",
      "claude",
    ]);
    expect(devilsAdvocate(2, ["claude"])).toBeUndefined();
  });

  it("rotates who drafts the plan, starting with Claude Code", () => {
    const all = [...COUNCIL_SEAT_IDS];
    expect([0, 1, 2, 3, 4].map((a) => planDrafter(a, all))).toEqual([
      "claude-code",
      "claude",
      "codex",
      "chatgpt",
      "claude-code",
    ]);
    expect(planDrafter(0, [])).toBeUndefined();
  });

  it("reads numbered steps with an owner each, and marks the ones that reach outside", () => {
    const steps = parsePlan(
      [
        "Here is the plan for the bake sale.",
        "1. [Claude Code] Write the price list to prices.md",
        "2. [Codex] Check the sums in prices.md",
        "3. **[ChatGPT]** Write the flyer text",
        "4. [You] Book the hall",
        "5. [Claude Code] OUTSIDE: Email the flyer to the school office",
        "6. Claude: Read the flyer once more",
        "7. [Nobody] This owner does not exist",
        "Why: it is short.",
      ].join("\n"),
    );
    expect(steps.map((s) => [s.n, s.owner, s.outside])).toEqual([
      [1, "claude-code", false],
      [2, "codex", false],
      [3, "chatgpt", false],
      [4, "you", false],
      [5, "claude-code", true],
      [6, "claude", false],
    ]);
    expect(steps[4]!.text).toBe("Email the flyer to the school office");
    expect(steps.every((s) => s.status === "waiting")).toBe(true);
  });

  it("caps a plan's length and ignores a reply with no steps", () => {
    const many = Array.from({ length: 30 }, (_, i) => `${i + 1}. [Codex] Step ${i + 1}`).join("\n");
    expect(parsePlan(many)).toHaveLength(COUNCIL_MAX_STEPS);
    expect(parsePlan("I think we should talk more.")).toEqual([]);
  });

  it("takes the last verdict line as the agent's verdict", () => {
    expect(agrees("Fine by me.\nVERDICT: AGREE")).toBe(true);
    expect(agrees("VERDICT: AGREE\nOn second thought.\nVERDICT: KEEP DEBATING")).toBe(false);
    expect(agrees("I agree with all of it.")).toBe(false);
  });

  it("tells an objection from no objection", () => {
    expect(objects("NO OBJECTION")).toBe(false);
    expect(objects("No objection.")).toBe(false);
    expect(objects("")).toBe(false);
    expect(objects("OBJECTION: step 2 comes before the hall is booked.")).toBe(true);
  });

  it("finds what an agent asked to do outside this computer", () => {
    const asked = parseOutsideActions(
      [
        "I wrote the email to email.txt.",
        "OUTSIDE ACTION: Email the flyer to office@school.example",
        "CONTENT: email.txt",
        "",
        "OUTSIDE ACTION: Post the flyer on the town notice board site",
        "CONTENT: Bake sale, Saturday at ten.",
        "Everything is welcome.",
      ].join("\n"),
    );
    expect(asked).toEqual([
      { what: "Email the flyer to office@school.example", content: "email.txt" },
      {
        what: "Post the flyer on the town notice board site",
        content: "Bake sale, Saturday at ten.\nEverything is welcome.",
      },
    ]);
    expect(parseOutsideActions("Done. Open prices.md.")).toEqual([]);
  });

  it("knows which agents the owner is talking to", () => {
    expect(addressedSeats("@Codex can you check the sums?")).toEqual(["codex"]);
    expect(addressedSeats("Claude, is the flyer too long?")).toEqual(["claude"]);
    expect(addressedSeats("Claude Code, where is the file?")).toEqual(["claude-code"]);
    expect(addressedSeats("ChatGPT: your turn. Codex, you too.")).toEqual(["codex", "chatgpt"]);
    expect(addressedSeats("@everyone what do you think?")).toEqual([...COUNCIL_SEAT_IDS]);
    expect(addressedSeats("I like the second plan.")).toEqual([]);
  });
});

describe("a Council's team: how many of each agent", () => {
  const team = (c: number, cl: number, x: number, g: number): CouncilTeam => ({
    "claude-code": c,
    claude: cl,
    codex: x,
    chatgpt: g,
  });

  it("starts as one of each, the four seats in speaking order", () => {
    expect(teamSeats(COUNCIL_DEFAULT_TEAM)).toEqual(["claude-code", "claude", "codex", "chatgpt"]);
    expect(teamSize(COUNCIL_DEFAULT_TEAM)).toBe(4);
    expect(teamProblem(COUNCIL_DEFAULT_TEAM)).toBeNull();
  });

  it("names a second seat of a kind with a 2, right after the first", () => {
    const seats = teamSeats(team(2, 0, 1, 1));
    expect(seats).toEqual(["claude-code", "claude-code-2", "codex", "chatgpt"]);
    expect(seats.map((id) => councilSeat(id).name)).toEqual([
      "Claude Code",
      "Claude Code 2",
      "Codex",
      "ChatGPT",
    ]);
    // A second seat is the same kind of agent: same program, same reach, same color.
    const second = councilSeat("claude-code-2");
    expect(second).toMatchObject({ agent: "claude-code", cli: "claude", kind: "doer" });
    expect(second.color).toBe(councilSeat("claude-code").color);
    expect(seatAgent("chatgpt-2")).toBe("chatgpt");
    expect(isCouncilSeatId("codex-2")).toBe(true);
    expect(isCouncilSeatId("codex-3")).toBe(false);
    expect(teamOf(seats)).toEqual(team(2, 0, 1, 1));
  });

  it("holds a team to two of a kind, six seats in all, and at least two", () => {
    expect(teamProblem(team(1, 0, 0, 0))).toBe("A team needs at least 2 agents.");
    expect(teamProblem(team(0, 0, 0, 0))).toBe("A team needs at least 2 agents.");
    // Six is the most (12-25): a seventh is refused in plain words, with the way out.
    expect(teamProblem(team(2, 2, 2, 1))).toBe(
      "A team has at most 6 agents. Take one away to add another.",
    );
    expect(teamProblem(team(2, 2, 2, 2))).toBe(teamFullReason());
    expect(teamProblem(team(2, 2, 2, 0))).toBeNull();
    expect(teamProblem(team(2, 2, 1, 0))).toBeNull();
    expect(teamProblem(team(3, 0, 0, 0))).toBe("A team has at most 2 of each agent.");
    expect(teamProblem(team(1.5, 1, 0, 0))).toBe("A team has at most 2 of each agent.");
    expect(teamProblem(team(2, 0, 0, 0))).toBeNull();
    expect(teamProblem(team(2, 2, 0, 0))).toBeNull();
    expect(teamProblem(team(0, 1, 0, 1))).toBeNull();
  });

  it("steps a count up and down only where the team stays allowed", () => {
    // Full at six: nothing more fits until one leaves.
    const six = team(2, 2, 1, 1);
    expect(teamSize(six)).toBe(6);
    expect(canAddSeat(six, "codex")).toBe(false);
    expect(stepTeam(six, "codex", 1)).toEqual(six);
    // One of each has room for two more.
    const full = { ...COUNCIL_DEFAULT_TEAM };
    expect(canAddSeat(full, "claude-code")).toBe(true);
    const three = stepTeam(full, "chatgpt", -1);
    expect(three).toEqual(team(1, 1, 1, 0));
    expect(canAddSeat(three, "claude-code")).toBe(true);
    const twoCode = stepTeam(three, "claude-code", 1);
    expect(twoCode).toEqual(team(2, 1, 1, 0));
    // Two of a kind is the most.
    expect(canAddSeat(stepTeam(twoCode, "codex", -1), "claude-code")).toBe(false);
    // Never under two seats, and never under none of a kind.
    const two = team(1, 1, 0, 0);
    expect(canRemoveSeat(two, "claude")).toBe(false);
    expect(stepTeam(two, "claude", -1)).toEqual(two);
    expect(canRemoveSeat(three, "chatgpt")).toBe(false);
    // The team handed in is never changed in place.
    expect(full).toEqual(COUNCIL_DEFAULT_TEAM);
  });

  it("reads a team from a request, and refuses anything that is not counts per agent", () => {
    expect(readTeam({ "claude-code": 2, chatgpt: 1 })).toEqual(team(2, 0, 0, 1));
    expect(readTeam({})).toEqual(team(0, 0, 0, 0));
    expect(readTeam({ gemini: 1 })).toBeNull();
    expect(readTeam({ codex: "2" })).toBeNull();
    expect(readTeam({ codex: -1 })).toBeNull();
    expect(readTeam([1, 1])).toBeNull();
    expect(readTeam("two of each")).toBeNull();
  });

  it("lists a stored Council's seats in speaking order, whatever order they were kept in", () => {
    expect(
      councilLineup({
        "chatgpt-2": { mode: "new" },
        claude: { mode: "new" },
        chatgpt: { mode: "new" },
        ...({ gemini: { mode: "new" } } as object),
      }),
    ).toEqual(["claude", "chatgpt", "chatgpt-2"]);
  });

  it("keeps the devil's advocate and the drafter rotating through every seat, doubles included", () => {
    const seats = teamSeats(team(2, 1, 0, 1));
    // Round 2 starts with the second seat, so the first drafter is not also the first critic.
    expect([2, 3, 4, 5, 6].map((r) => devilsAdvocate(r, seats))).toEqual([
      "claude-code-2",
      "claude",
      "chatgpt",
      "claude-code",
      "claude-code-2",
    ]);
    expect([0, 1, 2, 3, 4].map((a) => planDrafter(a, seats))).toEqual([
      "claude-code",
      "claude-code-2",
      "claude",
      "chatgpt",
      "claude-code",
    ]);
    // Two of one kind and nobody else: they take turns.
    const pair: CouncilSeatId[] = ["codex", "codex-2"];
    expect([2, 3, 4].map((r) => devilsAdvocate(r, pair))).toEqual(["codex-2", "codex", "codex-2"]);
    // Nobody is the devil's advocate twice before everyone has been once.
    const six = [2, 3, 4, 5].map((r) => devilsAdvocate(r, seats));
    expect(new Set(six).size).toBe(4);
  });

  it("reads a plan's steps for numbered seats, and only for seats in the team", () => {
    const seats = teamSeats(team(2, 1, 0, 1));
    const steps = parsePlan(
      [
        "1. [Claude Code 2] Write the price list",
        "2. [Claude Code] Check the sums",
        "3. Claude Code 2: Tidy the file",
        "4. [ChatGPT 2] Write the flyer",
        "5. [Codex] Run the numbers",
        "6. [claude code 1] Read it once more",
        "7. [You] Book the hall",
      ].join("\n"),
      seats,
    );
    expect(steps.map((s) => [s.n, s.owner])).toEqual([
      [1, "claude-code-2"],
      [2, "claude-code"],
      [3, "claude-code-2"],
      // There is one ChatGPT here: a step for a second one goes to it.
      [4, "chatgpt"],
      // No Codex in this team: that line is not a step. The rest are renumbered.
      [5, "claude-code"],
      [6, "you"],
    ]);
    // Without a team to check against, a numbered seat is read as written.
    expect(parsePlan("1. [Codex 2] Check it")[0]!.owner).toBe("codex-2");
  });

  it("knows which numbered seat the owner is talking to", () => {
    const seats = teamSeats(team(2, 1, 2, 0));
    expect(addressedSeats("@Claude Code 2 where is the file?", seats)).toEqual(["claude-code-2"]);
    expect(addressedSeats("@Claude Code where is the file?", seats)).toEqual(["claude-code"]);
    expect(addressedSeats("Codex 2, check the sums. Claude: read it.", seats)).toEqual([
      "claude",
      "codex-2",
    ]);
    expect(addressedSeats("@Codex and @Codex 2, both of you.", seats)).toEqual([
      "codex",
      "codex-2",
    ]);
    // Everyone means this Council's seats, not the four kinds.
    expect(addressedSeats("@everyone thoughts?", seats)).toEqual(seats);
    // Someone who is not in the team is not named, and a number with no such seat means the first.
    expect(addressedSeats("@ChatGPT what do you think?", seats)).toEqual([]);
    expect(addressedSeats("@Claude 2 are you there?", seats)).toEqual(["claude"]);
    expect(addressedSeats("@Codex 20 files is a lot", seats)).toEqual(["codex"]);
  });
});

describe("reading what agents and the owner wrote, however it is laid out", () => {
  it("reads a plan's owner with a number, a note in brackets, or marks around it", () => {
    const owners = (text: string) => parsePlan(text).map((s) => [s.owner, s.text, s.outside]);
    expect(owners("1. [Codex 2] Check it")).toEqual([["codex-2", "Check it", false]]);
    expect(owners("1. [Codex #2] Check it")).toEqual([["codex-2", "Check it", false]]);
    expect(owners("1. [codex1]: Check it")).toEqual([["codex", "Check it", false]]);
    expect(owners("1) [Claude Code (the one that works)] - Write it")).toEqual([
      ["claude-code", "Write it", false],
    ]);
    // Only a note at the very end is taken off, back to where the bracket before it closed.
    expect(owners("1. [Codex (a) (b)] x")).toEqual([]);
    expect(owners("1. [Codex(fast)] x")).toEqual([["codex", "x", false]]);
    expect(owners("Step 3: **[ChatGPT]**   :   OUTSIDE:  post it")).toEqual([
      ["chatgpt", "post it", true],
    ]);
    expect(owners("- 2. **Claude Code 2** : read it")).toEqual([
      ["claude-code-2", "read it", false],
    ]);
    // The text starts at its first letter, wherever the colon or dash is.
    expect(owners("1. [You]-book the hall")).toEqual([["you", "book the hall", false]]);
    expect(owners("1. [You] - - book the hall")).toEqual([["you", "- book the hall", false]]);
    expect(owners("1. [You] -")).toEqual([["you", "-", false]]);
    // No text, no step.
    expect(owners("1. [You]")).toEqual([]);
    expect(owners("1. [You] :")).toEqual([["you", ":", false]]);
    expect(owners("1. Codex:")).toEqual([]);
    // A name is one line, and a number alone is nobody.
    expect(owners("1. [2] x")).toEqual([]);
    expect(owners("1. [Codex 3] x")).toEqual([]);
  });

  it("reads a verdict with spaces and marks around it", () => {
    expect(agrees("VERDICT : AGREE")).toBe(true);
    expect(agrees("**Verdict:** agree")).toBe(true);
    expect(agrees("verdict:\n** AGREE **")).toBe(true);
    expect(agrees("VERDICT: * * AGREE")).toBe(false);
    expect(agrees("VERDICT: AGREE\nverdict:**keep debating")).toBe(false);
    expect(agrees("VERDICT AGREE")).toBe(false);
  });

  it("reads outside actions written loosely: marks, empty lines, the words on the next line", () => {
    expect(
      parseOutsideActions(
        [
          "Done. Two things need you.",
          "---",
          "**OUTSIDE ACTION** is what follows.",
          "- OUTSIDE ACTION :   Email the school",
          "",
          "***",
          "  CONTENT:",
          "",
          "Dear office,",
          "The sale is on Saturday.",
          "",
          "---",
          "",
          "outside action:",
          "",
          "Post the flyer",
          "content : flyer.txt",
          "---",
        ].join("\n"),
      ),
    ).toEqual([
      { what: "Email the school", content: "Dear office,\nThe sale is on Saturday." },
      { what: "Post the flyer", content: "flyer.txt\n---" },
    ]);
    // Windows line endings read the same.
    expect(parseOutsideActions("OUTSIDE ACTION: Post it\r\nCONTENT: a\r\nb\r\n")).toEqual([
      { what: "Post it", content: "a\nb" },
    ]);
    // The colon may come on a later line, after nothing but empty ones.
    expect(parseOutsideActions("OUTSIDE ACTION\n\n : Post it\nCONTENT\n: a")).toEqual([
      { what: "Post it", content: "a" },
    ]);
  });

  it("does not take half an outside action for a whole one", () => {
    // No CONTENT, words before the heading, or CONTENT only after other words: not an action.
    expect(parseOutsideActions("OUTSIDE ACTION: Post it")).toEqual([]);
    expect(parseOutsideActions("OUTSIDE ACTION: Post it\n")).toEqual([]);
    expect(parseOutsideActions("OUTSIDE ACTION:\nCONTENT: a")).toEqual([]);
    expect(parseOutsideActions("I did the OUTSIDE ACTION: none\nCONTENT: a")).toEqual([]);
    expect(parseOutsideActions("OUTSIDE ACTION: Post it\nHere it is.\nCONTENT: a")).toEqual([]);
    expect(parseOutsideActions("OUTSIDE ACTIONS: Post it\nCONTENT: a")).toEqual([]);
    // A broken block does not hide the whole one after it.
    expect(
      parseOutsideActions("OUTSIDE ACTION: one\nno content\nOUTSIDE ACTION: two\nCONTENT: b"),
    ).toEqual([{ what: "two", content: "b" }]);
    // Five at most, and each is cut to a length a person can read.
    const many = Array.from({ length: 8 }, (_, i) => `OUTSIDE ACTION: n${i}\nCONTENT: c${i}`);
    expect(parseOutsideActions(many.join("\n")).map((a) => a.what)).toEqual([
      "n0",
      "n1",
      "n2",
      "n3",
      "n4",
    ]);
    const long = parseOutsideActions(
      `OUTSIDE ACTION: ${"w".repeat(900)}\nCONTENT: ${"c".repeat(9000)}`,
    );
    expect([long[0]!.what.length, long[0]!.content.length]).toEqual([300, 4000]);
  });

  it("knows a name is being called at the start of a line, however many lines came before", () => {
    expect(addressedSeats("\n\n\nCodex wrote that")).toEqual(["codex"]);
    expect(addressedSeats(".  \n \n\tCodex wrote that")).toEqual(["codex"]);
    expect(addressedSeats("Thanks.\n\n\nCodex, check the sums")).toEqual(["codex"]);
    // A short name in the middle of a sentence is a word, not a call, also after line breaks.
    expect(addressedSeats("I read it.\n\n\nCodex wrote that")).toEqual([]);
    expect(addressedSeats("I read it.\n\n\nClaude Code wrote that")).toEqual(["claude-code"]);
    expect(addressedSeats("so claude code wrote that")).toEqual([]);
    const names = new Map<string, CouncilSeatId>([["ash", "codex"]]);
    expect(addressedSeats("\n\n  Ash wrote that", undefined, names)).toEqual(["codex"]);
    expect(addressedSeats("I read it.\n\n\nAsh wrote that", undefined, names)).toEqual([]);
    expect(addressedSeats("I read it.\n\n\nAsh: check it", undefined, names)).toEqual(["codex"]);
    expect(addressedSeats("Ashes, Ashley and @Ash", undefined, names)).toEqual(["codex"]);
  });

  it("reads a long reply made of little but spaces in the time its length takes", () => {
    // Each of these once took minutes (the time grew with the square of the length).
    const n = 300_000;
    const names = new Map<string, CouncilSeatId>([["ash", "codex"]]);
    const slow: [string, () => unknown][] = [
      ["a verdict and tabs", () => agrees(`verdict:${"\t".repeat(n)}`)],
      ["a verdict and stars", () => agrees(`verdict:${"* ".repeat(n)}`)],
      ["an action and tabs", () => parseOutsideActions(`outside action:${"\t".repeat(n)}`)],
      [
        "an action and empty lines",
        () => parseOutsideActions(`outside action:a\n${"\t\n".repeat(n)}`),
      ],
      [
        "content and tabs",
        () => parseOutsideActions(`outside action:a\ncontent:${"\t".repeat(n)}`),
      ],
      ["rules and nothing else", () => parseOutsideActions("---\n".repeat(n))],
      ["headings and nothing else", () => parseOutsideActions("OUTSIDE ACTION\n".repeat(n))],
      ["actions with no content", () => parseOutsideActions("OUTSIDE ACTION: a\n---\n".repeat(n))],
      ["line breaks", () => addressedSeats("\n".repeat(n))],
      ["line breaks, with names", () => addressedSeats("\n".repeat(n), undefined, names)],
      ["full stops and spaces", () => addressedSeats(`.${" ".repeat(n)}`.repeat(3))],
      ["a name and spaces", () => addressedSeats(`claude${" ".repeat(n)}x`)],
      ["a step and tabs", () => parsePlan(`1. [Codex]${"\t".repeat(n)}\rx`)],
      ["a step and tabs, no brackets", () => parsePlan(`1. Codex:${"\t".repeat(n)}\rx`)],
      ["a name and brackets", () => parsePlan(`1. [${"(".repeat(59)}] x\n`.repeat(n / 100))],
      [
        "a name and spaces in brackets",
        () => parsePlan(`1. [${" ".repeat(59)}x] y\n`.repeat(n / 100)),
      ],
    ];
    for (const [what, run] of slow) {
      const from = Date.now();
      run();
      expect(Date.now() - from, what).toBeLessThan(3000);
    }
  });
});
