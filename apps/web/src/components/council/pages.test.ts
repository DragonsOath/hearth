import { describe, expect, it } from "vitest";
import type { CouncilMessage, CouncilStep } from "@dragon-control/core";
import {
  cardsOf,
  gridShape,
  neighbour,
  pageLabel,
  pageTitle,
  pagesOf,
  roundTitle,
  transcriptText,
  type Live,
} from "./pages";

// The room one round at a time (12-25): the transcript as pages, a card for each agent on a page,
// and his own words once on top of the page they start.

let next = 1;
const msg = (o: Partial<CouncilMessage>): CouncilMessage => ({
  id: next++,
  at: "2026-12-25T10:00:00.000Z",
  author: "codex",
  kind: "answer",
  round: 0,
  body: "Words.",
  ...o,
});
const owner = (body = "A word from me.") => msg({ author: "owner", kind: "owner", body });
const note = (body = "A note.") => msg({ author: "system", kind: "note", body });
const step = (n: number, status: CouncilStep["status"] = "waiting"): CouncilStep => ({
  n,
  owner: "codex",
  text: `Do thing ${n}`,
  outside: false,
  status,
});
const live = (o: Partial<Live>): Live => ({
  phase: "rounds",
  round: 1,
  steps: [],
  thinking: [],
  ...o,
});
const shape = (messages: CouncilMessage[], l?: Live) =>
  pagesOf(messages, l).map(
    (p) =>
      `${p.key} lead:${p.lead.length} said:${p.answers.map((m) => m.author).join(",")} notes:${p.notes.length}` +
      (p.thinking.length ? ` thinking:${p.thinking.map((t) => t.seat).join(",")}` : ""),
  );

