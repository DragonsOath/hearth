import {
  COUNCIL_DEFAULT_TEAM,
  COUNCIL_TEAM,
  COUNCIL_TEXT_MAX,
  canAddSeat,
  canRemoveSeat,
  councilSeat,
  stepTeam,
  teamProblem,
  teamSeats,
  teamSize,
  type CouncilAgent,
  type CouncilSeatId,
  type CouncilSummary,
  type CouncilTeam,
  type PastChat,
  type ProjectColor,
} from "@dragon-control/core";
import type { NewCouncilInput, SeatChoice } from "../../data/council";

/**
 * Choosing a Council's team where a project is started (Home's "Start a project", the War Room's
 * "New project", and the Council's own page): how many of each kind of agent, and which seats
 * join from a past chat. Nothing here touches the screen, so the rules can be tested on their own.
 */

/** One AI in a project folder (today's War Room project), or a team of them in a Council. */
export type Agents = "one" | "team";

export interface TeamDraft {
  /** How many of each kind. */
  team: CouncilTeam;
  /** The past chat a seat joins from (as a copy), for the seats that have one. */
  chats: Partial<Record<CouncilSeatId, PastChat>>;
}

/** One of each, every seat starting new. */
export const newTeamDraft = (): TeamDraft => ({ team: { ...COUNCIL_DEFAULT_TEAM }, chats: {} });

/**
 * One more or one fewer of a kind. A step the rules do not allow changes nothing, and a seat that
 * leaves takes its past chat with it (it would otherwise come back on a seat the owner did not
 * choose it for).
 */
export function stepDraft(draft: TeamDraft, agent: CouncilAgent, by: 1 | -1): TeamDraft {
  const team = stepTeam(draft.team, agent, by);
  const seats = teamSeats(team);
  const chats: TeamDraft["chats"] = {};
  for (const id of seats) if (draft.chats[id]) chats[id] = draft.chats[id];
  return { team, chats };
}

/** A seat joins from a past chat, or goes back to starting new (`chat` left out). */
export function setSeatChat(draft: TeamDraft, seat: CouncilSeatId, chat?: PastChat): TeamDraft {
  if (!teamSeats(draft.team).includes(seat)) return draft;
  const chats = { ...draft.chats };
  if (chat) chats[seat] = chat;
  else delete chats[seat];
  return { ...draft, chats };
}

/** Each seat's choice as the server takes it: a new chat, or a copy of a past one. */
export function seatChoices(draft: TeamDraft): Partial<Record<CouncilSeatId, SeatChoice>> {
  const out: Partial<Record<CouncilSeatId, SeatChoice>> = {};
  for (const id of teamSeats(draft.team)) {
    const chat = draft.chats[id];
    out[id] = chat ? { mode: "resume", session: chat.id } : { mode: "new" };
  }
  return out;
}

/** "Claude Code, Claude Code 2 and ChatGPT". */
export function teamNames(team: Readonly<CouncilTeam>): string {
  const names = teamSeats(team).map((id) => councilSeat(id).name);
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
    : (names[0] ?? "Nobody yet");
}

/** The line under the steppers: how full the team is, and what that means for the buttons. */
export function teamStatus(team: Readonly<CouncilTeam>): string {
  const size = teamSize(team);
  const count = `${size} of ${COUNCIL_TEAM.max} seats`;
  if (size >= COUNCIL_TEAM.max) return `${count}. Take one away to add another.`;
  if (size <= COUNCIL_TEAM.min) return `${count}. A team needs at least ${COUNCIL_TEAM.min}.`;
  return `${count}.`;
}

/** Why the plus or the minus of one kind is switched off, for its tooltip. */
export function stepHint(team: Readonly<CouncilTeam>, agent: CouncilAgent, by: 1 | -1): string {
  const name = councilSeat(agent).name;
  if (by === 1) {
    if (canAddSeat(team, agent)) return `One more ${name}`;
    return team[agent] >= COUNCIL_TEAM.perAgent
      ? `Two ${name} seats is the most`
      : `The team is full at ${COUNCIL_TEAM.max}`;
  }
  if (canRemoveSeat(team, agent)) return `One fewer ${name}`;
  return team[agent] === 0 ? `No ${name} in the team` : `A team needs at least ${COUNCIL_TEAM.min}`;
}

/**
 * The Council a "Start a project" form asks for: the project's name is its title, and its
 * description is the task (the name itself, when no description was given). It is made but not
 * started: the room opens first, so nothing runs until the owner presses Start there.
 */
export function councilFromProject(o: {
  name: string;
  about: string;
  draft: TeamDraft;
  color?: ProjectColor | undefined;
}): NewCouncilInput {
  const title = o.name.trim().slice(0, COUNCIL_TEXT_MAX.title);
  const task = (o.about.trim() || o.name.trim()).slice(0, COUNCIL_TEXT_MAX.task);
  return {
    title,
    task,
    background: "",
    team: { ...o.draft.team },
    seats: seatChoices(o.draft),
    ...(o.color ? { color: o.color } : {}),
    start: false,
  };
}

/** What stops the form, in plain words, or null when it can be sent. */
export function startProblem(o: { name: string; agents: Agents; draft: TeamDraft }): string | null {
  if (!o.name.trim()) return "Give it a name.";
  return o.agents === "team" ? teamProblem(o.draft.team) : null;
}

/**
 * Where a Council's project sits among Home's cards (lower comes first, on the same scale as the
 * other projects there): one that waits for the owner first, one that is working next, one not
 * started with the planned work, and a finished one last, so it gives its spot to what is live.
 */
export function councilHomeRank(c: Pick<CouncilSummary, "phase" | "running">): number {
  if (c.running) return 2;
  switch (c.phase) {
    // The plan waits for a decision, or a step or an approval is the owner's.
    case "review":
    case "doing":
      return 1;
    case "draft":
      return 3;
    case "done":
      return 6;
    // Stopped in the middle of the discussion.
    default:
      return 5;
  }
}
