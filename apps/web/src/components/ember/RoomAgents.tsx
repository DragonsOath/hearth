import { createContext, useContext, useState } from "react";
import {
  agentNameProblem,
  cleanAgentName,
  isAgentProgram,
  isEmberPicture,
  fillEmberPictures,
  type AgentProgram,
  type EmberPictureId,
} from "@dragon-control/core";
import {
  AgentBadge,
  AgentNameField,
  AgentPicture,
  KnowsMeSwitch,
  KnowsYouMark,
  PicturePicker,
} from "../agents/AgentLook";
import { Button, Sheet } from "../ui";
import type { EmberConfig } from "./engine";

/**
 * Who the War Room's agents are, the same way a Council's seats are (components/agents): each AI
 * has a name the owner can change, one of Ember's pictures, and a badge for what it runs on, shown
 * on every message it writes. They are the same agents in every project. In a project, one of them
 * can be the one that knows the owner (the AI resumed there from a chat that holds their
 * background).
 */

export interface RoomAgentLook {
  /** The engine's id: "claude-code", "codex", "ollama". */
  engine: string;
  /** What its program is called, which is how its messages are labelled when they are stored. */
  label: string;
  name: string;
  image: EmberPictureId;
  program: AgentProgram;
  /** It knows the owner in the open project. */
  knows: boolean;
}

/** The agents of a War Room, from what the server says (older servers send no names: defaults). */
export function roomAgents(cfg: EmberConfig | null, project?: string): RoomAgentLook[] {
  if (!cfg) return [];
  const keys = Object.keys(cfg.engines);
  const images = fillEmberPictures(
    keys,
    Object.fromEntries(keys.map((k) => [k, cfg.engines[k]?.image])),
  );
  const knows = project ? cfg.projects[project]?.knows : undefined;
  return keys.map((engine) => {
    const e = cfg.engines[engine]!;
    return {
      engine,
      label: e.label,
      name: cleanAgentName(e.name) || e.label,
      image: isEmberPicture(e.image) ? e.image : images[engine]!,
      program: isAgentProgram(e.program)
        ? e.program
        : isAgentProgram(engine)
          ? engine
          : "claude-code",
      knows: knows === engine,
    };
  });
}

/**
 * The agent that wrote a stored message, from the message's own label ("Claude Code · sonnet"),
 * with whatever follows the program's name (the model, a note). Undefined for a message no agent
 * of this room wrote (Ember in the Lair, a quick answer).
 */
export function agentOfMeta(
  agents: readonly RoomAgentLook[],
  meta: string | null | undefined,
): { agent: RoomAgentLook; rest: string } | undefined {
  const [first = "", ...more] = (meta ?? "").split(" · ");
  const agent = agents.find((a) => a.label === first.trim());
  return agent ? { agent, rest: more.join(" · ").trim() } : undefined;
}

const RoomAgentsContext = createContext<readonly RoomAgentLook[]>([]);
export const RoomAgentsProvider = RoomAgentsContext.Provider;
export const useRoomAgents = (): readonly RoomAgentLook[] => useContext(RoomAgentsContext);

/** The line over an agent's message: its name, what it runs on, and the rest (the model). */
export function AgentWho({ agent, rest }: { agent: RoomAgentLook; rest?: string }) {
  return (
    <span className="room-who" data-testid="room-message-head" data-engine={agent.engine}>
      <span className="room-who-name" data-testid="room-message-name">
        {agent.name}
      </span>
      <AgentBadge program={agent.program} />
      {agent.knows && <KnowsYouMark />}
      {rest && <span className="room-who-rest">{rest}</span>}
    </span>
  );
}

/** An agent's picture beside its message. */
export function RoomAgentPicture({ agent }: { agent: RoomAgentLook }) {
  return (
    <span className="msg-pic shrink-0" data-testid="message-picture-ai" data-engine={agent.engine}>
      <AgentPicture image={agent.image} program={agent.program} size="sm" />
    </span>
  );
}

