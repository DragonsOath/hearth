import { describe, expect, it } from "vitest";
import {
  addressedSeats,
  agrees,
  COUNCIL_MAX_STEPS,
  COUNCIL_SEAT_IDS,
  devilsAdvocate,
  objects,
  parseOutsideActions,
  parsePlan,
  planDrafter,
} from "./council";

describe("the Council's rules", () => {
  it("gives every debate round one devil's advocate, rotating through the seats taking part", () => {
    const all = [...COUNCIL_SEAT_IDS];
    // Round 1 is independent: nobody argues against plans that are not written yet.
    expect(devilsAdvocate(1, all)).toBeUndefined();
    expect([2, 3, 4, 5, 6].map((r) => devilsAdvocate(r, all))).toEqual([
      "claude",
      "codex",
      "chatgpt",
      "claude-code",
      "claude",
    ]);
    // With seats sitting out, it rotates through the ones that are there.
    expect([2, 3, 4].map((r) => devilsAdvocate(r, ["claude-code", "claude"]))).toEqual([
      "claude",
      "claude-code",
      "claude",
    ]);
    expect(devilsAdvocate(2, ["claude"])).toBeUndefined();
  });

  it("rotates who drafts the plan, starting with Claude Code", () => {
    const all = [...COUNCIL_SEAT_IDS];
    expect([0, 1, 2, 3, 4].map((a) => planDrafter(a, all))).toEqual([
      "claude-code",
      "claude",
      "codex",
      "chatgpt",
      "claude-code",
    ]);
    expect(planDrafter(0, [])).toBeUndefined();
  });

  it("reads numbered steps with an owner each, and marks the ones that reach outside", () => {
    const steps = parsePlan(
      [
        "Here is the plan for the bake sale.",
        "1. [Claude Code] Write the price list to prices.md",
        "2. [Codex] Check the sums in prices.md",
        "3. **[ChatGPT]** Write the flyer text",
        "4. [You] Book the hall",
        "5. [Claude Code] OUTSIDE: Email the flyer to the school office",
        "6. Claude: Read the flyer once more",
        "7. [Nobody] This owner does not exist",
        "Why: it is short.",
      ].join("\n"),
    );
    expect(steps.map((s) => [s.n, s.owner, s.outside])).toEqual([
      [1, "claude-code", false],
      [2, "codex", false],
      [3, "chatgpt", false],
      [4, "you", false],
      [5, "claude-code", true],
      [6, "claude", false],
    ]);
    expect(steps[4]!.text).toBe("Email the flyer to the school office");
    expect(steps.every((s) => s.status === "waiting")).toBe(true);
  });

  it("caps a plan's length and ignores a reply with no steps", () => {
    const many = Array.from({ length: 30 }, (_, i) => `${i + 1}. [Codex] Step ${i + 1}`).join("\n");
    expect(parsePlan(many)).toHaveLength(COUNCIL_MAX_STEPS);
    expect(parsePlan("I think we should talk more.")).toEqual([]);
  });

  it("takes the last verdict line as the agent's verdict", () => {
    expect(agrees("Fine by me.\nVERDICT: AGREE")).toBe(true);
    expect(agrees("VERDICT: AGREE\nOn second thought.\nVERDICT: KEEP DEBATING")).toBe(false);
    expect(agrees("I agree with all of it.")).toBe(false);
  });

  it("tells an objection from no objection", () => {
    expect(objects("NO OBJECTION")).toBe(false);
    expect(objects("No objection.")).toBe(false);
    expect(objects("")).toBe(false);
    expect(objects("OBJECTION: step 2 comes before the hall is booked.")).toBe(true);
  });

  it("finds what an agent asked to do outside this computer", () => {
    const asked = parseOutsideActions(
      [
        "I wrote the email to email.txt.",
        "OUTSIDE ACTION: Email the flyer to office@school.example",
        "CONTENT: email.txt",
        "",
        "OUTSIDE ACTION: Post the flyer on the town notice board site",
        "CONTENT: Bake sale, Saturday at ten.",
        "Everything is welcome.",
      ].join("\n"),
    );
    expect(asked).toEqual([
      { what: "Email the flyer to office@school.example", content: "email.txt" },
      {
        what: "Post the flyer on the town notice board site",
        content: "Bake sale, Saturday at ten.\nEverything is welcome.",
      },
    ]);
    expect(parseOutsideActions("Done. Open prices.md.")).toEqual([]);
  });

  it("knows which agents the owner is talking to", () => {
    expect(addressedSeats("@Codex can you check the sums?")).toEqual(["codex"]);
    expect(addressedSeats("Claude, is the flyer too long?")).toEqual(["claude"]);
    expect(addressedSeats("Claude Code, where is the file?")).toEqual(["claude-code"]);
    expect(addressedSeats("ChatGPT: your turn. Codex, you too.")).toEqual(["codex", "chatgpt"]);
    expect(addressedSeats("@everyone what do you think?")).toEqual([...COUNCIL_SEAT_IDS]);
    expect(addressedSeats("I like the second plan.")).toEqual([]);
  });
});
