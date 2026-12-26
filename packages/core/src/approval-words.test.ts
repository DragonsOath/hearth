import { describe, expect, it } from "vitest";
import { listWords, ONLY_LOOKS, planEffect, worseEffect } from "./approval-words";

// A plan's honest effect line comes from Hearth's own steps, never from the AI's title or reason.

const step = (kind: string, label: string, changes: boolean) =>
  ({ kind, label, changes }) as Parameters<typeof planEffect>[0][number];

describe("a plan's effect line", () => {
  it("only looks when no step changes anything", () => {
    expect(
      planEffect([
        step("inspect-logs", "Read Jellyfin's recent logs", false),
        step("run-check", "Check Jellyfin now", false),
      ]),
    ).toEqual({ effect: "looks", effectLine: ONLY_LOOKS });
  });

  it("names the steps that change something", () => {
    expect(
      planEffect([
        step("inspect-logs", "Read Jellyfin's recent logs", false),
        step("stop-container", "Stop the Jellyfin container", true),
        step("start-container", "Start the Jellyfin container", true),
      ]),
    ).toEqual({
      effect: "changes",
      effectLine: "Changes: stop the Jellyfin container and start the Jellyfin container.",
    });
  });

  it("says what can't be undone, by the step's kind or Hearth's own label", () => {
    expect(
      planEffect([
        step("stop-container", "Stop the Sonarr container", true),
        step("app-sonarr-delete-file", "Remove the episode file S02E03 from Sonarr", true),
      ]),
    ).toEqual({
      effect: "destructive",
      effectLine: "Can't be undone: remove the episode file S02E03 from Sonarr.",
    });
    expect(planEffect([step("app-immich-control", "Delete the album Holiday", true)]).effect).toBe(
      "destructive",
    );
    // A step that reads something called "delete" is not a deletion.
    expect(planEffect([step("inspect-logs", "Read the delete log", false)]).effect).toBe("looks");
  });

  it("many steps are counted, not listed", () => {
    const many = Array.from({ length: 5 }, (_, i) =>
      step("restart-container", `Restart app ${i + 1}`, true),
    );
    expect(planEffect(many).effectLine).toBe("Changes: restart app 1 and 4 more.");
  });
});

describe("helpers", () => {
  it("the more serious effect wins", () => {
    expect(worseEffect("looks", "unsure")).toBe("unsure");
    expect(worseEffect("destructive", "changes")).toBe("destructive");
    expect(worseEffect("changes", "unsure")).toBe("changes");
  });
  it("a short list reads as a sentence", () => {
    expect(listWords(["a"])).toBe("a");
    expect(listWords(["a", "b"])).toBe("a and b");
    expect(listWords(["a", "b", "c"])).toBe("a, b and c");
    expect(listWords(["a", "b", "c", "d"])).toBe("a, b and 2 more");
    expect(listWords(["a", "a"])).toBe("a");
  });
});
