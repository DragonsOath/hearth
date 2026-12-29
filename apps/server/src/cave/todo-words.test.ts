import { describe, expect, it } from "vitest";
import { todoCommands } from "./todo-words";

const of = (text: string) => [...todoCommands(text)].sort();

describe("Ember: what the owner asks about the to-do list", () => {
  it("recognises saving, deferring, working on, dropping, and closing items", () => {
    expect(of("Add it to the to-do list")).toEqual(["save"]);
    expect(of("add that")).toEqual(["save"]);
    expect(of("Put that on our list please")).toEqual(["save"]);
    expect(of("Remind me about that later")).toEqual(["defer", "save"]);
    expect(of("Put that on the back burner")).toEqual(["defer", "save"]);
    expect(of("Let's work on it now")).toEqual(["work"]);
    expect(of("let's fix the second one")).toEqual(["work"]);
    expect(of("We can ignore that")).toEqual(["dismiss"]);
    expect(of("Mark that done")).toEqual(["done"]);
    expect(of("mark #4 as resolved")).toEqual(["done"]);
    expect(of("make it high priority")).toEqual(["edit"]);
  });

  it("recognises questions about the list", () => {
    for (const q of [
      "What's on our list?",
      "What should we tackle today?",
      "What did we put off?",
      "Show me unresolved server issues",
    ]) {
      expect([q, todoCommands(q).has("show")]).toEqual([q, true]);
    }
  });

  it("enthusiasm and ordinary requests grant nothing", () => {
    expect(of("That would be cool")).toEqual([]);
    expect(of("Is Plex down?")).toEqual([]);
    expect(of("add the Prowlarr key to the vault")).toEqual([]);
    expect(of("yes do it")).toEqual([]);
  });
});

describe("Ember: a yes to her own offer to save counts as asking (to-do 16, 12-28)", () => {
  const offer =
    "For exact titles, use Chaptarr's own search or just throw them at me. Curator really should have a proper title search, though. Want me to add that to your to-do list?";

  it("saves on the owner's real replies", () => {
    expect(
      todoCommands("Yes I'll have that off to DC tell me what the to do list number is", offer).has(
        "save",
      ),
    ).toBe(true);
    expect(
      todoCommands(
        "That's stupid include that in fixes as well if I ask for it I ask for it. Yes you may do it",
        offer,
      ).has("save"),
    ).toBe(true);
    for (const yes of ["yes", "Yeah", "sure", "go ahead", "please do", "do it", "ok"])
      expect([yes, todoCommands(yes, offer).has("save")]).toEqual([yes, true]);
    expect(todoCommands("yes", "Shall I save that for later on the list?").has("save")).toBe(true);
  });

  it("does not save on a no, or on a yes to something else", () => {
    for (const no of ["no", "Nope", "not now", "don't, I'll do it later", "never mind"])
      expect([no, todoCommands(no, offer).has("save")]).toEqual([no, false]);
    expect(todoCommands("yes", "Want me to restart Radarr?").has("save")).toBe(false);
    expect(todoCommands("yes", "It found the book and it is downloading now.").has("save")).toBe(
      false,
    );
    expect(todoCommands("yes").has("save")).toBe(false);
  });
});
