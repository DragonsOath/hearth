import type { CouncilMessage, CouncilSeatId } from "@dragon-control/core";

/**
 * The questions the agents ask the owner, and which of them he has answered (12-24: they asked
 * many, and he could not say which one he was answering). Nothing here touches the screen.
 */

/** One question in one agent's message. */
export interface OpenQuestion {
  message: CouncilMessage;
  author: CouncilSeatId;
  quote: string;
}

const MIN = 8;
const MAX = 600;

/**
 * The questions in a message, in order: each sentence that ends in "?". A numbered or bulleted
 * line keeps its words without the number, so the quote is still words from the message.
 */
export function questionsIn(body: string): string[] {
  const found: string[] = [];
  for (const raw of body.split(/\n/)) {
    const line = raw.replace(/^\s*(?:\d+[.)]|[-*•])\s+/, "");
    for (const m of line.matchAll(/[^.?!]*\?/g)) {
      const q = m[0].replace(/\s+/g, " ").trim();
      if (q.length >= MIN && q.length <= MAX && !found.includes(q)) found.push(q);
    }
  }
  return found;
}

const keyOf = (id: number, quote: string) => `${id}|${quote}`;

/** Every question the owner has replied to, by message and words. */
export function answeredQuestions(messages: readonly CouncilMessage[]): Set<string> {
  const done = new Set<string>();
  for (const m of messages)
    if (m.author === "owner" && m.replyTo?.quote) done.add(keyOf(m.replyTo.id, m.replyTo.quote));
  return done;
}

export const isAnswered = (done: Set<string>, id: number, quote: string) =>
  done.has(keyOf(id, quote));

/** The questions still waiting for him, oldest first, so they can be worked through in order. */
export function openQuestions(messages: readonly CouncilMessage[]): OpenQuestion[] {
  const done = answeredQuestions(messages);
  const open: OpenQuestion[] = [];
  for (const m of messages) {
    if (m.author === "owner" || m.author === "system") continue;
    for (const quote of questionsIn(m.body))
      if (!isAnswered(done, m.id, quote)) open.push({ message: m, author: m.author, quote });
  }
  return open;
}

/** One line of a message, for a quote chip. */
export function oneLine(body: string, max = 120): string {
  const first = body.trim().split(/\n/)[0] ?? "";
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
}
