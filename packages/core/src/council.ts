/**
 * The Council (docs/design/COUNCIL.md): a room where the owner and a team of AI agents (two to
 * six of them) work on one task. Claude Code and Codex can do work in the Council's project
 * folder; Claude and ChatGPT only talk, with no tools. They each propose a plan, debate it with one
 * devil's advocate per round, agree on one plan the owner approves, then carry it out.
 *
 * Everything here is shared by the server (which runs the Council) and the web app (which shows
 * it). Nothing in this file grants a permission: what an agent may do is decided on the server.
 */

import {
  AGENT_PROGRAM_NAMES,
  cleanAgentName,
  fillEmberPictures,
  type EmberPictureId,
} from "./agents";

/** Which program a seat runs on: the owner's Claude subscription or their ChatGPT sign-in. */
export type CouncilCli = "claude" | "codex";

/** The four kinds of agent that can sit in a Council. */
export type CouncilAgent = "claude-code" | "claude" | "codex" | "chatgpt";

/**
 * One seat. The first of its kind carries the agent's own id; a second one of the same kind ends
 * in "-2" ("claude-code-2", shown as "Claude Code 2"). Each seat is its own agent with its own
 * conversation, whatever else shares its program.
 */
export type CouncilSeatId = CouncilAgent | `${CouncilAgent}-2`;

export interface CouncilSeat {
  id: CouncilSeatId;
  /** Which of the four kinds of agent sits here. */
  agent: CouncilAgent;
  /** The name on its messages. */
  name: string;
  cli: CouncilCli;
  /** A doer works in the project folder; a chat seat has no tools at all. */
  kind: "doer" | "chat";
  /** One line under its name when choosing seats. */
  about: string;
  /** Its color in the room (a theme token, so every theme keeps the four kinds apart). */
  color: "tint-gold" | "tint-violet" | "tint-teal" | "tint-blue";
}

/** The four kinds of agent, in speaking order (each is also the first seat of its kind). */
export const COUNCIL_AGENTS: readonly CouncilSeat[] = [
  {
    id: "claude-code",
    agent: "claude-code",
    name: "Claude Code",
    cli: "claude",
    kind: "doer",
    about: "Works in the Council's folder and can look things up on the web.",
    color: "tint-gold",
  },
  {
    id: "claude",
    agent: "claude",
    name: "Claude",
    cli: "claude",
    kind: "chat",
    about: "Talks only. No tools.",
    color: "tint-violet",
  },
  {
    id: "codex",
    agent: "codex",
    name: "Codex",
    cli: "codex",
    kind: "doer",
    about: "Works in the Council's folder and can look things up on the web.",
    color: "tint-teal",
  },
  {
    id: "chatgpt",
    agent: "chatgpt",
    name: "ChatGPT",
    cli: "codex",
    kind: "chat",
    about: "Talks only. No tools.",
    color: "tint-blue",
  },
];

export const COUNCIL_AGENT_IDS: readonly CouncilAgent[] = COUNCIL_AGENTS.map((s) => s.agent);

/**
 * How many of one kind may sit in a Council, and how big a team is. Six at most (12-25, the
 * owner): six answers still fit one screen as cards, three across and two down, and each seat
 * keeps a color of its own that can be told apart (index.css, the seat colors).
 */
export const COUNCIL_TEAM = { perAgent: 2, min: 2, max: 6 } as const;

/**
 * Every seat there can be, in speaking order: a kind's second seat follows its first. The order
 * also decides the devil's advocate rotation and who drafts the plan.
 */
export const COUNCIL_ALL_SEAT_IDS: readonly CouncilSeatId[] = COUNCIL_AGENT_IDS.flatMap(
  (a): CouncilSeatId[] => [a, `${a}-2`],
);

export const isCouncilAgent = (v: unknown): v is CouncilAgent =>
  typeof v === "string" && (COUNCIL_AGENT_IDS as readonly string[]).includes(v);

export const isCouncilSeatId = (v: unknown): v is CouncilSeatId =>
  typeof v === "string" && (COUNCIL_ALL_SEAT_IDS as readonly string[]).includes(v);

/** The kind of agent in a seat ("claude-code-2" is a Claude Code). */
export const seatAgent = (id: CouncilSeatId): CouncilAgent =>
  (id.endsWith("-2") ? id.slice(0, -2) : id) as CouncilAgent;

