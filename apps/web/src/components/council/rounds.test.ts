import { describe, expect, it } from "vitest";
import type { CouncilMessage } from "@dragon-control/core";
import { blocksOf, isCurrentRound, roundSummary, roundTitle } from "./rounds";

// Each round's answers side by side: the transcript grouped into rounds and single messages.

let next = 1;
const msg = (o: Partial<CouncilMessage>): CouncilMessage => ({
  id: next++,
  at: "2026-12-24T10:00:00.000Z",
  author: "codex",
  kind: "answer",
  round: 0,
  body: "Words.",
  ...o,
});

describe("the transcript in rounds", () => {
  it("puts each round's answers in one block, and everything else between them", () => {
    const blocks = blocksOf([
      msg({ author: "claude", kind: "briefing" }),
      msg({ author: "claude-code", kind: "proposal", round: 1 }),
      msg({ author: "owner", kind: "owner" }),
      msg({ author: "codex", kind: "proposal", round: 1 }),
      msg({ author: "claude-code", kind: "critique", round: 2 }),
      msg({ author: "codex", kind: "critique", round: 2, devil: true }),
      msg({ author: "claude-code", kind: "synthesis" }),
    ]);
    expect(
      blocks.map((b) =>
        b.type === "round"
          ? `round ${b.round} ${b.kind}: ${b.messages.map((m) => m.author).join(",")}`
          : b.message.kind,
      ),
    ).toEqual([
      "briefing",
      // The owner's word in the middle does not split round 1.
      "round 1 proposal: claude-code,codex",
      "owner",
      "round 2 critique: claude-code,codex",
      "synthesis",
    ]);
  });

  it("a round sent back starts a new block for the same seats", () => {
    const blocks = blocksOf([
      msg({ author: "codex", kind: "critique", round: 3 }),
      msg({ author: "codex", kind: "critique", round: 3 }),
    ]);
    expect(blocks.filter((b) => b.type === "round")).toHaveLength(2);
  });

  it("names a round, sums it up in one line, and knows which one is going on", () => {
    expect(roundTitle({ round: 1, kind: "proposal" })).toBe("Round 1: each agent's own plan");
    expect(roundTitle({ round: 2, kind: "critique" })).toBe("Round 2: debate");
    expect(roundSummary({ round: 1, kind: "proposal", messages: [1, 2, 3, 4] })).toBe(
      "Round 1: 4 plans",
    );
    expect(roundSummary({ round: 2, kind: "critique", messages: [1] })).toBe(
      "Round 2: 1 answer in the debate",
    );
    expect(isCurrentRound({ round: 2, kind: "critique" }, { phase: "rounds", round: 2 })).toBe(
      true,
    );
    expect(isCurrentRound({ round: 1, kind: "proposal" }, { phase: "rounds", round: 2 })).toBe(
      false,
    );
    expect(isCurrentRound({ round: 2, kind: "critique" }, { phase: "review", round: 2 })).toBe(
      false,
    );
  });
});
