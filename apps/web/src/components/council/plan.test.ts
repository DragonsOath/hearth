import { describe, expect, it } from "vitest";
import type { CouncilStep } from "@dragon-control/core";
import { planLine, stepsUsed } from "./plan";

// A step that leans on another ("from step 5") is flagged when that one is skipped.

describe("the steps a step uses", () => {
  it("finds step numbers in its words", () => {
    expect(stepsUsed("Use the list from step 5 to apply.")).toEqual([5]);
    expect(stepsUsed("Combine steps 2 and 3, then step 7")).toEqual([2, 3, 7]);
    expect(stepsUsed("Steps 1, 4 and 6")).toEqual([1, 4, 6]);
    expect(stepsUsed("Write a list of 5 things.")).toEqual([]);
  });
});

// The plan is one line in the room (12-25: "out of sight" until he asks for it), with a small
// count of the steps that wait for him.

describe("the plan in one line", () => {
  const step = (n: number, status: CouncilStep["status"]): CouncilStep => ({
    n,
    owner: "codex",
    text: `Do thing ${n}`,
    outside: false,
    status,
  });
  const steps = (...status: CouncilStep["status"][]) => status.map((s, i) => step(i + 1, s));

  it("is nothing until there is a plan", () => {
    expect(planLine({ phase: "rounds", steps: [] })).toBeNull();
  });

  it("says every step waits for him while the plan is his to approve", () => {
    expect(planLine({ phase: "review", steps: steps("waiting", "waiting", "waiting") })).toEqual({
      text: "Plan: 3 steps, ready for your approval",
      needs: 3,
    });
    expect(planLine({ phase: "review", steps: steps("waiting") })).toEqual({
      text: "Plan: 1 step, ready for your approval",
      needs: 1,
    });
  });

  it("counts only the steps that need him once the work is under way", () => {
    expect(
      planLine({ phase: "doing", steps: steps("done", "yours", "needs-approval", "waiting") }),
    ).toEqual({ text: "Plan: 4 steps, 2 need you", needs: 2 });
    expect(planLine({ phase: "doing", steps: steps("done", "yours", "waiting") })).toEqual({
      text: "Plan: 3 steps, 1 needs you",
      needs: 1,
    });
    expect(planLine({ phase: "doing", steps: steps("done", "working", "waiting") })).toEqual({
      text: "Plan: 3 steps, 1 done",
      needs: 0,
    });
    expect(planLine({ phase: "doing", steps: steps("done", "failed") })).toEqual({
      text: "Plan: 2 steps, 1 done, 1 did not work",
      needs: 0,
    });
  });

  it("says when everything is done, a skipped step counting as dealt with", () => {
    expect(planLine({ phase: "done", steps: steps("done", "skipped") })).toEqual({
      text: "Plan: 2 steps, all done",
      needs: 0,
    });
  });
});
