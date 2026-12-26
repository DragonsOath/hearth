import type { CouncilMessage, CouncilSeatId, CouncilView } from "@dragon-control/core";
import { oneLine } from "./questions";

/**
 * The transcript as pages (12-25, the owner: "easy reading, I would rather click than scroll").
 * The room shows one page at a time: a round, the plan being written, one step of the work, or
 * the answers to something he said. His own words sit once on top of the page they start, each
 * agent's answer is a card of its own, and Hearth's notes are a quiet line underneath. Previous
 * and Next move between pages. Nothing here touches the screen.
 */

export type PageKind = "briefing" | "round" | "plan" | "step" | "talk";

export interface Page {
  /** Steady while the page fills, so the page he is on stays the page he is on. */
  key: string;
  kind: PageKind;
  /** A round's number, and whether it is the first (own plans) or a debate. */
  round?: number;
  roundKind?: "proposal" | "critique";
  /** The plan step a step page is about. */
  step?: number;
  /** The owner's words that start this page: shown once, on top. */
  lead: CouncilMessage[];
  /** Hearth's own notes while it went on. */
  notes: CouncilMessage[];
  /** The agents' answers, in the order they came. */
  answers: CouncilMessage[];
  /** Seats still writing their answer for this page. */
  thinking: { seat: CouncilSeatId; what: string }[];
}

/** What the room is doing now: enough to know which page the agents at work belong to. */
export type Live = Pick<CouncilView, "phase" | "round" | "steps" | "thinking">;

type Target = Pick<Page, "kind" | "round" | "roundKind" | "step">;

const blank = (key: string, t: Target): Page => ({
  key,
  ...t,
  lead: [],
  notes: [],
  answers: [],
  thinking: [],
});

/** The page a message belongs to, by what kind of message it is. */
function targetOf(m: CouncilMessage): Target {
  if (m.kind === "proposal" || m.kind === "critique")
    return { kind: "round", round: m.round, roundKind: m.kind };
  if ((m.kind === "work" || m.kind === "review") && m.step !== undefined)
    return { kind: "step", step: m.step };
  if (m.kind === "synthesis" || m.kind === "objection") return { kind: "plan" };
  if (m.kind === "briefing") return { kind: "briefing" };
  return { kind: "talk" };
}

/** The page an agent at work is writing for. */
function liveTarget(what: string, live: Live): Target {
  if (what === "answering you") return { kind: "talk" };
  if (what === "telling the others about you") return { kind: "briefing" };
  if (live.phase === "rounds") {
    const round = Math.max(live.round, 1);
    return { kind: "round", round, roundKind: round === 1 ? "proposal" : "critique" };
  }
  if (live.phase === "synthesis" || live.phase === "review") return { kind: "plan" };
  if (live.phase === "doing" || live.phase === "done") {
    const at =
      live.steps.find((s) => s.status === "working") ??
      live.steps.find((s) => s.status !== "done" && s.status !== "skipped");
    return at ? { kind: "step", step: at.n } : { kind: "talk" };
  }
  return { kind: "talk" };
}

const baseKey = (t: Target, id?: number): string =>
  t.kind === "round"
    ? `round-${t.round}-${t.roundKind}`
    : t.kind === "step"
      ? `step-${t.step}`
      : t.kind === "briefing"
        ? "briefing"
        : `${t.kind}-${id ?? "live"}`;

/**
 * The pages of a transcript, oldest first. With `live`, the agents at work now are on the page
 * they are writing for (a page that does not exist yet is made, so a round shows as soon as it
 * starts and its cards fill as the answers come).
 */
export function pagesOf(messages: readonly CouncilMessage[], live?: Live): Page[] {
  const pages: Page[] = [];
  // His words wait here for the page they start, with any notes that came right after them.
  let lead: CouncilMessage[] = [];
  let notes: CouncilMessage[] = [];
  const unique = (key: string, id?: number) =>
    pages.some((p) => p.key === key) ? `${key}-${id ?? pages.length}` : key;
  const open = (t: Target, id?: number): Page => {
    const page = blank(unique(baseKey(t, id), id), t);
    page.lead = lead;
    page.notes = notes;
    lead = [];
    notes = [];
    pages.push(page);
    return page;
  };
  const last = (fits: (p: Page) => boolean): Page | undefined => {
    for (let i = pages.length - 1; i >= 0; i--) if (fits(pages[i]!)) return pages[i];
    return undefined;
  };
  /** The page already there for this target, when a new answer or an agent at work joins it. */
  const find = (t: Target, author?: CouncilSeatId): Page | undefined => {
    if (t.kind === "round")
      // A word from him in the middle of a round does not split it: its answers stay together.
      return last(
        (p) =>
          p.kind === "round" &&
          p.round === t.round &&
          p.roundKind === t.roundKind &&
          !(author && p.answers.some((a) => a.author === author)),
      );
    if (t.kind === "step") return last((p) => p.kind === "step" && p.step === t.step);
    const end = pages.at(-1);
    // Anything else joins only the page being read last: a new draft, a new question, a new page.
    return end?.kind === t.kind ? end : undefined;
  };

  for (const m of messages) {
    if (m.author === "owner") {
      lead.push(m);
      continue;
    }
    if (m.author === "system") {
      (lead.length || !pages.length ? notes : pages.at(-1)!.notes).push(m);
      continue;
    }
    const t = targetOf(m);
    // A new draft of the plan is a page of its own; so is whatever answers his newest words.
    const fresh = m.kind === "synthesis" || (t.kind === "talk" && lead.length > 0);
    const page = (fresh ? undefined : find(t, m.author)) ?? open(t, lead[0]?.id ?? m.id);
    page.answers.push(m);
  }
  // The agents at work now. A page made for them takes his waiting words on top, exactly as it
  // will once their answers are in, so his message does not jump from one page to another when
  // the first answer comes.
  for (const t of live?.thinking ?? []) {
    const target = liveTarget(t.what, live!);
    const fresh = target.kind === "talk" && lead.length > 0;
    const page = (fresh ? undefined : find(target)) ?? open(target, lead[0]?.id);
    page.thinking.push({ seat: t.seat, what: t.what });
  }
  // Words nobody has answered yet (or notes before anything was said) still get their page.
  if (lead.length || (notes.length && !pages.length)) open({ kind: "talk" }, lead[0]?.id);
  else if (notes.length) pages.at(-1)!.notes.push(...notes);
  return pages;
}

