import { describe, expect, it } from "vitest";
import { LiveText, type LiveEvent } from "./live-text";

describe("the Lair's answer as it is written", () => {
  it("passes each piece to the page following it, and what came before to a late one", () => {
    const live = new LiveText();
    const early: LiveEvent[] = [];
    live.follow("c1", (e) => early.push(e));
    live.start("c1");
    live.push("c1", "Chrome uses ");
    live.push("c1", "the most.");
    const late: LiveEvent[] = [];
    live.follow("c1", (e) => late.push(e));
    live.push("c1", " Want more?");
    live.done("c1");
    expect(early).toEqual([
      { type: "text", text: "Chrome uses " },
      { type: "text", text: "the most." },
      { type: "text", text: " Want more?" },
      { type: "done" },
    ]);
    expect(late[0]).toEqual({ type: "text", text: "Chrome uses the most." });
    expect(late.at(-1)).toEqual({ type: "done" });
  });

  it("never shows the hand-over word; the full run's words follow", () => {
    const live = new LiveText("NEEDS_FULL_MODE");
    const got: LiveEvent[] = [];
    live.follow("c2", (e) => got.push(e));
    live.start("c2");
    live.push("c2", "NEEDS_");
    live.push("c2", "FULL_MODE");
    live.start("c2");
    live.push("c2", "Here is the plan.");
    expect(got).toEqual([{ type: "text", text: "Here is the plan." }]);
  });

  it("starts over when a second run replaces the first one's words", () => {
    const live = new LiveText();
    const got: LiveEvent[] = [];
    live.follow("c3", (e) => got.push(e));
    live.start("c3");
    live.push("c3", "Retrying");
    live.start("c3");
    expect(got.at(-1)).toEqual({ type: "reset" });
  });
});