/** 1 for the first seat of its kind, 2 for the second. */
export const seatNumber = (id: CouncilSeatId): 1 | 2 => (id.endsWith("-2") ? 2 : 1);

export function councilSeat(id: CouncilSeatId): CouncilSeat {
  const base = COUNCIL_AGENTS.find((s) => s.agent === seatAgent(id))!;
  return seatNumber(id) === 2 ? { ...base, id, name: `${base.name} 2` } : base;
}

/** Seat ids in speaking order, each once. */
export const seatOrder = (ids: Iterable<CouncilSeatId>): CouncilSeatId[] => {
  const has = new Set(ids);
  return COUNCIL_ALL_SEAT_IDS.filter((id) => has.has(id));
};

/* ---------- The team: how many of each kind ---------- */

/** How many of each kind of agent sit in a Council. */
export type CouncilTeam = Record<CouncilAgent, number>;

/** One of each: the Council as it was first built. */
export const COUNCIL_DEFAULT_TEAM: Readonly<CouncilTeam> = {
  "claude-code": 1,
  claude: 1,
  codex: 1,
  chatgpt: 1,
};

export const teamSize = (team: Readonly<CouncilTeam>): number =>
  COUNCIL_AGENT_IDS.reduce((n, a) => n + team[a], 0);

/** The seats of a team, in speaking order. */
export const teamSeats = (team: Readonly<CouncilTeam>): CouncilSeatId[] =>
  COUNCIL_AGENT_IDS.flatMap((a): CouncilSeatId[] =>
    team[a] >= 2 ? [a, `${a}-2`] : team[a] === 1 ? [a] : [],
  );

/** The four seats of the default team. */
export const COUNCIL_DEFAULT_SEATS: readonly CouncilSeatId[] = teamSeats(COUNCIL_DEFAULT_TEAM);

/** Why a team cannot start, in plain words, or null when it can. */
export function teamProblem(team: Readonly<CouncilTeam>): string | null {
  for (const a of COUNCIL_AGENT_IDS) {
    const n = team[a];
    if (!Number.isInteger(n) || n < 0 || n > COUNCIL_TEAM.perAgent)
      return `A team has at most ${COUNCIL_TEAM.perAgent} of each agent.`;
  }
  const size = teamSize(team);
  if (size < COUNCIL_TEAM.min) return `A team needs at least ${COUNCIL_TEAM.min} agents.`;
  if (size > COUNCIL_TEAM.max) return teamFullReason();
  return null;
}

/** What to say when one more agent is asked for than a team can hold. */
export const teamFullReason = (): string =>
  `A team has at most ${COUNCIL_TEAM.max} agents. Take one away to add another.`;

/** Whether one more of this kind fits (two of a kind at most, and the team's size). */
export const canAddSeat = (team: Readonly<CouncilTeam>, agent: CouncilAgent): boolean =>
  team[agent] < COUNCIL_TEAM.perAgent && teamSize(team) < COUNCIL_TEAM.max;

/** Whether one of this kind can leave (a team never drops under its smallest size). */
export const canRemoveSeat = (team: Readonly<CouncilTeam>, agent: CouncilAgent): boolean =>
  team[agent] > 0 && teamSize(team) > COUNCIL_TEAM.min;

/** One more (+1) or one fewer (-1) of a kind; the team is returned unchanged when that is not allowed. */
export function stepTeam(
  team: Readonly<CouncilTeam>,
  agent: CouncilAgent,
  by: 1 | -1,
): CouncilTeam {
  const ok = by === 1 ? canAddSeat(team, agent) : canRemoveSeat(team, agent);
  return ok ? { ...team, [agent]: team[agent] + by } : { ...team };
}

/** A team as it arrives from outside (a request): counts per kind, missing kinds are 0. */
export function readTeam(v: unknown): CouncilTeam | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const team = { "claude-code": 0, claude: 0, codex: 0, chatgpt: 0 } as CouncilTeam;
  for (const [k, n] of Object.entries(o)) {
    if (!isCouncilAgent(k) || typeof n !== "number" || !Number.isInteger(n) || n < 0) return null;
    team[k] = n;
  }
  return team;
}

