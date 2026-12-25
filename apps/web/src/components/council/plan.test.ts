import { describe, expect, it } from "vitest";
import { stepsUsed } from "./plan";

// A step that leans on another ("from step 5") is flagged when that one is skipped.

describe("the steps a step uses", () => {
  it("finds step numbers in its words", () => {
    expect(stepsUsed("Use the list from step 5 to apply.")).toEqual([5]);
    expect(stepsUsed("Combine steps 2 and 3, then step 7")).toEqual([2, 3, 7]);
    expect(stepsUsed("Steps 1, 4 and 6")).toEqual([1, 4, 6]);
    expect(stepsUsed("Write a list of 5 things.")).toEqual([]);
  });
});
