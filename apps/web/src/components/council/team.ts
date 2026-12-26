import {
  COUNCIL_DEFAULT_TEAM,
  COUNCIL_TEAM,
  COUNCIL_TEXT_MAX,
  agentNameProblem,
  canAddSeat,
  canRemoveSeat,
  cleanAgentName,
  councilSeat,
  stepTeam,
  suggestAgentName,
  suggestEmberPicture,
  teamFullReason,
  teamProblem,
  teamSeats,
  teamSize,
  type CouncilAgent,
  type CouncilSeatId,
  type CouncilSeats,
  type CouncilSummary,
  type CouncilTeam,
  type EmberPictureId,
  type PastChat,
  type ProjectColor,
} from "@dragon-control/core";
import type { NewCouncilInput, SeatChoice } from "../../data/council";

/**
 * Choosing a Council's team where a project is started (Home's "Start a project", the War Room's
 * "New project", and the Council's own page): how many of each kind of agent, what each seat is
 * called and which of Ember's pictures it wears, which seats join from a past chat, and which one
 * of those knows the owner. Nothing here touches the screen, so the rules can be tested on their
 * own.
 */

/** One AI in a project folder (today's War Room project), or a team of them in a Council. */
export type Agents = "one" | "team";

/** What a seat is called and which picture it wears. */
export interface SeatLook {
  /** As typed: it is tidied (cleanAgentName) when the form is sent. */
  name: string;
  image: EmberPictureId;
}

export interface TeamDraft {
  /** How many of each kind. */
  team: CouncilTeam;
  /** The past chat a seat joins from (as a copy), for the seats that have one. */
  chats: Partial<Record<CouncilSeatId, PastChat>>;
  /** Every seat's name and picture: a friendly suggestion until the owner changes it. */
  looks: Partial<Record<CouncilSeatId, SeatLook>>;
  /** The seat that knows the owner: one at most, and only one that joins from a past chat. */
  knows?: CouncilSeatId | undefined;
}

/**
 * A name and a picture for every seat of a team: what a seat already has is kept, and a new seat
 * gets the first friendly name and the first picture nobody in the team has.
 */
function withLooks(team: CouncilTeam, had: TeamDraft["looks"]): TeamDraft["looks"] {
  const seats = teamSeats(team);
  const looks: TeamDraft["looks"] = {};
  for (const id of seats) if (had[id]) looks[id] = had[id];
  for (const id of seats) {
    if (looks[id]) continue;
    const taken = Object.values(looks);
    looks[id] = {
      name: suggestAgentName(taken.map((l) => l.name)),
      image: suggestEmberPicture(taken.map((l) => l.image)),
    };
  }
  return looks;
}

/** One of each, every seat starting new, each with a suggested name and its own picture. */
export const newTeamDraft = (): TeamDraft => {
  const team = { ...COUNCIL_DEFAULT_TEAM };
  return { team, chats: {}, looks: withLooks(team, {}) };
};

/**
 * One more or one fewer of a kind. A step the rules do not allow changes nothing, and a seat that
 * leaves takes its past chat with it (it would otherwise come back on a seat the owner did not
 * choose it for). Its name and picture go back to the pool.
 */
export function stepDraft(draft: TeamDraft, agent: CouncilAgent, by: 1 | -1): TeamDraft {
  const team = stepTeam(draft.team, agent, by);
  const seats = teamSeats(team);
  const chats: TeamDraft["chats"] = {};
  for (const id of seats) if (draft.chats[id]) chats[id] = draft.chats[id];
  const knows = draft.knows && chats[draft.knows] ? draft.knows : undefined;
  return { team, chats, looks: withLooks(team, draft.looks), ...(knows ? { knows } : {}) };
}

/**
 * A seat joins from a past chat, or goes back to starting new (`chat` left out). A seat that
 * starts new cannot be the one that knows the owner: the mark goes with its chat.
 */
export function setSeatChat(draft: TeamDraft, seat: CouncilSeatId, chat?: PastChat): TeamDraft {
  if (!teamSeats(draft.team).includes(seat)) return draft;
  const chats = { ...draft.chats };
  if (chat) chats[seat] = chat;
  else delete chats[seat];
  const knows = draft.knows && chats[draft.knows] ? draft.knows : undefined;
  return { team: draft.team, chats, looks: draft.looks, ...(knows ? { knows } : {}) };
}

/** A seat's name as the owner types it. */
export function setSeatName(draft: TeamDraft, seat: CouncilSeatId, name: string): TeamDraft {
  const look = draft.looks[seat];
  if (!look) return draft;
  return { ...draft, looks: { ...draft.looks, [seat]: { ...look, name } } };
}