describe("the transcript as pages", () => {
  it("makes a page for each round, the plan, each step, and what he asked", () => {
    expect(
      shape([
        msg({ author: "claude", kind: "briefing" }),
        msg({ author: "claude-code", kind: "proposal", round: 1 }),
        msg({ author: "codex", kind: "proposal", round: 1 }),
        msg({ author: "claude-code", kind: "critique", round: 2 }),
        msg({ author: "codex", kind: "critique", round: 2, devil: true }),
        note("That was round 2 of 2, the last one."),
        msg({ author: "claude-code", kind: "synthesis" }),
        msg({ author: "codex", kind: "objection" }),
        owner("@Codex is two steps enough?"),
        msg({ author: "codex", kind: "answer" }),
        note("You approved the plan."),
        msg({ author: "claude-code", kind: "work", step: 1 }),
        msg({ author: "claude", kind: "review", step: 1 }),
        msg({ author: "codex", kind: "work", step: 2 }),
      ]),
    ).toEqual([
      "briefing lead:0 said:claude notes:0",
      "round-1-proposal lead:0 said:claude-code,codex notes:0",
      "round-2-critique lead:0 said:claude-code,codex notes:1",
      // The plan and what was said against it are one page.
      expect.stringMatching(/^plan-\d+ lead:0 said:claude-code,codex notes:0$/),
      // His question sits on top of the page of its answers, and the note after them under it.
      expect.stringMatching(/^talk-\d+ lead:1 said:codex notes:1$/),
      "step-1 lead:0 said:claude-code,claude notes:0",
      "step-2 lead:0 said:codex notes:0",
    ]);
  });

  it("keeps a round together when he speaks in the middle of it: his words start the next page", () => {
    const pages = pagesOf([
      msg({ author: "claude-code", kind: "proposal", round: 1 }),
      owner("Keep it cheap."),
      msg({ author: "codex", kind: "proposal", round: 1 }),
      msg({ author: "claude-code", kind: "critique", round: 2 }),
    ]);
    expect(pages.map((p) => p.key)).toEqual(["round-1-proposal", "round-2-critique"]);
    expect(pages[0]!.answers.map((m) => m.author)).toEqual(["claude-code", "codex"]);
    // Once, on top of the round it leads into, never on a card.
    expect(pages[0]!.lead).toEqual([]);
    expect(pages[1]!.lead.map((m) => m.body)).toEqual(["Keep it cheap."]);
  });

  it("gives words nobody has answered yet a page of their own, which then fills", () => {
    const asked = owner("@everyone thoughts?");
    const waiting = pagesOf([msg({ author: "codex", kind: "proposal", round: 1 }), asked]);
    expect(waiting.at(-1)).toMatchObject({ kind: "talk", key: `talk-${asked.id}`, answers: [] });
    // The same page, by the same key, once the answers come: he is not moved off it.
    const answered = pagesOf([
      msg({ author: "codex", kind: "proposal", round: 1 }),
      asked,
      msg({ author: "codex", kind: "answer" }),
      msg({ author: "claude", kind: "answer" }),
    ]);
    expect(answered.at(-1)!.key).toBe(`talk-${asked.id}`);
    expect(answered.at(-1)!.answers).toHaveLength(2);
    // A second question is a second page.
    const again = pagesOf([
      asked,
      msg({ kind: "answer" }),
      owner("And then?"),
      msg({ kind: "answer" }),
    ]);
    expect(again.map((p) => p.kind)).toEqual(["talk", "talk"]);
  });

  it("starts a new page for each draft of the plan, and for a round that comes after one", () => {
    const pages = pagesOf([
      msg({ author: "claude-code", kind: "synthesis" }),
      owner("Say who brings what."),
      msg({ author: "codex", kind: "critique", round: 3 }),
      msg({ author: "claude", kind: "synthesis" }),
      msg({ author: "codex", kind: "objection" }),
    ]);
    expect(pages.map((p) => p.kind)).toEqual(["plan", "round", "plan"]);
    expect(pages[1]!.lead).toHaveLength(1);
    expect(pages[2]!.answers.map((m) => m.kind)).toEqual(["synthesis", "objection"]);
    expect(new Set(pages.map((p) => p.key)).size).toBe(3);
  });

  it("keeps Hearth's notes off the cards, and never loses one", () => {
    const only = pagesOf([note("Claude is sitting out: not signed in.")]);
    expect(only).toHaveLength(1);
    expect(only[0]!.notes).toHaveLength(1);
    expect(pageLabel(only[0]!, { maxRounds: 3, steps: [] })).toBe("Notes from Hearth");
    expect(pagesOf([])).toEqual([]);
  });

  it("puts the agents at work on the page they are writing for, so a round shows as it starts", () => {
    const thinking = [
      { seat: "claude-code" as const, what: "writing its own plan", since: "" },
      { seat: "codex" as const, what: "writing its own plan", since: "" },
    ];
    // Nothing said yet: round 1 is already a page, its cards waiting to fill.
    expect(shape([], live({ thinking }))).toEqual([
      "round-1-proposal lead:0 said: notes:0 thinking:claude-code,codex",
    ]);
    // What he said before the round is already on top of it, where it stays once answers come:
    // his message never moves from one page to another.
    const before = owner("Keep it cheap.");
    expect(shape([before], live({ thinking }))).toEqual([
      "round-1-proposal lead:1 said: notes:0 thinking:claude-code,codex",
    ]);
    expect(
      shape(
        [before, msg({ author: "claude-code", kind: "proposal", round: 1 })],
        live({ thinking: [thinking[1]!] }),
      ),
    ).toEqual(["round-1-proposal lead:1 said:claude-code notes:0 thinking:codex"]);
    // But a round already under way keeps going: words said in the middle wait for the next page.
    expect(
      shape(
        [msg({ author: "claude-code", kind: "proposal", round: 1 }), owner("One more thing.")],
        live({ thinking: [thinking[1]!] }),
      ).map((line) => line.replace(/talk-\d+/, "talk")),
    ).toEqual([
      "round-1-proposal lead:0 said:claude-code notes:0 thinking:codex",
      "talk lead:1 said: notes:0",
    ]);
    // One has answered: the same page, the other still writing.
    expect(
      shape(
        [msg({ author: "claude-code", kind: "proposal", round: 1 })],
        live({ thinking: [thinking[1]!] }),
      ),
    ).toEqual(["round-1-proposal lead:0 said:claude-code notes:0 thinking:codex"]);
    // Answering him, drafting the plan, and working on a step each have their own page.
    const asked = owner();
    expect(
      shape(
        [asked],
        live({ phase: "review", thinking: [{ seat: "codex", what: "answering you", since: "" }] }),
      ),
    ).toEqual([`talk-${asked.id} lead:1 said: notes:0 thinking:codex`]);
    expect(
      shape(
        [msg({ author: "codex", kind: "critique", round: 2 })],
        live({
          phase: "synthesis",
          round: 2,
          thinking: [{ seat: "claude-code", what: "drafting the plan", since: "" }],
        }),
      ).at(-1),
    ).toBe("plan-live lead:0 said: notes:0 thinking:claude-code");
    expect(
      shape(
        [msg({ author: "claude-code", kind: "work", step: 1 })],
        live({
          phase: "doing",
          steps: [step(1, "done"), step(2, "working")],
          thinking: [{ seat: "codex", what: "working on step 2", since: "" }],
        }),
      ),
    ).toEqual([
      "step-1 lead:0 said:claude-code notes:0",
      "step-2 lead:0 said: notes:0 thinking:codex",
    ]);
    expect(
      shape(
        [],
        live({
          phase: "draft",
          thinking: [{ seat: "claude", what: "telling the others about you", since: "" }],
        }),
      ),
    ).toEqual(["briefing lead:0 said: notes:0 thinking:claude"]);
  });
});

