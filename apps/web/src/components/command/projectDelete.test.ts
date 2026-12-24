import { describe, expect, it } from "vitest";
import type { EditTarget } from "./EditProject";
import {
  deleteCopy,
  deleteFailure,
  deleteFlow,
  deleteRequest,
  type DeleteEvent,
  type DeleteState,
} from "./projectDelete";

// Delete project, from a project's edit window: the right request for each kind of project, a
// confirm that tells the truth about files, and a two-press flow that never deletes on the first.

const lair: EditTarget = {
  kind: "lair",
  id: "plan-a-garden",
  name: "Plan a garden",
  description: "",
};
const war: EditTarget = { kind: "war-room", slug: "bake-sale", name: "Bake sale", description: "" };
const elsewhere: EditTarget = { ...war, pc: "pc-2" };
const council: EditTarget = {
  kind: "war-room",
  slug: "council-plan-a-party",
  name: "Plan a party",
  description: "",
  council: { id: "c1" },
};

describe("what Delete project asks the server", () => {
  it("each kind goes to its own delete, and a War Room project never to the one that removes its folder", () => {
    expect(deleteRequest(lair)).toEqual({ via: "api", path: "/api/projects/plan-a-garden" });
    expect(deleteRequest(war)).toEqual({ via: "war-room", path: "projects/bake-sale/keep-files" });
    expect(deleteRequest(elsewhere)).toEqual({
      via: "war-room",
      path: "projects/bake-sale/keep-files",
      on: "pc-2",
    });
    // A Council's project takes the Council with it.
    expect(deleteRequest(council)).toEqual({ via: "api", path: "/api/council/c1/project" });
  });
});

describe("the confirm's words", () => {
  it("says what goes and that files, chat histories and anything outside Hearth stay", () => {
    for (const t of [lair, war, council]) {
      const { goes, stays } = deleteCopy(t);
      expect(goes[0]).toBe("The project card on Home");
      // A room's Documents go with it (a Lair project has none).
      expect(goes.includes("Hearth's copies of its Documents")).toBe(t !== lair);
      expect(stays.some((s) => /files?/i.test(s))).toBe(true);
      expect(stays).toContain("Your Claude and Codex chat histories");
      expect(stays).toContain("Anything outside Hearth");
      // Plain English: no long dashes in the copy.
      const dash = String.fromCharCode(0x2014);
      for (const line of [...goes, ...stays]) expect(line.includes(dash)).toBe(false);
    }
    expect(deleteCopy(council).goes).toContain("The Council's room, its team and their chats");
    expect(deleteCopy(war).stays[0]).toBe("Its folder and every file in it");
  });

  it("puts a failure in plain words, and names an older Hearth on another PC", () => {
    const err = (message: string, status: number) => Object.assign(new Error(message), { status });
    expect(deleteFailure(war, err("Its work is still stopping. Try again.", 400))).toBe(
      "Its work is still stopping. Try again.",
    );
    expect(deleteFailure(elsewhere, err("Not Found", 404))).toMatch(/Hearth on that PC is older/);
    expect(deleteFailure(lair, err("No project", 404))).toMatch(/already deleted/);
    expect(deleteFailure(lair, "?")).toBe("It could not be deleted. Nothing was removed.");
  });
});

describe("the two-press confirm", () => {
  const run = (events: DeleteEvent[], from: DeleteState = { step: "closed" }) =>
    events.reduce(deleteFlow, from);

  it("the first press only opens the confirm; Delete inside it is the second press", () => {
    expect(run([{ type: "open" }])).toEqual({ step: "asking", tries: 0 });
    // Pressing the edit window's Delete project again while asking deletes nothing.
    expect(run([{ type: "open" }, { type: "open" }]).step).toBe("asking");
    expect(run([{ type: "open" }, { type: "confirm" }])).toEqual({ step: "deleting", tries: 1 });
    // A confirm with the window closed does nothing.
    expect(run([{ type: "confirm" }])).toEqual({ step: "closed" });
  });

  it("Cancel closes without deleting, but not while the delete is on its way", () => {
    expect(run([{ type: "open" }, { type: "cancel" }])).toEqual({ step: "closed" });
    expect(run([{ type: "open" }, { type: "confirm" }, { type: "cancel" }]).step).toBe("deleting");
  });

  it("a failure keeps the confirm open with the reason; trying again works", () => {
    const failed = run([
      { type: "open" },
      { type: "confirm" },
      { type: "failed", error: "Its work is still stopping." },
    ]);
    expect(failed).toEqual({ step: "asking", error: "Its work is still stopping.", tries: 1 });
    expect(run([{ type: "confirm" }, { type: "done" }], failed)).toEqual({ step: "closed" });
  });
});