/** A seat's picture. One another seat wears is not taken: every seat keeps its own. */
export function setSeatPicture(
  draft: TeamDraft,
  seat: CouncilSeatId,
  image: EmberPictureId,
): TeamDraft {
  const look = draft.looks[seat];
  if (!look || takenPictures(draft, seat)[image]) return draft;
  return { ...draft, looks: { ...draft.looks, [seat]: { ...look, image } } };
}

/** The pictures the other seats wear, with each wearer's name (for the picture chooser). */
export function takenPictures(
  draft: TeamDraft,
  seat: CouncilSeatId,
): Partial<Record<EmberPictureId, string>> {
  const out: Partial<Record<EmberPictureId, string>> = {};
  for (const id of teamSeats(draft.team)) {
    const look = draft.looks[id];
    if (id !== seat && look) out[look.image] = cleanAgentName(look.name) || councilSeat(id).name;
  }
  return out;
}

/**
 * Marks the seat that knows the owner, or nobody (`seat` left out). Only a seat that joins from a
 * past chat can be it, and marking one unmarks the other.
 */
export function setKnows(draft: TeamDraft, seat?: CouncilSeatId): TeamDraft {
  const { knows: _was, ...rest } = draft;
  return seat && draft.chats[seat] ? { ...rest, knows: seat } : rest;
}

/** The team as its room will show it (names, pictures, who knows the owner), while it is chosen. */
export function draftSeats(draft: TeamDraft): CouncilSeats {
  const out: CouncilSeats = {};
  for (const id of teamSeats(draft.team)) {
    const look = draft.looks[id];
    const chat = draft.chats[id];
    out[id] = {
      mode: chat ? "resume" : "new",
      ...(look ? { name: look.name, image: look.image } : {}),
      ...(draft.knows === id && chat ? { knowsMe: true } : {}),
    };
  }
  return out;
}

/** Why a seat's name cannot be used, in plain words, or null when it can. */
export function seatNameProblem(draft: TeamDraft, seat: CouncilSeatId): string | null {
  const others = teamSeats(draft.team)
    .filter((id) => id !== seat)
    .map((id) => cleanAgentName(draft.looks[id]?.name) || councilSeat(id).name);
  return agentNameProblem(draft.looks[seat]?.name ?? "", others);
}

/** What stops this team, in plain words, or null: its size, then the first name that will not do. */
export function draftProblem(draft: TeamDraft): string | null {
  const unfit = teamProblem(draft.team);
  if (unfit) return unfit;
  for (const id of teamSeats(draft.team)) {
    const problem = seatNameProblem(draft, id);
    if (problem) return problem;
  }
  return null;
}

/**
 * Each seat's choice as the server takes it: a new chat or a copy of a past one, its name and
 * picture, and whether it is the seat that knows the owner.
 */
export function seatChoices(draft: TeamDraft): Partial<Record<CouncilSeatId, SeatChoice>> {
  const out: Partial<Record<CouncilSeatId, SeatChoice>> = {};
  for (const id of teamSeats(draft.team)) {
    const chat = draft.chats[id];
    const look = draft.looks[id];
    const name = cleanAgentName(look?.name);
    out[id] = {
      ...(chat ? { mode: "resume", session: chat.id } : { mode: "new" }),
      ...(name ? { name } : {}),
      ...(look ? { image: look.image } : {}),
      ...(chat && draft.knows === id ? { knowsMe: true } : {}),
    };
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

/**
 * What to tell the owner when he presses a plus that cannot add a seat (12-25: "explain in plain
 * words when he tries a 7th"), or null when one more fits.
 */
export function addRefusal(team: Readonly<CouncilTeam>, agent: CouncilAgent): string | null {
  if (canAddSeat(team, agent)) return null;
  return team[agent] >= COUNCIL_TEAM.perAgent
    ? `Two ${councilSeat(agent).name} seats is the most.`
    : teamFullReason();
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

/**
 * Whether Home's "Start a project" is making a team. On a phone the War Room's page says it is
 * for a tablet or computer (11-13), so one agent in a project folder is not offered there, but a
 * team is (12-24): a Council's room is made for a phone, and its agents work on the PC Hearth runs
 * on, so there is no PC to pick. Picking the War Room on a phone is picking a team.
 */
export function startsTeam(o: {
  zone: "lair" | "war-room";
  agents: Agents;
  phone: boolean;
}): boolean {
  return o.zone === "war-room" && (o.phone || o.agents === "team");
}

/** What stops the form, in plain words, or null when it can be sent. */
export function startProblem(o: { name: string; agents: Agents; draft: TeamDraft }): string | null {
  if (!o.name.trim()) return "Give it a name.";
  return o.agents === "team" ? draftProblem(o.draft) : null;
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