/** The team a set of seats makes (what a stored Council holds). */
export function teamOf(seats: Iterable<CouncilSeatId>): CouncilTeam {
  const team = { "claude-code": 0, claude: 0, codex: 0, chatgpt: 0 } as CouncilTeam;
  for (const id of new Set(seats)) team[seatAgent(id)] += 1;
  return team;
}

/** Discussion rounds before the plan is drafted: the first is independent, the rest debate. */
export const COUNCIL_DEFAULT_ROUNDS = 3;
export const COUNCIL_MIN_ROUNDS = 2;
export const COUNCIL_MAX_ROUNDS = 6;
/** A drafted plan has at most this many steps. */
export const COUNCIL_MAX_STEPS = 12;
export const COUNCIL_TEXT_MAX = {
  title: 80,
  task: 4000,
  background: 12_000,
  message: 4000,
  /** One question quoted from an agent's message, in a reply. */
  quote: 600,
};

/**
 * Where a Council is:
 * - draft: made, not started.
 * - rounds: the agents are proposing (round 1) or debating (round 2 and later).
 * - synthesis: one agent drafts the plan; the others may object once.
 * - review: the plan waits for the owner to approve it, edit it, or send it back.
 * - doing: approved steps are being carried out, in order.
 * - done: every step is finished.
 */
export type CouncilPhase = "draft" | "rounds" | "synthesis" | "review" | "doing" | "done";

/** Who a plan step belongs to: one of the seats, or the owner ("you"). */
export type CouncilStepOwner = CouncilSeatId | "you";

export type CouncilStepStatus =
  | "waiting"
  | "working"
  /** An outside action from this step waits for the owner's approval as a Hearth plan. */
  | "needs-approval"
  /** The owner's own step: it waits until they say it is done. */
  | "yours"
  | "done"
  | "skipped"
  | "failed";

export interface CouncilStep {
  n: number;
  owner: CouncilStepOwner;
  text: string;
  /** Sends, submits, posts or spends: it only happens through a plan step the owner approves. */
  outside: boolean;
  status: CouncilStepStatus;
  /** One line on how it ended. */
  result?: string;
}

/** Something outside this computer an agent asked for: always a Hearth plan step first. */
export interface CouncilOutsideAction {
  id: string;
  step: number;
  by: CouncilSeatId;
  /** One line: what would be done. */
  what: string;
  /** The exact text that would be sent, or the file that holds it. */
  content: string;
  /** The Hearth plan (Jobs) that carries it, once made. */
  jobId?: string;
  /**
   * pending: the plan waits for approval. running: approved, the agent is doing it. done and
   * failed: how it ended. declined: the owner said no. yours: Hearth may not run it (Full access
   * is off in Settings, Security), so the owner does it by hand.
   */
  status: "pending" | "running" | "done" | "failed" | "declined" | "yours";
  result?: string;
}

/** A past chat a seat was started from (its copy joins; the original is left as it is). */
export interface CouncilSeatSource {
  id: string;
  title: string;
  folder: string;
}

export interface CouncilSeatState {
  mode: "new" | "resume";
  source?: CouncilSeatSource;
  /** The seat's own copy of that chat, once its first turn made it. */
  session?: string | null;
  /** The last message this seat was shown (a resumed seat is only sent what is new). */
  seen?: number;
  /** The Documents as this seat was last given them (a resumed seat gets them again when they change). */
  docs?: string;
  /** Why it is sitting out, when it is (missing program, signed out, a past chat that is gone). */
  problem?: string;
  /** The name the owner gave it. Left out (a Council made before names), its kind's own name. */
  name?: string;
  /** Its picture. Left out, it gets the first one nobody else in the Council wears. */
  image?: EmberPictureId;
  /**
   * This seat knows the owner: it was resumed from a chat that holds their background, and the
   * other seats are told to ask it about them. At most one seat of a Council.
   */
  knowsMe?: boolean;
}

/** A Council's seats and how each joined. Only the seats of its team are present. */
export type CouncilSeats = Partial<Record<CouncilSeatId, CouncilSeatState>>;

/** The seats of a Council, in speaking order. */
export const councilLineup = (seats: CouncilSeats): CouncilSeatId[] =>
  seatOrder(Object.keys(seats).filter(isCouncilSeatId));

