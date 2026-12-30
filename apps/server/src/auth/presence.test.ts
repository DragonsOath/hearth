import { describe, expect, it } from "vitest";
import { markOwnerSeen, ownerInHearth, PRESENT_MS } from "./presence";

describe("owner in Hearth (12-29)", () => {
  it("is present for two minutes after the owner's page asked for something", () => {
    markOwnerSeen(1_000_000);
    expect(ownerInHearth(1_000_000 + 30_000)).toBe(true);
    expect(ownerInHearth(1_000_000 + PRESENT_MS + 1)).toBe(false);
  });
});
