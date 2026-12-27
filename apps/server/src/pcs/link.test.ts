import { describe, expect, it } from "vitest";
import { fromLink, LINK_HEADER, LINK_SECRET } from "./link";

describe("fromLink", () => {
  it("accepts only the exact link secret", () => {
    expect(fromLink({ [LINK_HEADER]: LINK_SECRET })).toBe(true);
    expect(fromLink({ [LINK_HEADER]: `${LINK_SECRET}x` })).toBe(false);
    expect(fromLink({ [LINK_HEADER]: LINK_SECRET.slice(1) })).toBe(false);
    expect(fromLink({ [LINK_HEADER]: "" })).toBe(false);
    expect(fromLink({})).toBe(false);
    expect(fromLink({ [LINK_HEADER]: [LINK_SECRET] as unknown as string })).toBe(false);
  });
});
