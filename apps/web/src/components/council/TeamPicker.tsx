import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown, Minus, Plus, User, UsersRound } from "lucide-react";
import {
  COUNCIL_AGENTS,
  canAddSeat,
  canRemoveSeat,
  councilSeat,
  teamSeats,
  type CouncilSeatHealth,
  type CouncilSeatId,
} from "@dragon-control/core";
import { loadPastChats } from "../../data/council";
import { cx } from "../ui";
import { PastChatPicker } from "./PastChatPicker";
import { PopNumber, SeatAvatar, speakerColor } from "./parts";
import { setSeatChat, stepDraft, stepHint, teamStatus, type Agents, type TeamDraft } from "./team";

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
      "Two to four agents each plan it, argue it out, agree on one plan, and do the work once you approve it.",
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
 * Who is on the team: a small stepper for each kind of agent (none, one or two; two to four seats
 * in all). One step further, for anyone who wants it: any seat can join from a past chat, as a
 * copy. That part stays folded until asked for, and stays open once a seat has a chat.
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
  const [asked, setAsked] = useState(false);
  const loaders = useMemo(
    () => ({ claude: loadPastChats("claude"), codex: loadPastChats("codex") }),
    [],
  );
  const seats = teamSeats(draft.team);
  const resuming = seats.some((id) => draft.chats[id]);
  const chatsOpen = asked || resuming;

  return (
    // (The War Room has a "grid" class of its own, so the tiles' grid has its own name.)
    <fieldset className="@container min-w-0" data-testid="team-seats">
      <legend className="mb-2 text-[0.85rem] text-muted">Who is on the team?</legend>
      <ul className="team-tiles">
        {COUNCIL_AGENTS.map((a, i) => {
          const n = draft.team[a.agent];
          const h = health?.find((x) => x.agent === a.agent);
          const color = speakerColor(a.id);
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
                <SeatAvatar who={a.id} size="sm" off={n === 0 || h?.ready === false} />
                <p
                  className={cx(
                    "min-w-0 flex-1 truncate text-[0.95rem] leading-tight transition-opacity duration-150",
                    n === 0 && "opacity-60",
                  )}
                  style={{ color }}
                >
                  {a.name}
                </p>
                <div role="group" aria-label={`How many ${a.name}`} className="flex items-center">
                  <button
                    type="button"
                    className={step}
                    disabled={!canRemoveSeat(draft.team, a.agent)}
                    aria-label={`One fewer ${a.name}`}
                    title={stepHint(draft.team, a.agent, -1)}
                    onClick={() => onChange(stepDraft(draft, a.agent, -1))}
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
                  <button
                    type="button"
                    className={step}
                    disabled={!canAddSeat(draft.team, a.agent)}
                    aria-label={`One more ${a.name}`}
                    title={stepHint(draft.team, a.agent, 1)}
                    onClick={() => onChange(stepDraft(draft, a.agent, 1))}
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
        className="mt-2 text-[0.8rem] leading-relaxed text-faint"
        role="status"
        data-testid="team-status"
      >
        {teamStatus(draft.team)}
        {pc ? ` They run on ${pc}, on your own Claude and ChatGPT sign-ins there.` : ""}
      </p>

      {resuming ? (
        // Once a seat has a chat, the list stays in view: folding it away would hide a choice.
        <p className="flex min-h-11 items-center text-[0.82rem] text-muted">
          Joining from a past chat, as a copy
        </p>
      ) : (
        <button
          type="button"
          className={link}
          aria-expanded={chatsOpen}
          onClick={() => setAsked((v) => !v)}
          data-testid="team-chats-toggle"
        >
          Resume a past chat as a copy
          <ChevronDown
            aria-hidden
            strokeWidth={1.75}
            className={cx(
              "ml-1 h-4 w-4 transition-transform duration-150 motion-reduce:transition-none",
              chatsOpen && "rotate-180",
            )}
          />
        </button>
      )}
      <Reveal open={chatsOpen} testId="team-chats">
        <ul className="space-y-1">
          {seats.map((id) => {
            const seat = councilSeat(id);
            const chat = draft.chats[id];
            return (
              <li key={id} data-testid={`seat-row-${id}`}>
                <div className="flex items-center gap-2.5">
                  <SeatAvatar who={id} size="sm" />
                  <span className="min-w-0 flex-1 truncate text-[0.85rem] text-ink">
                    {seat.name}
                  </span>
                  {chat ? (
                    <button
                      type="button"
                      className={link}
                      onClick={() => onChange(setSeatChat(draft, id))}
                      data-testid={`seat-new-${id}`}
                    >
                      Start it new instead
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={link}
                      onClick={() => setPicking(id)}
                      data-testid={`seat-resume-${id}`}
                    >
                      Pick a chat
                    </button>
                  )}
                </div>
                {chat && (
                  <p
                    className="council-reveal -mt-1.5 pb-1.5 pl-[2.375rem] text-[0.8rem] leading-snug break-words text-muted"
                    data-testid="seat-chat"
                  >
                    Resumes &ldquo;{chat.title}&rdquo;. Joins as a copy; your original chat stays as
                    it is.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </Reveal>
      {picking && (
        <PastChatPicker
          who={councilSeat(picking).name}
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