/** One seat as everyone sees it: its name, its picture, what it runs on, and what it can do. */
export interface CouncilSeatProfile {
  id: CouncilSeatId;
  agent: CouncilAgent;
  /** The name on its messages (the owner's choice, or its kind's own name). */
  name: string;
  /** What it runs on, for its badge: "Claude Code", "Codex", "Claude", "ChatGPT". */
  runsOn: string;
  image: EmberPictureId;
  knowsMe: boolean;
  kind: "doer" | "chat";
  cli: CouncilCli;
  color: CouncilSeat["color"];
}

/**
 * A Council's seats with their names and pictures, in speaking order. A seat with no name of its
 * own (a Council made before names) is called what its kind is called, and one with no picture
 * gets the first nobody else wears, so every Council reads the same way.
 */
export function councilProfiles(seats: CouncilSeats): CouncilSeatProfile[] {
  const lineup = councilLineup(seats);
  const images = fillEmberPictures(
    lineup,
    Object.fromEntries(lineup.map((id) => [id, seats[id]?.image])),
  );
  // Only the first seat marked counts: a Council has one seat that knows the owner at most.
  const knower = lineup.find((id) => seats[id]?.knowsMe && seats[id]?.mode === "resume");
  return lineup.map((id) => {
    const seat = councilSeat(id);
    return {
      id,
      agent: seat.agent,
      name: cleanAgentName(seats[id]?.name) || seat.name,
      runsOn: AGENT_PROGRAM_NAMES[seat.agent],
      image: images[id],
      knowsMe: id === knower,
      kind: seat.kind,
      cli: seat.cli,
      color: seat.color,
    };
  });
}

/** Seat ids by the name each goes by in this Council, lower case. */
export function councilNames(seats: CouncilSeats): Map<string, CouncilSeatId> {
  return new Map(councilProfiles(seats).map((p) => [p.name.toLowerCase(), p.id]));
}

export type CouncilMessageKind =
  | "proposal"
  | "critique"
  | "synthesis"
  | "objection"
  | "work"
  | "review"
  | "answer"
  /** The seat that knows the owner tells the others what matters about them, before round 1. */
  | "briefing"
  | "owner"
  | "note";

export interface CouncilMessage {
  id: number;
  at: string;
  /** A seat, the owner, or Hearth itself ("system": who sat out, what stopped, what is next). */
  author: CouncilSeatId | "owner" | "system";
  kind: CouncilMessageKind;
  /** The discussion round it belongs to (0 outside the rounds). */
  round: number;
  body: string;
  /** This agent was the round's devil's advocate. */
  devil?: boolean;
  /** The plan step it is about. */
  step?: number;
  /**
   * The owner's reply to one agent message (12-24): which message, and the one question in it he
   * picked, when he picked one. Messages kept before replies existed have none.
   */
  replyTo?: CouncilReplyTo;
}

/** What an owner's message answers: a message, and maybe one question quoted from it. */
export interface CouncilReplyTo {
  id: number;
  quote?: string;
}

