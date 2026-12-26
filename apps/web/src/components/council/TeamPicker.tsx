import { useMemo, useState, type ReactNode } from "react";
import { Minus, Plus, User, UsersRound } from "lucide-react";
import {
  COUNCIL_AGENTS,
  canRemoveSeat,
  cleanAgentName,
  councilSeat,
  teamSeats,
  type CouncilSeatHealth,
  type CouncilSeatId,
} from "@dragon-control/core";
import { loadPastChats } from "../../data/council";
import { cx } from "../ui";
import { PastChatPicker } from "./PastChatPicker";
import { AgentBadge, AgentNameField, KnowsMeSwitch, PicturePicker } from "../agents/AgentLook";
import { PopNumber, seatTint, useShake } from "./parts";
import {
  addRefusal,
  seatNameProblem,
  setKnows,
  setSeatChat,
  setSeatName,
  setSeatPicture,
  stepDraft,
  stepHint,
  takenPictures,
  teamStatus,
  type Agents,
  type TeamDraft,
} from "./team";

/**
 * Choosing a team where a project is started (docs/design/COUNCIL.md, "Starting one"): one agent
 * or a team, then how many of each kind. Used by Home's "Start a project", the War Room's "New
 * project" and the Council's own page, so the three never drift apart.
 */

const CHOICES: { value: Agents; name: string; about: string; icon: typeof User }[] = [
  {
    value: "one",
    name: "One agent",
    about: "Claude Code, Codex or Ollama works on it alone, in its own project folder.",
    icon: User,
  },
  {
    value: "team",
    name: "A team (Council)",
    about:
      "Two to six agents each plan it, argue it out, agree on one plan, and do the work once you approve it.",
    icon: UsersRound,
  },
];

