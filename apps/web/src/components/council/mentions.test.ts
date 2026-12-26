import { describe, expect, it } from "vitest";
import { mentionParts } from "./mentions";

// An agent's name inside a message wears that agent's color, so who is being talked about is
// plain at a glance.

const seats = [
  { id: "claude-code", name: "Ash" },
  { id: "claude", name: "Claude" },
  { id: "codex", name: "Claude Code" },
  { id: "chatgpt", name: "Mary-Ann O'Neil" },
] as const;

describe("agents' names in a message", () => {
  it("finds each name as a whole word, with its @ when it has one", () => {
    expect(mentionParts("I agree with Ash, but @Ash went too far.", seats)).toEqual([
      "I agree with ",
      { seat: "claude-code", text: "Ash" },
      ", but ",
      { seat: "claude-code", text: "@Ash" },
      " went too far.",
    ]);
  });

  it("does not find a name inside another word, or in another case", () => {
    expect(mentionParts("The ashes of Ashton. ash.", seats)).toEqual(["The ashes of Ashton. ash."]);
  });

  it("takes the longest name first", () => {
    expect(mentionParts("Claude Code and Claude differ.", seats)).toEqual([
      { seat: "codex", text: "Claude Code" },
      " and ",
      { seat: "claude", text: "Claude" },
      " differ.",
    ]);
  });

  it("copes with names that hold hyphens and apostrophes, and with nothing to find", () => {
    expect(mentionParts("Ask Mary-Ann O'Neil.", seats)).toEqual([
      "Ask ",
      { seat: "chatgpt", text: "Mary-Ann O'Neil" },
      ".",
    ]);
    expect(mentionParts("Nobody is named here.", seats)).toEqual(["Nobody is named here."]);
    expect(mentionParts("", seats)).toEqual([]);
    expect(mentionParts("Ash", [])).toEqual(["Ash"]);
  });
});
