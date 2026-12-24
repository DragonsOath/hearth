import {
  AGENT_PROGRAM_NAMES,
  agentNameProblem,
  cleanAgentName,
  fillEmberPictures,
  isAgentProgram,
  isEmberPicture,
  listNames,
  type AgentProgram,
  type EmberPictureId,
} from "@dragon-control/core";
import type { EngineStore } from "./store";

/**
 * Who the War Room's agents are (the same idea as a Council's seats, packages/core/src/agents.ts):
 * each of its AIs (Claude Code, Codex, Ollama) has a name the owner can change and one of Ember's
 * pictures, no two the same. They are the same agents in every project. One of them per project
 * can be the one that knows the owner: the AI whose conversation there was resumed from a past
 * chat that holds their background.
 *
 * Nothing changes for a War Room nobody touched: an agent is called what its program is called
 * until the owner names it, and no agent is told anything new until there is something to tell.
 */

export class AgentError extends Error {}

export interface RoomAgent {
  /** The engine's own id: "claude-code", "codex", "ollama". */
  engine: string;
  /** What it runs on, for its badge. */
  program: AgentProgram;
  /** The program's name ("Claude Code"), which is also the agent's name until it is given one. */
  label: string;
  name: string;
  image: EmberPictureId;
}

type Kept = Record<string, { name?: string; image?: string }>;

const KEY = "agents";
const knowsKey = (slug: string) => `knows:${slug}`;

export class RoomAgents {
  constructor(
    private readonly store: EngineStore,
    /** The engines there are, with what each is called. */
    private readonly engines: () => Record<string, { label: string }>,
  ) {}

  /** Every agent, in the engines' own order, each with a name and a picture of its own. */
  list(): RoomAgent[] {
    const kept = this.store.setting<Kept>(KEY, {});
    const engines = this.engines();
    const order = Object.keys(engines);
    const images = fillEmberPictures(
      order,
      Object.fromEntries(order.map((k) => [k, kept[k]?.image])),
    );
    return order.map((engine) => ({
      engine,
      program: isAgentProgram(engine) ? engine : "claude-code",
      label: engines[engine]!.label,
      name: cleanAgentName(kept[engine]?.name) || engines[engine]!.label,
      image: images[engine]!,
    }));
  }

  /** Changes one agent's name, picture or both. Refuses, in plain words, what cannot be told apart. */
  set(engine: string, change: { name?: unknown; image?: unknown }): RoomAgent[] {
    const all = this.list();
    const me = all.find((a) => a.engine === engine);
    if (!me) throw new AgentError("There is no such agent in the War Room.");
    const others = all.filter((a) => a.engine !== engine);
    let { name, image } = me;
    if (change.name !== undefined) {
      name = cleanAgentName(change.name);
      const problem = agentNameProblem(
        name,
        // Another agent's own name, and what its program is called, are both taken.
        others.flatMap((a) => [a.name, a.label]),
      );
      if (problem) throw new AgentError(problem);
    }
    if (change.image !== undefined) {
      if (!isEmberPicture(change.image))
        throw new AgentError("That picture is not one of Ember's.");
      const worn = others.find((a) => a.image === change.image);
      if (worn)
        throw new AgentError(`${worn.name} already wears that picture. Pick another for one.`);
      image = change.image;
    }
    const kept = this.store.setting<Kept>(KEY, {});
    // Every agent's picture is written down the first time one changes, so the rest keep theirs.
    const next: Kept = Object.fromEntries(
      all.map((a) => [
        a.engine,
        {
          ...(kept[a.engine]?.name ? { name: kept[a.engine]!.name! } : {}),
          image: a.image,
        },
      ]),
    );
    // Written under the id from Hearth's own list of agents, not the one the request sent: they
    // are the same letters here, and only the first can never be a name the browser made up.
    next[me.engine] = { ...(name !== me.label ? { name } : {}), image };
    this.store.setSetting(KEY, next);
    return this.list();
  }

  /** The agent that knows the owner in this project (its engine id), or null. */
  knower(slug: string): string | null {
    const engine = this.store.setting<string | null>(knowsKey(slug), null);
    return engine && this.engines()[engine] ? engine : null;
  }

  /** Marks the agent that knows the owner in this project, or nobody (null). */
  setKnower(slug: string, engine: string | null): void {
    this.store.setSetting(knowsKey(slug), engine);
  }

  /** The name an agent's messages go under, from what its program is called ("Claude Code"). */
  nameOf(label: string): string {
    return this.list().find((a) => a.label === label)?.name ?? label;
  }

  /**
   * What an agent is told at the start of a turn about who is who: its own name, the others', and
   * which of them knows the owner. Empty while every agent goes by its program's name and nobody
   * in the project knows the owner, so a War Room nobody changed sends exactly what it always did.
   */
  note(slug: string, engine: string): string {
    const all = this.list();
    const me = all.find((a) => a.engine === engine);
    if (!me) return "";
    const knower = all.find((a) => a.engine === this.knower(slug));
    const named = all.some((a) => a.name !== a.label);
    if (!named && !knower) return "";
    const runsOn = (a: RoomAgent) =>
      a.name === a.label ? a.name : `${a.name} (${AGENT_PROGRAM_NAMES[a.program]})`;
    const others = all.filter((a) => a.engine !== engine);
    const lines = [
      named
        ? `In this War Room you are ${me.name}${me.name === me.label ? "" : `, the ${me.label} agent`}. The owner also works here with ${listNames(others.map(runsOn))}, and may call any of you by name. What the others said is in this project's conversation.`
        : "",
      knower
        ? knower.engine === engine
          ? "You know the owner. The chat this conversation was resumed from holds their background: their history, what they are qualified to do, and what has got in their way. Use it so they never have to explain themselves again, and offer what bears on the task without being asked. When you do not know something about them, say so: never guess about the owner."
          : `${knower.name} knows the owner: it holds their background from an earlier chat. When you need to know something about the owner (their history, qualifications, limits or preferences), do not guess and do not ask them to explain themselves again. Look for it in what ${knower.name} said in this project's conversation, and if it is not there, say what you need and ask the owner to put the question to ${knower.name}.`
        : "",
    ].filter(Boolean);
    return lines.join("\n");
  }
}
