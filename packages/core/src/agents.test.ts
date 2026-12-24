import { describe, expect, it } from "vitest";
import {
  AGENT_NAME_IDEAS,
  AGENT_NAME_MAX,
  EMBER_PICTURES,
  EMBER_PICTURE_IDS,
  agentNameProblem,
  cleanAgentName,
  emberPictureSrc,
  fillEmberPictures,
  isEmberPicture,
  listNames,
  repeatedPictures,
  suggestAgentName,
  suggestEmberPicture,
} from "./agents";
import {
  addressedSeats,
  councilNames,
  councilProfiles,
  parsePlan,
  type CouncilSeats,
} from "./council";

describe("an agent's name", () => {
  it("keeps letters, digits, spaces, hyphens and apostrophes, and nothing that calls or lists", () => {
    expect(cleanAgentName("  Ash  ")).toBe("Ash");
    expect(cleanAgentName("Mary-Jo O'Neil 2")).toBe("Mary-Jo O'Neil 2");
    expect(cleanAgentName("[Ash]: @you, (x)")).toBe("Ash you x");
    expect(cleanAgentName("Zoë")).toBe("Zoë");
    expect(cleanAgentName("a".repeat(60))).toHaveLength(AGENT_NAME_MAX);
    expect(cleanAgentName(7)).toBe("");
    expect(cleanAgentName("  ...  ")).toBe("");
  });

  it("says in plain words why a name cannot be used", () => {
    expect(agentNameProblem("Ash")).toBeNull();
    expect(agentNameProblem("")).toBe("Every agent needs a name.");
    expect(agentNameProblem("42")).toBe("A name needs at least one letter.");
    expect(agentNameProblem("you")).toBe('"you" already means someone in the room.');
    expect(agentNameProblem("Everyone")).toBe('"Everyone" already means someone in the room.');
    expect(agentNameProblem("ASH", ["Cinder", "ash"])).toBe(
      "Two agents cannot both be called ASH.",
    );
  });

  it("suggests a friendly name nobody has yet", () => {
    expect(suggestAgentName([])).toBe(AGENT_NAME_IDEAS[0]);
    expect(suggestAgentName(["ash", "Cinder"])).toBe("Spark");
    expect(suggestAgentName([...AGENT_NAME_IDEAS])).toBe("Ash 2");
    expect(listNames([])).toBe("");
    expect(listNames(["Ash"])).toBe("Ash");
    expect(listNames(["Ash", "Cinder", "Spark"])).toBe("Ash, Cinder and Spark");
  });
});

describe("Ember's pictures", () => {
  it("is a pool of different pictures, each with a file and words for it", () => {
    expect(EMBER_PICTURES).toHaveLength(14);
    expect(new Set(EMBER_PICTURE_IDS).size).toBe(14);
    expect(new Set(EMBER_PICTURES.map((p) => p.file)).size).toBe(14);
    for (const p of EMBER_PICTURES) {
      expect(p.file).toMatch(/^ember-[a-z-]+\.(webp|png)$/);
      expect(p.alt.length).toBeGreaterThan(5);
    }
    expect(emberPictureSrc("messenger")).toBe("/brand/ember-messenger.png");
    expect(isEmberPicture("forge")).toBe(true);
    expect(isEmberPicture("../secret")).toBe(false);
  });

  it("hands out the first picture nobody wears, and spots a repeat", () => {
    expect(suggestEmberPicture([])).toBe("forge");
    expect(suggestEmberPicture(["forge", "studio"])).toBe("todo");
    expect(repeatedPictures(["forge", "todo", "studio"])).toEqual([]);
    expect(repeatedPictures(["forge", "todo", "forge", "todo", "forge"])).toEqual([
      "forge",
      "todo",
    ]);
  });

  it("fills a full, unique set around the picks that were made", () => {
    // Nothing chosen: the first four, all different.
    const none = fillEmberPictures(["a", "b", "c", "d"], {});
    expect(Object.values(none)).toEqual(["forge", "todo", "studio", "curator"]);
    // A valid pick is kept; a second seat with the same pick, or a pick that is no picture, gets
    // the next free one.
    const some = fillEmberPictures(["a", "b", "c"], { a: "todo", b: "todo", c: "nonsense" });
    expect(some).toEqual({ a: "todo", b: "forge", c: "studio" });
    expect(new Set(Object.values(some)).size).toBe(3);
  });
});