/** A round's heading: "Round 1: each agent's own plan", "Round 2: debate". */
export function roundTitle(b: { round: number; kind: "proposal" | "critique" }): string {
  return b.kind === "proposal"
    ? `Round ${b.round}: each agent's own plan`
    : `Round ${b.round}: debate`;
}

type Totals = Pick<CouncilView, "maxRounds" | "steps">;

/** A page's short name, for the round picker: "Round 2 of 3", "Step 1 of 4", "The plan". */
export function pageLabel(p: Page, room: Totals): string {
  switch (p.kind) {
    case "briefing":
      return "About you";
    case "round":
      return `Round ${p.round} of ${Math.max(room.maxRounds, p.round ?? 0)}`;
    case "plan":
      return "The plan";
    case "step":
      return `Step ${p.step} of ${Math.max(room.steps.length, p.step ?? 0)}`;
    default:
      return p.lead[0]
        ? `You: ${oneLine(p.lead[0].body, 36)}`
        : p.answers.length || p.thinking.length
          ? "Answers"
          : "Notes from Hearth";
  }
}

/** A page's heading, in full. */
export function pageTitle(p: Page, room: Totals): string {
  switch (p.kind) {
    case "briefing":
      return "Before the plans: what the team should know about you";
    case "round":
      return roundTitle({ round: p.round ?? 1, kind: p.roundKind ?? "proposal" });
    case "plan":
      return "One plan, written down";
    case "step": {
      const step = room.steps.find((s) => s.n === p.step);
      return step ? `Step ${p.step}: ${oneLine(step.text, 90)}` : `Step ${p.step}`;
    }
    default:
      return p.lead.length ? "Your message, and the answers" : "Answers";
  }
}

/** One agent's part of a page: what it said there, or that it is still writing. */
export interface PageCard {
  seat: CouncilSeatId;
  messages: CouncilMessage[];
  /** What it is doing now, while it writes. */
  thinking?: string;
}

/**
 * A page's cards, in speaking order. A round has a card for every seat (so each agent keeps its
 * place, and a seat still writing shows as a card that fills); any other page has a card only for
 * the agents that spoke there.
 */
export function cardsOf(page: Page, lineup: readonly CouncilSeatId[]): PageCard[] {
  const seats = [
    ...lineup,
    ...page.answers.map((m) => m.author as CouncilSeatId).filter((a) => !lineup.includes(a)),
  ];
  const cards: PageCard[] = [];
  for (const seat of new Set(seats)) {
    const messages = page.answers.filter((m) => m.author === seat);
    const thinking = page.thinking.find((t) => t.seat === seat)?.what;
    if (page.kind !== "round" && !messages.length && thinking === undefined) continue;
    cards.push({ seat, messages, ...(thinking !== undefined ? { thinking } : {}) });
  }
  return cards;
}

/**
 * How the cards sit on a tablet or computer: up to four side by side in one row, five or six as
 * three across and two down. `most` is how many fit side by side (four on a computer, three on a
 * tablet held upright, where four become two and two), so nothing ever scrolls sideways.
 */
export function gridShape(count: number, most = 4): { columns: number; rows: number } {
  if (count <= most) return { columns: Math.max(count, 1), rows: 1 };
  const columns = count === 4 ? 2 : 3;
  return { columns, rows: Math.ceil(count / columns) };
}

/** The neighbour of a seat among a page's cards, going round at the ends. */
export function neighbour(
  cards: readonly PageCard[],
  seat: CouncilSeatId | null,
  by: 1 | -1,
): CouncilSeatId | null {
  if (!cards.length) return null;
  const at = cards.findIndex((c) => c.seat === seat);
  return cards[(Math.max(at, 0) + by + cards.length) % cards.length]!.seat;
}

/**
 * The whole conversation as plain text (the old Crew app's "Copy all"): each page's heading, then
 * who said what and when. Hearth's notes are left out: they are about the room, not the task.
 */
export function transcriptText(
  pages: readonly Page[],
  name: (who: CouncilMessage["author"]) => string,
  room: Totals,
): string {
  const when = (at: string) => {
    const d = new Date(at);
    return Number.isNaN(d.getTime())
      ? ""
      : ` (${d.toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })})`;
  };
  const said = (m: CouncilMessage) => `${name(m.author)}${when(m.at)}:\n${m.body.trim()}`;
  return pages
    .filter((p) => p.lead.length || p.answers.length)
    .map((p) =>
      [`## ${pageTitle(p, room)}`, ...p.lead.map(said), ...p.answers.map(said)].join("\n\n"),
    )
    .join("\n\n");
}