export interface CouncilSummary {
  id: string;
  title: string;
  /** The War Room project its work happens in (so a list of projects can point at its room). */
  project: string;
  /** Its seats, in speaking order. */
  team: CouncilSeatId[];
  phase: CouncilPhase;
  round: number;
  maxRounds: number;
  running: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CouncilView extends CouncilSummary {
  task: string;
  background: string;
  folder: string;
  /** The seats of this Council (its team): two to six, each with how it joined. */
  seats: CouncilSeats;
  steps: CouncilStep[];
  /** Who drafted the plan now shown. */
  draftedBy?: CouncilSeatId;
  actions: CouncilOutsideAction[];
  messages: CouncilMessage[];
  /** Who is working right now, and on what. */
  thinking: { seat: CouncilSeatId; what: string; since: string }[];
  /** Why it is not running, when the owner should know (stopped, the round cap, a failure). */
  stopped?: string;
}

/** How a kind of agent is doing on this computer: its program found, and signed in. */
export interface CouncilSeatHealth {
  agent: CouncilAgent;
  ready: boolean;
  /** Plain words when it is not ready ("Codex is not installed on this computer."). */
  reason?: string;
}

/**
 * The round's devil's advocate: one agent, rotating through the ones taking part, starting with
 * the second debate seat so the first drafter is not also the first critic. Round 1 is
 * independent and has none.
 */
export function devilsAdvocate(
  round: number,
  present: readonly CouncilSeatId[],
): CouncilSeatId | undefined {
  if (round < 2 || present.length < 2) return undefined;
  return present[(round - 1) % present.length];
}

/** Who drafts the plan: Claude Code first, the next seat each time the owner sends it back. */
export function planDrafter(
  attempt: number,
  present: readonly CouncilSeatId[],
): CouncilSeatId | undefined {
  if (!present.length) return undefined;
  return present[attempt % present.length];
}

const AGENT_NAMES: [RegExp, CouncilAgent][] = [
  [/^claude[\s-]*code$/i, "claude-code"],
  [/^claude$/i, "claude"],
  [/^codex$/i, "codex"],
  [/^chat\s*gpt$/i, "chatgpt"],
];

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/*
 * The patterns in this file read what agents and the owner wrote, which can be long and can be
 * anything. Each is written so that it gives up at once where it cannot match: no two parts of a
 * pattern that could swallow the same run of spaces stand next to each other, and what a pattern
 * cannot do in one pass is done by hand, a line at a time. A pattern that tries the same run again
 * from each of its characters takes minutes on a long reply made of little but spaces.
 */

/** A seat from its name as an agent writes it: "Codex", "Claude Code 2", "chatgpt 1". */
function seatFromName(name: string): CouncilSeatId | undefined {
  const whole = name.trim();
  // A name is one line.
  if (/[\n\r\u2028\u2029]/.test(whole)) return undefined;
  // Which of two seats, when it says: a 1 or a 2 at the very end, perhaps after a "#".
  const number = /#?([12])$/.exec(whole);
  const base = (number ? whole.slice(0, number.index) : whole).trim();
  const agent = AGENT_NAMES.find(([re]) => re.test(base))?.[1];
  if (!agent) return undefined;
  return number?.[1] === "2" ? `${agent}-2` : agent;
}

/** "Ash (Claude Code)" is Ash: a note in brackets at the end of a name is taken off. */
function withoutNote(name: string): string {
  if (!name.endsWith(")")) return name;
  // The note opens at the first "(" after any earlier bracket has closed.
  const open = name.indexOf("(", name.lastIndexOf(")", name.length - 2) + 1);
  return open < 0 ? name : name.slice(0, open).trimEnd();
}

/**
 * The plan in an agent's draft: lines like `1. [Codex] Write the sign text` (an owner in square
 * brackets, or `Codex:` before the text). `OUTSIDE:` at the start of the text marks a step that
 * reaches outside this computer. Lines that are not steps are ignored; steps are renumbered.
 *
 * With `lineup` (the Council's seats), a step for a second seat that is not there goes to the
 * first seat of that kind, and a step for a kind of agent that is not in the team is ignored.
 * With `names` (councilNames), a step can name a seat by the name the owner gave it: "[Ash]".
 */
export function parsePlan(
  text: string,
  lineup?: readonly CouncilSeatId[],
  names?: ReadonlyMap<string, CouncilSeatId>,
): CouncilStep[] {
  const steps: CouncilStep[] = [];
  const given = names?.size
    ? [...names.keys()]
        .sort((a, b) => b.length - a.length)
        .map(escapeRe)
        .join("|")
    : "";
  const bare = new RegExp(
    `^(?:step\\s*)?\\d{1,2}[.):]\\s*\\**(${given ? `${given}|` : ""}(?:claude code|claude|codex|chatgpt)(?:\\s*[12])?|you)\\**\\s*:\\s*(\\S.*)$`,
    "i",
  );
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*]\s+/, "");
    const m =
      /^(?:step\s*)?\d{1,2}[.):]\s*\**\[([^\]]{1,60})\]\**\s*(?:[:-]\s*)?(\S.*)$/i.exec(line) ??
      bare.exec(line);
    if (!m) continue;
    // "[Ash (Claude Code)]" is Ash: what a seat runs on may follow its name.
    const name = withoutNote(m[1]!.trim());
    let owner: CouncilStepOwner | undefined = /^(you|owner|the owner|me)$/i.test(name)
      ? "you"
      : (names?.get(name.toLowerCase()) ?? seatFromName(name));
    if (owner && owner !== "you" && lineup && !lineup.includes(owner)) {
      const first = seatAgent(owner);
      owner = lineup.includes(first) ? first : undefined;
    }
    if (!owner) continue;
    let body = m[2]!.replace(/\*\*/g, "").trim();
    const outside = /^outside\s*:/i.test(body);
    if (outside) body = body.replace(/^outside\s*:\s*/i, "");
    if (!body) continue;
    steps.push({
      n: steps.length + 1,
      owner,
      text: body.slice(0, 500),
      outside,
      status: "waiting",
    });
    if (steps.length >= COUNCIL_MAX_STEPS) break;
  }
  return steps;
}

