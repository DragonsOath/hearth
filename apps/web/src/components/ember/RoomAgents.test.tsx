import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentWho, agentOfMeta, roomAgents } from "./RoomAgents";
import type { EmberConfig } from "./engine";

// The War Room's agents: who wrote a message has to be plain on the message itself.

const cfg = (engines: EmberConfig["engines"], knows?: string): EmberConfig => ({
  projects: { garden: { slug: "garden", ...(knows ? { knows } : {}) }, shed: { slug: "shed" } },
  engines,
  routing: {},
  voice: {},
});

const named = cfg(
  {
    "claude-code": {
      label: "Claude Code",
      enabled: true,
      name: "Ash",
      image: "forge",
      program: "claude-code",
    },
    codex: { label: "Codex", enabled: true, name: "Cinder", image: "messenger", program: "codex" },
    ollama: { label: "Ollama", enabled: false, name: "Ollama", image: "studio", program: "ollama" },
  },
  "codex",
);

const words = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("the War Room's agents", () => {
  it("each has a name, a picture of its own and what it runs on", () => {
    expect(roomAgents(named, "garden").map((a) => [a.name, a.program, a.image, a.knows])).toEqual([
      ["Ash", "claude-code", "forge", false],
      ["Cinder", "codex", "messenger", true],
      ["Ollama", "ollama", "studio", false],
    ]);
    // Who knows the owner is a matter of the project that is open.
    expect(roomAgents(named, "shed").some((a) => a.knows)).toBe(false);
    expect(roomAgents(null)).toEqual([]);
  });

  it("a Hearth that sends no names yet still gives each agent its program's name and a picture", () => {
    const old = cfg({
      "claude-code": { label: "Claude Code", enabled: true },
      codex: { label: "Codex", enabled: true },
      ollama: { label: "Ollama", enabled: false },
    });
    const agents = roomAgents(old, "garden");
    expect(agents.map((a) => a.name)).toEqual(["Claude Code", "Codex", "Ollama"]);
    expect(agents.map((a) => a.program)).toEqual(["claude-code", "codex", "ollama"]);
    expect(new Set(agents.map((a) => a.image)).size).toBe(3);
  });

  it("finds who wrote a stored message from its label, and keeps the rest of it", () => {
    const agents = roomAgents(named, "garden");
    expect(agentOfMeta(agents, "Codex · gpt-5")).toMatchObject({
      agent: { name: "Cinder" },
      rest: "gpt-5",
    });
    expect(agentOfMeta(agents, "Claude Code")).toMatchObject({ agent: { name: "Ash" }, rest: "" });
    // Not one of this room's agents: Ember in the Lair, a quick answer, nothing at all.
    expect(agentOfMeta(agents, "EMBER · THE LAIR")).toBeUndefined();
    expect(agentOfMeta(agents, "quick · routing reason")).toBeUndefined();
    expect(agentOfMeta(agents, null)).toBeUndefined();
  });

  it("a message says who wrote it: the name, a badge in words, the mark, then the model", () => {
    const [ash, cinder] = roomAgents(named, "garden");
    const a = renderToStaticMarkup(<AgentWho agent={ash!} rest="sonnet" />);
    expect(words(a)).toBe("Ash Runs on Claude Code sonnet");
    expect(a).toContain('data-program="claude-code"');
    const c = renderToStaticMarkup(<AgentWho agent={cinder!} />);
    expect(words(c)).toBe("Cinder Runs on Codex Knows you");
    expect(c).toContain('data-engine="codex"');
  });
});
