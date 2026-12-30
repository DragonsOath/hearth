import { describe, expect, it } from "vitest";
import { isSwearCheck } from "./grammar";

describe("swear words are left alone (12-29)", () => {
  it("drops Harper's starred or milder swaps, keeps real grammar fixes", () => {
    expect(isSwearCheck("Try to avoid offensive language.", "Style", ["f**k", "fudge"])).toBe(true);
    expect(isSwearCheck("Did you mean?", "Spelling", ["****ing", "screwing"])).toBe(true);
    expect(isSwearCheck("Did you mean to spell this?", "Spelling", ["their"])).toBe(false);
  });
});