/** `VERDICT: AGREE` at the end of a debate reply (anything else keeps the debate going). */
export function agrees(reply: string): boolean {
  const m = /verdict\s*:\s*(?:\*+\s*)?(agree|keep debating)/gi;
  let last: string | undefined;
  for (let x = m.exec(reply); x; x = m.exec(reply)) last = x[1]!.toLowerCase();
  return last === "agree";
}

/** An objection to the drafted plan (`NO OBJECTION` and an empty reply are not one). */
export function objects(reply: string): boolean {
  const t = reply.trim();
  if (!t || /^\W*no objections?\b/i.test(t)) return false;
  return /\bobjection\s*:/i.test(t);
}

// The two headings an outside action is written with. Marks before the words ("**", "- ") are
// fine, and so are spaces before the colon.
const ACTION_WORDS = /^\W*OUTSIDE ACTION\s*/i;
const CONTENT_WORDS = /^\W*CONTENT\s*/i;
const hasWord = (line: string) => /\w/.test(line);

/**
 * Where the heading that starts on line `at` ends: the line and the place in it just past its
 * colon, or null when line `at` does not start with those words. The colon is nearly always on
 * the same line; it may also be the first thing on a later one, after nothing but empty lines.
 */
function headingEnd(
  lines: readonly string[],
  at: number,
  words: RegExp,
): { line: number; col: number } | null {
  const start = words.exec(lines[at]!);
  if (!start) return null;
  let col = start[0].length;
  for (let line = at; line < lines.length; line++, col = 0) {
    const rest = lines[line]!.slice(col);
    const colon = /^\s*:/.exec(rest);
    if (colon) return { line, col: col + colon[0].length };
    if (rest.trim()) return null;
  }
  return null;
}

/**
 * Outside actions an agent asked for in its report: blocks of
 * `OUTSIDE ACTION: what` then `CONTENT: the exact text or file` (content may run over lines).
 *
 * Read a line at a time. What the action is stands after `OUTSIDE ACTION:`, on that line or on
 * the next one with anything on it. `CONTENT:` has to follow, with at most lines that hold no
 * words in between (a rule, an empty line). The content then runs to the next `OUTSIDE ACTION:`,
 * less any such lines just before it, or to the end of the reply.
 */
export function parseOutsideActions(reply: string): { what: string; content: string }[] {
  const out: { what: string; content: string }[] = [];
  const lines = reply.split(/\r?\n/);
  let at = 0;
  while (at < lines.length && out.length < 5) {
    const action = headingEnd(lines, at, ACTION_WORDS);
    if (!action) {
      at++;
      continue;
    }
    let from = action.line;
    let what = lines[from]!.slice(action.col).trim();
    while (!what && ++from < lines.length) what = lines[from]!.trim();
    let body = from + 1;
    while (body < lines.length && !hasWord(lines[body]!)) body++;
    const content = body < lines.length ? headingEnd(lines, body, CONTENT_WORDS) : null;
    if (!what || !content) {
      // Not a whole block: this line is passed over, and the next one is looked at afresh.
      at++;
      continue;
    }
    let next = content.line + 1;
    while (next < lines.length && !headingEnd(lines, next, ACTION_WORDS)) next++;
    let end = next;
    if (next < lines.length) while (end > content.line + 1 && !hasWord(lines[end - 1]!)) end--;
    const text = [
      lines[content.line]!.slice(content.col),
      ...lines.slice(content.line + 1, end),
    ].join("\n");
    out.push({ what: what.slice(0, 300), content: text.trim().slice(0, 4000) });
    at = next;
  }
  return out;
}

// White space that is not a line break. After a full stop or a line break, this much may stand
// before a name that is being called. (Line breaks are left out so that a run of them is not
// read again from each one: the last one before the name is where the sentence starts.)
const GAP =
  "[ \\t\\v\\f\\r\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]*";