/** One agent, or a team: the question a War Room project starts with. */
export function AgentsChoice({
  value,
  onChange,
}: {
  value: Agents;
  onChange: (v: Agents) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="How many agents"
      className="grid gap-3 sm:grid-cols-2"
      data-testid="start-agents"
    >
      {CHOICES.map((c) => {
        const picked = value === c.value;
        return (
          <button
            key={c.value}
            type="button"
            role="radio"
            aria-checked={picked}
            onClick={() => onChange(c.value)}
            className={cx(
              "flex min-h-11 flex-col items-start rounded-xl border p-3 text-left transition-colors duration-150 focus-visible:border-gold focus-visible:outline-none",
              picked
                ? "border-2 border-gold bg-gold/10"
                : "border-line-strong hover:border-gold/50",
            )}
            data-testid={`start-agents-${c.value}`}
          >
            <span className="flex items-center gap-2 font-semibold text-ink">
              <c.icon strokeWidth={1.75} className="h-[18px] w-[18px] text-gold" aria-hidden />
              {c.name}
            </span>
            <span className="mt-1.5 text-[0.8rem] leading-snug text-muted">{c.about}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * A part of a form that opens under the choice that asked for it: it grows into place rather than
 * appearing, and closes the same way, a little quicker. Closed, nothing inside can be reached by
 * keyboard or read by a screen reader. Under reduced motion it just shows. With `stagger`, the
 * team's tiles arrive one just after another each time it opens.
 */
export function Reveal({
  open,
  stagger = false,
  testId,
  children,
}: {
  open: boolean;
  stagger?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <div
      className="team-reveal"
      data-open={open ? "true" : "false"}
      data-stagger={stagger ? "" : undefined}
      inert={!open}
      aria-hidden={!open}
      data-testid={testId}
    >
      <div className="team-reveal-inner">{children}</div>
    </div>
  );
}

const step =
  "flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-line-strong text-ink transition-[color,border-color,transform,opacity] duration-150 hover:border-gold hover:text-gold focus-visible:border-gold focus-visible:text-gold focus-visible:outline-none active:scale-95 disabled:opacity-35 disabled:hover:border-line-strong disabled:hover:text-ink motion-reduce:active:scale-100";

const link =
  "inline-flex min-h-11 items-center rounded-md text-[0.82rem] text-muted underline decoration-line-strong underline-offset-4 transition-colors duration-150 hover:text-gold hover:decoration-gold focus-visible:text-gold focus-visible:decoration-gold focus-visible:outline-none";

/**
 * Who is on the team: a small stepper for each kind of agent (none, one or two; two to six seats
 * in all), then every seat by itself. A plus that cannot add a seat still answers when pressed: it
 * says why in words (12-25, the owner: "explain when he tries a 7th"). Each seat has a name (a friendly one is suggested) and one
 * of Ember's pictures, no two the same. Any seat can join from a past chat, as a copy, and one of
 * those can be marked as the one that knows the owner.
 */
export function TeamSeats({
  draft,
  onChange,
  health,
  pc,
}: {
  draft: TeamDraft;
  onChange: (next: TeamDraft) => void;
  /** Which kinds of agent can take part on the PC the Council runs on. */
  health?: CouncilSeatHealth[] | undefined;
  /** That PC's name. */
  pc?: string | undefined;
}) {
  const [picking, setPicking] = useState<CouncilSeatId | null>(null);
  const loaders = useMemo(
    () => ({ claude: loadPastChats("claude"), codex: loadPastChats("codex") }),
    [],
  );
  const seats = teamSeats(draft.team);
  const pickingLook = picking ? draft.looks[picking] : undefined;
  // Why the last plus he pressed added nobody. Gone as soon as the team changes.
  const [refusal, setRefusal] = useState<{ text: string; n: number } | null>(null);
  const status = useShake<HTMLParagraphElement>(refusal?.n ?? 0);
  const change = (next: TeamDraft) => {
    setRefusal(null);
    onChange(next);
  };

  return (
    // (The War Room has a "grid" class of its own, so the tiles' grid has its own name.)
    <fieldset className="@container min-w-0" data-testid="team-seats">
      <legend className="mb-2 text-[0.85rem] text-muted">Who is on the team?</legend>
      <ul className="team-tiles">
        {COUNCIL_AGENTS.map((a, i) => {
          const n = draft.team[a.agent];
          const h = health?.find((x) => x.agent === a.agent);
          // A kind's tile takes the color of its first seat in this team.
          const at = seats.indexOf(a.id);
          const color = at >= 0 ? seatTint(at) : "var(--color-muted)";
          const full = addRefusal(draft.team, a.agent);
          return (
            <li
              key={a.agent}
              className={cx(
                "team-tile rounded-lg border p-2.5 transition-colors duration-150",
                n > 0 ? "bg-raised/50" : "border-line",
              )}
              style={{
                ["--i" as string]: i,
                ...(n > 0
                  ? { borderColor: `color-mix(in srgb, ${color} 34%, var(--color-line))` }
                  : {}),
              }}
              data-testid={`seat-${a.agent}`}
              data-count={n}
            >
              <div className="flex items-center gap-2">
                <p
                  className={cx(
                    "min-w-0 flex-1 transition-opacity duration-150",
                    (n === 0 || h?.ready === false) && "opacity-60",
                  )}
                >
                  <AgentBadge program={a.agent} className="team-kind" />
                </p>
                <div role="group" aria-label={`How many ${a.name}`} className="flex items-center">
                  <button
                    type="button"
                    className={step}
                    disabled={!canRemoveSeat(draft.team, a.agent)}
                    aria-label={`One fewer ${a.name}`}
                    title={stepHint(draft.team, a.agent, -1)}
                    onClick={() => change(stepDraft(draft, a.agent, -1))}
                    data-testid={`team-less-${a.agent}`}
                  >
                    <Minus aria-hidden strokeWidth={1.75} className="h-4 w-4" />
                  </button>
                  <output
                    aria-live="polite"
                    aria-label={`${n} ${a.name}`}
                    className="w-7 text-center text-[1rem] text-ink"
                    data-testid={`team-count-${a.agent}`}
                  >
                    <PopNumber value={n} />
                  </output>
                  {/* Not switched off when the team is full: pressing it says why. */}
                  <button
                    type="button"
                    className={cx(
                      step,
                      full && "opacity-35 hover:border-line-strong hover:text-ink",
                    )}
                    aria-disabled={full ? true : undefined}
                    aria-label={`One more ${a.name}`}
                    title={stepHint(draft.team, a.agent, 1)}
                    onClick={() =>
                      full
                        ? setRefusal({ text: full, n: (refusal?.n ?? 0) + 1 })
                        : change(stepDraft(draft, a.agent, 1))
                    }
                    data-testid={`team-more-${a.agent}`}
                  >
                    <Plus aria-hidden strokeWidth={1.75} className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <p className="mt-1 text-[0.78rem] leading-snug text-muted">{a.about}</p>
              {n > 0 && h?.ready === false && (
                <p className="mt-1 text-[0.8rem] leading-snug text-warn" role="status">
                  Sitting out: {h.reason}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <p
        ref={status}
        className="mt-2 text-[0.8rem] leading-relaxed text-faint"
        role="status"
        data-testid="team-status"
      >
        {teamStatus(draft.team)}
        {pc ? ` They run on ${pc}, on your own Claude and ChatGPT sign-ins there.` : ""}
      </p>
      {refusal && (
        <p
          className="council-reveal mt-1 text-[0.85rem] leading-snug text-amber"
          role="alert"
          data-testid="team-full"
        >
          {refusal.text}
        </p>
      )}

      <p className="mt-4 mb-2 text-[0.85rem] text-muted" id="team-names-label">
        Their names and pictures
      </p>
      <ul className="space-y-2" aria-labelledby="team-names-label" data-testid="team-chats">
        {seats.map((id, at) => {
          const seat = councilSeat(id);
          // Each seat's own color, as its room will show it.
          const tint = seatTint(at);
          const look = draft.looks[id];
          if (!look) return null;
          const chat = draft.chats[id];
          const shown = cleanAgentName(look.name) || seat.name;
          const problem = seatNameProblem(draft, id);
          return (
            <li
              key={id}
              className="council-reveal rounded-lg border border-line bg-raised/40 p-2.5"
              data-testid={`seat-row-${id}`}
            >
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <PicturePicker
                  value={look.image}
                  onChange={(image) => onChange(setSeatPicture(draft, id, image))}
                  taken={takenPictures(draft, id)}
                  program={seat.agent}
                  tint={tint}
                  who={shown}
                  testId={`seat-picture-${id}`}
                />
                <AgentNameField
                  value={look.name}
                  onChange={(name) => onChange(setSeatName(draft, id, name))}
                  label={`Name of the ${seat.name} seat`}
                  invalid={Boolean(problem)}
                  testId={`seat-name-${id}`}
                />
                <AgentBadge program={seat.agent} tint={tint} />
              </div>
              {problem && (
                <p className="mt-1.5 text-[0.8rem] leading-snug text-bad" role="alert">
                  {problem}
                </p>
              )}
              {chat ? (
                <div className="council-reveal mt-1.5">
                  <p
                    className="text-[0.8rem] leading-snug break-words text-muted"
                    data-testid="seat-chat"
                  >
                    Resumes &ldquo;{chat.title}&rdquo;. Joins as a copy; your original chat stays as
                    it is.
                  </p>
                  <KnowsMeSwitch
                    checked={draft.knows === id}
                    onChange={(on) => onChange(setKnows(draft, on ? id : undefined))}
                    who={shown}
                    testId={`seat-knows-${id}`}
                  />
                  <button
                    type="button"
                    className={link}
                    onClick={() => onChange(setSeatChat(draft, id))}
                    data-testid={`seat-new-${id}`}
                  >
                    Start it new instead
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className={link}
                  onClick={() => setPicking(id)}
                  data-testid={`seat-resume-${id}`}
                >
                  Resume a past chat
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {picking && (
        <PastChatPicker
          who={cleanAgentName(pickingLook?.name) || councilSeat(picking).name}
          program={councilSeat(picking).cli === "codex" ? "Codex" : "Claude Code"}
          load={loaders[councilSeat(picking).cli]}
          onClose={() => setPicking(null)}
          onPick={(chat) => {
            onChange(setSeatChat(draft, picking, chat));
            setPicking(null);
          }}
        />
      )}
    </fieldset>
  );
}