describe("a Council's seats as everyone sees them", () => {
  const seats: CouncilSeats = {
    "claude-code": { mode: "new", name: "Ash", image: "todo" },
    claude: {
      mode: "resume",
      source: { id: "s1", title: "A chat", folder: "/x" },
      name: "Rowan",
      knowsMe: true,
    },
    codex: { mode: "new" },
    "codex-2": { mode: "new", image: "todo", knowsMe: true },
  };

  it("fills in what a seat was not given: its kind's name, a free picture", () => {
    const p = councilProfiles(seats);
    expect(p.map((x) => x.id)).toEqual(["claude-code", "claude", "codex", "codex-2"]);
    expect(p.map((x) => x.name)).toEqual(["Ash", "Rowan", "Codex", "Codex 2"]);
    expect(p.map((x) => x.runsOn)).toEqual(["Claude Code", "Claude", "Codex", "Codex"]);
    // "todo" is Ash's; the second seat that asked for it gets one of its own.
    expect(p.map((x) => x.image)).toEqual(["todo", "forge", "studio", "curator"]);
    expect(new Set(p.map((x) => x.image)).size).toBe(4);
    // One seat knows the owner at most, and only one that was resumed from a chat.
    expect(p.map((x) => x.knowsMe)).toEqual([false, true, false, false]);
  });

  it("a plan step can name a seat by the name it was given", () => {
    const names = councilNames(seats);
    const lineup = [...names.values()];
    const steps = parsePlan(
      [
        "1. [Ash] Write the list",
        "2. [rowan (Claude)] Check the wording",
        "3. Rowan: Say what the owner prefers",
        "4. [Codex 2] Tidy it",
        "5. [Nobody] Not a step",
        "6. [You] Sign it",
      ].join("\n"),
      lineup,
      names,
    );
    expect(steps.map((s) => s.owner)).toEqual([
      "claude-code",
      "claude",
      "claude",
      "codex-2",
      "you",
    ]);
  });

  it("the owner calls a seat by its given name, and the kind names still work", () => {
    const names = councilNames(seats);
    const lineup = [...names.values()];
    const who = (text: string) => addressedSeats(text, lineup, names);
    expect(who("@Ash what do you think?")).toEqual(["claude-code"]);
    expect(who("Rowan, is that right?")).toEqual(["claude"]);
    expect(who("rowan: one more thing")).toEqual(["claude"]);
    // A name in the middle of a sentence is a word, not a call.
    expect(who("I think Ash wrote that.")).toEqual([]);
    expect(who("Not Ashley, though.")).toEqual([]);
    expect(who("@Ash and @Codex 2, compare notes")).toEqual(["claude-code", "codex-2"]);
    expect(who("@Claude Code and @claude")).toEqual(["claude-code", "claude"]);
    expect(who("@everyone go")).toEqual(lineup);
  });
});

describe("pictures for agents whose ids are any words at all", () => {
  it("gives every id a picture of its own, also ids an object would trip over", () => {
    const ids = ["__proto__", "constructor", "toString", "hasOwnProperty", "codex"];
    const filled = fillEmberPictures(ids, {});
    expect(Object.keys(filled)).toEqual(ids);
    expect(Object.values(filled).every(isEmberPicture)).toBe(true);
    expect(new Set(Object.values(filled)).size).toBe(ids.length);
    // Nothing leaked onto every other object.
    expect(({} as Record<string, unknown>).todo).toBeUndefined();
    expect(Object.getPrototypeOf(filled)).toBe(Object.prototype);
    // A pick is kept for such an id too.
    const picked = fillEmberPictures(
      ["constructor", "codex"],
      JSON.parse('{"constructor":"todo","__proto__":"studio"}') as Record<string, unknown>,
    );
    expect(picked).toEqual({ constructor: "todo", codex: "forge" });
    expect(fillEmberPictures(["toString"], {})).toEqual({ toString: "forge" });
  });
});