// Where a name that is being called may start: after "@", at the very start, or at the start of
// a sentence or a line.
const CALLED_FROM = `(@|^|[.!?\\n]${GAP})`;
const AGENT_CALLED = new RegExp(
  `${CALLED_FROM}(claude[\\s-]*code|claude|codex|chat\\s*gpt)(?:\\s*([12])\\b)?\\b(\\s*[,:])?`,
  "gi",
);

/** Where the first words of a message start: 0, or past the full stop or line breaks it opens with. */
const openingOf = (text: string): number => /^[.!?\n]\s*/.exec(text)?.[0].length ?? 0;

/**
 * Which seats the owner's message is addressed to: "@Codex", "Codex," or "ChatGPT:" at the start
 * of a sentence. "Claude" alone means the chat seat; "Claude Code" the one that does work. A
 * second seat is called by its number ("@Codex 2"); the bare name means the first of its kind.
 * Only seats in `lineup` (the Council's own) are ever named. With `names` (councilNames), a seat
 * also answers to the name the owner gave it ("@Ash", "Ash, what do you think?").
 */
export function addressedSeats(
  text: string,
  lineup: readonly CouncilSeatId[] = COUNCIL_DEFAULT_SEATS,
  names?: ReadonlyMap<string, CouncilSeatId>,
): CouncilSeatId[] {
  if (/@(everyone|all)\b/i.test(text)) return [...lineup];
  const found = new Set<CouncilSeatId>();
  // The names the owner gave come first: a seat called "Claude" is that seat, whatever it runs on.
  let rest = text;
  if (names?.size) {
    const given = [...names.keys()]
      .sort((a, b) => b.length - a.length)
      .map(escapeRe)
      .join("|");
    const own = new RegExp(`${CALLED_FROM}(${given})(?![\\p{L}\\p{N}])(\\s*[,:])?`, "giu");
    const opening = openingOf(text);
    rest = text.replace(own, (all, lead: string, name: string, mark: string | undefined, at) => {
      // A given name is also an ordinary word in a sentence, so it needs an "@", a comma or a
      // colon, or to open the message.
      const start = Number(at) + lead.length;
      if (lead !== "@" && !mark && start !== 0 && start !== opening) return all;
      const id = names.get(name.toLowerCase());
      if (id) found.add(id);
      return `${lead === "@" ? " " : lead} `;
    });
  }
  const re = new RegExp(AGENT_CALLED);
  const opening = openingOf(rest);
  for (let m = re.exec(rest); m; m = re.exec(rest)) {
    const agent = AGENT_NAMES.find(([name]) => name.test(m![2]!))![1];
    // "Claude Code" opening a sentence is a name being called. The shorter names are also
    // ordinary words in a sentence ("Codex wrote that"), so they need an "@", a comma or a
    // colon, or to open the message.
    const start = m.index + m[1]!.length;
    const opens = start === 0 || start === opening;
    const called = m[1] === "@" || Boolean(m[4]) || opens || agent === "claude-code";
    if (!called) continue;
    const second: CouncilSeatId = `${agent}-2`;
    found.add(m[3] === "2" && lineup.includes(second) ? second : agent);
  }
  return lineup.filter((id) => found.has(id));
}

/** What a phase is called on screen. */
export const COUNCIL_PHASE_NAMES: Record<CouncilPhase, string> = {
  draft: "Not started",
  rounds: "Discussing",
  synthesis: "Drafting the plan",
  review: "Your decision",
  doing: "Doing the work",
  done: "Done",
};

/* ---------- Past chats (the "Resume a past chat" picker, shared with the War Room) ---------- */

/** One past chat from Claude Code's or Codex's own store on a PC. Read only. */
export interface PastChat {
  id: string;
  cli: CouncilCli;
  /** Its title, or the start of its first message when it has none. */
  title: string;
  /** The start of the first thing the owner said in it. */
  firstMessage: string;
  /** The folder it was started in. */
  folder: string;
  /** When it was last used. */
  updatedAt: string;
}

export interface PastChatList {
  /** The PC these chats are on (chats stay on the machine they were made on). */
  pc: string;
  cli: CouncilCli;
  chats: PastChat[];
  /** Why the list is empty, when the store could not be read. */
  note?: string;
}
