import { describe, expect, it } from "vitest";
import type { CouncilStep } from "@dragon-control/core";
import { runLine } from "./runLine";

// The line beside Stop says where a working Council is, so the owner can see it will end.

const thinking = (n: number, what = "writing a plan") =>
  Array.from({ length: n }, (_, i) => ({
    seat: (["claude-code", "claude", "codex", "chatgpt"] as const)[i]!,
    what,
    since: "2026-12-24T10:00:00.000Z",
  }));
const step = (n: number, status: CouncilStep["status"]): CouncilStep => ({
  n,
  owner: "claude-code",
  text: `Step ${n}`,
  outside: false,
  status,
});
const base = { phase: "rounds" as const, round: 2, maxRounds: 3, thinking: [], steps: [] };

describe("the running line beside Stop", () => {
  it("names the round out of how many, and how many agents are thinking", () => {
    expect(runLine({ ...base, thinking: thinking(3) })).toBe("Round 2 of 3, 3 agents thinking");
    expect(runLine({ ...base, thinking: thinking(1) })).toBe("Round 2 of 3, 1 agent thinking");
    expect(runLine(base)).toBe("Round 2 of 3");
    // Just started: round 0 reads as the first.
    expect(runLine({ ...base, round: 0 })).toBe("Round 1 of 3");
  });

  it("says when they are answering the owner rather than discussing", () => {
    expect(runLine({ ...base, phase: "draft", thinking: thinking(2, "answering you") })).toBe(
      "Answering you, 2 agents thinking",
    );
  });

  it("names the plan being written, and the step of the work", () => {
    expect(runLine({ ...base, phase: "synthesis", thinking: thinking(1) })).toBe(
      "Writing up one plan for you, 1 agent thinking",
    );
    const steps = [step(1, "done"), step(2, "working"), step(3, "waiting")];
    expect(runLine({ ...base, phase: "doing", steps, thinking: thinking(1) })).toBe(
      "Step 2 of 3, 1 agent thinking",
    );
    expect(runLine({ ...base, phase: "doing", steps: [step(1, "done"), step(2, "waiting")] })).toBe(
      "Step 2 of 2",
    );
  });
});
