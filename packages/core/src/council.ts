/**
 * The Council (docs/design/COUNCIL.md): a room where the owner and four AI agents work on one
 * task. Two of them can do work in the Council's project folder (Claude Code and Codex); two only
 * talk (Claude and ChatGPT, with no tools). They each propose a plan, debate it with one
 * devil's advocate per round, agree on one plan the owner approves, then carry it out.
 *
 * Everything here is shared by the server (which runs the Council) and the web app (which shows
 * it). Nothing in this file grants a permission: what an agent may do is decided on the server.
 */

/** Which program a seat runs on: the owner's Claude subscription or their ChatGPT sign-in. */
export type CouncilCli = "claude" | "codex";

export type CouncilSeatId = "claude-code" | "claude" | "codex" | "chatgpt";

export interface CouncilSeat {
  id: CouncilSeatId;
  /** The name on its messages. */
  name: string;
  cli: CouncilCli;
  /** A doer works in the project folder; a chat seat has no tools at all. */
  kind: "doer" | "chat";
  /** One line under its name when choosing seats. */
  about: string;
  /** Its color in the room (a theme token, so every theme keeps the four apart). */
  color: "tint-gold" | "tint-violet" | "tint-teal" | "tint-blue";
}

/** The four seats, in speaking order. The order also decides the devil's advocate rotation. */
export const COUNCIL_SEATS: readonly CouncilSeat[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    cli: "claude",
    kind: "doer",
    about: "Works in the Council's folder: reads, writes files, looks things up.",
    color: "tint-gold",
  },
  {
    id: "claude",
    name: "Claude",
    cli: "claude",
    kind: "chat",
    about: "Talks only. No tools.",
    color: "tint-violet",
  },
  {
    id: "codex",
    name: "Codex",
    cli: "codex",
    kind: "doer",
    about: "Works in the Council's folder, in a sandbox with no internet.",
    color: "tint-teal",
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    cli: "codex",
    kind: "chat",
    about: "Talks only. No tools.",
    color: "tint-blue",
  },
];

export const COUNCIL_SEAT_IDS: readonly CouncilSeatId[] = COUNCIL_SEATS.map((s) => s.id);

export const isCouncilSeatId = (v: unknown): v is CouncilSeatId =>
  typeof v === "string" && (COUNCIL_SEAT_IDS as readonly string[]).includes(v);

export const councilSeat = (id: CouncilSeatId): CouncilSeat =>
  COUNCIL_SEATS.find((s) => s.id === id)!;

/** Discussion rounds before the plan is drafted: the first is independent, the rest debate. */
export const COUNCIL_DEFAULT_ROUNDS = 3;
export const COUNCIL_MIN_ROUNDS = 2;
export const COUNCIL_MAX_ROUNDS = 6;
/** A drafted plan has at most this many steps. */
export const COUNCIL_MAX_STEPS = 12;
export const COUNCIL_TEXT_MAX = { title: 80, task: 4000, background: 12_000, message: 4000 };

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
  /** Why it is sitting out, when it is (missing program, signed out, a past chat that is gone). */
  problem?: string;
}

export type CouncilMessageKind =
  | "proposal"
  | "critique"
  | "synthesis"
  | "objection"
  | "work"
  | "review"
  | "answer"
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
}

export interface CouncilSummary {
  id: string;
  title: string;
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
  /** The War Room project its work happens in. */
  project: string;
  folder: string;
  seats: Record<CouncilSeatId, CouncilSeatState>;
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

/** How a seat is doing on this computer: the program found, and signed in. */
export interface CouncilSeatHealth {
  seat: CouncilSeatId;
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

const OWNER_NAMES: [RegExp, CouncilStepOwner][] = [
  [/^claude[\s-]*code$/i, "claude-code"],
  [/^claude$/i, "claude"],
  [/^codex$/i, "codex"],
  [/^chat\s*gpt$/i, "chatgpt"],
  [/^(you|owner|the owner|me)$/i, "you"],
];

/**
 * The plan in an agent's draft: lines like `1. [Codex] Write the sign text` (an owner in square
 * brackets, or `Codex:` before the text). `OUTSIDE:` at the start of the text marks a step that
 * reaches outside this computer. Lines that are not steps are ignored; steps are renumbered.
 */
export function parsePlan(text: string): CouncilStep[] {
  const steps: CouncilStep[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*]\s+/, "");
    const m =
      /^(?:step\s*)?\d{1,2}[.):]\s*\**\[([^\]]{1,20})\]\**\s*[:-]?\s*(.+)$/i.exec(line) ??
      /^(?:step\s*)?\d{1,2}[.):]\s*\**(claude code|claude|codex|chatgpt|you)\**\s*:\s*(.+)$/i.exec(
        line,
      );
    if (!m) continue;
    const owner = OWNER_NAMES.find(([re]) => re.test(m[1]!.trim()))?.[1];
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
  const m = /verdict\s*:\s*\**\s*(agree|keep debating)/gi;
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

/**
 * Outside actions an agent asked for in its report: blocks of
 * `OUTSIDE ACTION: what` then `CONTENT: the exact text or file` (content may run over lines).
 */
export function parseOutsideActions(reply: string): { what: string; content: string }[] {
  const out: { what: string; content: string }[] = [];
  const re =
    /^\W*OUTSIDE ACTION\s*:\s*(.+)\n\W*CONTENT\s*:\s*([\s\S]*?)(?=^\W*OUTSIDE ACTION\s*:|(?![\s\S]))/gim;
  for (let m = re.exec(reply); m; m = re.exec(reply)) {
    const what = m[1]!.trim().slice(0, 300);
    const content = m[2]!.trim().slice(0, 4000);
    if (what) out.push({ what, content });
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * Which seats the owner's message is addressed to: "@Codex", "Codex," or "ChatGPT:" at the start
 * of a sentence. "Claude" alone means the chat seat; "Claude Code" the one that does work.
 */
export function addressedSeats(text: string): CouncilSeatId[] {
  const found = new Set<CouncilSeatId>();
  const t = text.replace(/claude[\s-]*code/gi, (m) => {
    if (new RegExp(`(@|^|[.!?]\\s+)${m.replace(/[-\s]/g, "[-\\s]*")}\\b`, "i").test(text))
      found.add("claude-code");
    return " ";
  });
  // "@Claude Code" anywhere, even mid-sentence.
  if (/@claude[\s-]*code\b/i.test(text)) found.add("claude-code");
  const names: [RegExp, CouncilSeatId][] = [
    [/(@|^|[.!?\n]\s*)claude\b\s*[,:]?/i, "claude"],
    [/(@|^|[.!?\n]\s*)codex\b\s*[,:]?/i, "codex"],
    [/(@|^|[.!?\n]\s*)chat\s*gpt\b\s*[,:]?/i, "chatgpt"],
  ];
  for (const [re, id] of names) {
    const m = re.exec(t);
    if (m && (m[1] === "@" || /[,:]\s*$/.test(m[0]) || m.index === 0)) found.add(id);
  }
  if (/@(everyone|all)\b/i.test(text)) return [...COUNCIL_SEAT_IDS];
  return COUNCIL_SEAT_IDS.filter((id) => found.has(id));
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