/**
 * The War Room's agents, to name and to give a picture: one row each. A change is kept as it is
 * made, and a name or a picture another agent has is refused in words.
 */
export function RoomAgentsSheet({
  agents,
  onSave,
  onForget,
  onClose,
}: {
  agents: readonly RoomAgentLook[];
  /** Keeps one change; resolves with why it was refused, or null. */
  onSave: (
    engine: string,
    change: { name?: string; image?: EmberPictureId },
  ) => Promise<string | null>;
  /** The agent that knows the owner in the open project stops being it. */
  onForget: () => void;
  onClose: () => void;
}) {
  // What is typed in each name box, by the agent's id. A Map, so any id is only ever a key.
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map());
  const typeName = (engine: string, name: string) => setNames((v) => new Map(v).set(engine, name));
  const [problem, setProblem] = useState<{ engine: string; why: string } | null>(null);
  const save = async (engine: string, change: { name?: string; image?: EmberPictureId }) => {
    const why = await onSave(engine, change);
    setProblem(why ? { engine, why } : null);
    return !why;
  };
  return (
    <Sheet label="The War Room's agents" eyebrow="War Room" title="Your agents" onClose={onClose}>
      <div data-testid="room-agents" className="council-solid -mx-6 -mt-2 -mb-8 px-6 pt-2 pb-8">
        <p className="text-[0.9rem] leading-relaxed text-muted">
          Give each agent a name and a picture. Both show on every message it writes, with a badge
          for what it runs on. They are the same agents in every project. An agent that knows you in
          this project is marked when you resume a past chat for it.
        </p>
        <ul className="mt-4 space-y-2">
          {agents.map((a) => {
            const typed = names.get(a.engine) ?? a.name;
            const others = agents.filter((x) => x.engine !== a.engine);
            const taken: Partial<Record<EmberPictureId, string>> = {};
            for (const o of others) taken[o.image] = o.name;
            const unfit =
              problem?.engine === a.engine
                ? problem.why
                : typed !== a.name
                  ? agentNameProblem(
                      typed,
                      others.flatMap((o) => [o.name, o.label]),
                    )
                  : null;
            return (
              <li
                key={a.engine}
                className="rounded-lg border border-line bg-raised/40 p-2.5"
                data-testid={`room-agent-${a.engine}`}
              >
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                  <PicturePicker
                    value={a.image}
                    onChange={(image) => void save(a.engine, { image })}
                    taken={taken}
                    program={a.program}
                    who={a.name}
                    testId={`room-agent-picture-${a.engine}`}
                  />
                  <AgentNameField
                    value={typed}
                    onChange={(name) => {
                      typeName(a.engine, name);
                      if (problem?.engine === a.engine) setProblem(null);
                    }}
                    onCommit={() => {
                      const next = cleanAgentName(typed);
                      if (!next || next === a.name) {
                        typeName(a.engine, a.name);
                        if (!next) setProblem(null);
                        return;
                      }
                      void save(a.engine, { name: next }).then((ok) => {
                        if (ok) typeName(a.engine, next);
                      });
                    }}
                    label={`Name of the ${a.label} agent`}
                    invalid={Boolean(unfit)}
                    testId={`room-agent-name-${a.engine}`}
                  />
                  <AgentBadge program={a.program} />
                </div>
                {a.knows && (
                  <KnowsMeSwitch
                    checked
                    onChange={(on) => {
                      if (!on) onForget();
                    }}
                    who={a.name}
                    testId={`room-agent-knows-${a.engine}`}
                  />
                )}
                {unfit && (
                  <p className="mt-1.5 text-[0.8rem] leading-snug text-bad" role="alert">
                    {unfit}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        <div className="mt-5 flex justify-end">
          <Button tone="primary" onClick={onClose} data-testid="room-agents-done">
            Done
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
