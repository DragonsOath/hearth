import { describe, expect, it } from "vitest";
import { councilHref } from "./links";

// A Council opens in the War Room on a tablet or computer, and in the app's phone layout on a phone.

describe("where a Council opens", () => {
  it("in the War Room on a tablet or computer", () => {
    expect(councilHref(undefined, false)).toBe("/war-room/council");
    expect(councilHref("c-1", false)).toBe("/war-room/council/c-1");
  });

  it("in the phone's own layout on a phone", () => {
    expect(councilHref(undefined, true)).toBe("/council");
    expect(councilHref("c-1", true)).toBe("/council/c-1");
  });

  it("keeps an odd id inside the address", () => {
    expect(councilHref("a/b", false)).toBe("/war-room/council/a%2Fb");
  });
});