describe("a page's names", () => {
  const room = { maxRounds: 3, steps: [step(1), step(2)] };
  it("are short for the round picker and whole for the heading", () => {
    const asked = owner("Is two steps enough for a job this size, do you think?");
    const [briefing, r1, r2, plan, talk, s1] = pagesOf([
      msg({ author: "claude", kind: "briefing" }),
      msg({ author: "codex", kind: "proposal", round: 1 }),
      msg({ author: "codex", kind: "critique", round: 2 }),
      msg({ author: "codex", kind: "synthesis" }),
      asked,
      msg({ author: "codex", kind: "answer" }),
      msg({ author: "codex", kind: "work", step: 1 }),
    ]);
    expect(pageLabel(briefing!, room)).toBe("About you");
    expect(pageLabel(r1!, room)).toBe("Round 1 of 3");
    expect(pageLabel(r2!, room)).toBe("Round 2 of 3");
    expect(pageLabel(plan!, room)).toBe("The plan");
    expect(pageLabel(talk!, room)).toBe("You: Is two steps enough for a job this…");
    expect(pageLabel(s1!, room)).toBe("Step 1 of 2");
    expect(pageTitle(r1!, room)).toBe("Round 1: each agent's own plan");
    expect(pageTitle(r2!, room)).toBe("Round 2: debate");
    expect(pageTitle(plan!, room)).toBe("One plan, written down");
    expect(pageTitle(s1!, room)).toBe("Step 1: Do thing 1");
    expect(pageTitle(talk!, room)).toBe("Your message, and the answers");
    expect(roundTitle({ round: 4, kind: "critique" })).toBe("Round 4: debate");
  });

  it("never count fewer rounds than there were (a plan sent back adds one)", () => {
    const [p] = pagesOf([msg({ kind: "critique", round: 4 })]);
    expect(pageLabel(p!, room)).toBe("Round 4 of 4");
  });
});

describe("a page's cards", () => {
  const lineup = ["claude-code", "claude", "codex", "chatgpt"] as const;
  it("a round has a card for every seat, in speaking order, whoever answered first", () => {
    const [round] = pagesOf(
      [
        msg({ author: "chatgpt", kind: "proposal", round: 1 }),
        msg({ author: "claude-code", kind: "proposal", round: 1 }),
      ],
      live({ thinking: [{ seat: "codex", what: "writing its own plan", since: "" }] }),
    );
    const cards = cardsOf(round!, lineup);
    expect(cards.map((c) => c.seat)).toEqual([...lineup]);
    expect(cards.map((c) => c.messages.length)).toEqual([1, 0, 0, 1]);
    expect(cards[2]!.thinking).toBe("writing its own plan");
    expect(cards[1]!.thinking).toBeUndefined();
  });

  it("any other page has cards only for the agents that spoke there", () => {
    const [talk] = pagesOf([owner(), msg({ author: "codex", kind: "answer" })]);
    expect(cardsOf(talk!, lineup).map((c) => c.seat)).toEqual(["codex"]);
    const [work] = pagesOf([
      msg({ author: "codex", kind: "work", step: 1 }),
      msg({ author: "claude", kind: "review", step: 1 }),
      msg({ author: "codex", kind: "work", step: 1, body: "Second try." }),
    ]);
    const cards = cardsOf(work!, lineup);
    // In speaking order, and an agent that spoke twice keeps both on its one card.
    expect(cards.map((c) => [c.seat, c.messages.length])).toEqual([
      ["claude", 1],
      ["codex", 2],
    ]);
  });

  it("sit four across at most, and five or six as three across and two down", () => {
    expect([1, 2, 3, 4, 5, 6].map((n) => gridShape(n))).toEqual([
      { columns: 1, rows: 1 },
      { columns: 2, rows: 1 },
      { columns: 3, rows: 1 },
      { columns: 4, rows: 1 },
      { columns: 3, rows: 2 },
      { columns: 3, rows: 2 },
    ]);
    // A tablet held upright has room for three: four become two and two.
    expect(gridShape(4, 3)).toEqual({ columns: 2, rows: 2 });
    expect(gridShape(3, 3)).toEqual({ columns: 3, rows: 1 });
    expect(gridShape(6, 3)).toEqual({ columns: 3, rows: 2 });
    expect(gridShape(0)).toEqual({ columns: 1, rows: 1 });
  });

  it("Previous agent and Next agent go round the table", () => {
    const [round] = pagesOf([
      msg({ author: "claude-code", kind: "proposal", round: 1 }),
      msg({ author: "codex", kind: "proposal", round: 1 }),
    ]);
    const cards = cardsOf(round!, ["claude-code", "codex"]);
    expect(neighbour(cards, "claude-code", 1)).toBe("codex");
    expect(neighbour(cards, "codex", 1)).toBe("claude-code");
    expect(neighbour(cards, "claude-code", -1)).toBe("codex");
    expect(neighbour(cards, null, 1)).toBe("codex");
    expect(neighbour([], "codex", 1)).toBeNull();
  });
});

describe("Copy all", () => {
  it("is every page's heading, then who said what, without Hearth's notes", () => {
    const text = transcriptText(
      pagesOf([
        owner("Plan a fair."),
        msg({ author: "claude-code", kind: "proposal", round: 1, body: "Start small.  " }),
        note("Round 2 is next."),
      ]),
      (who) => (who === "owner" ? "You" : who === "claude-code" ? "Ash" : "Hearth"),
      { maxRounds: 2, steps: [] },
    );
    expect(text).toMatch(
      /^## Round 1: each agent's own plan\n\nYou \(.+\):\nPlan a fair\.\n\nAsh \(.+\):\nStart small\.$/,
    );
    expect(text).not.toContain("Round 2 is next.");
  });
});
