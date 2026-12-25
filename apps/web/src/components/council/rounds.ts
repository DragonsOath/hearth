import type { CouncilMessage, CouncilView } from "@dragon-control/core";

/**
 * The transcript as the room shows it (12-24, the owner: "no doom scrolling, show each round's
 * answers side by side"): each round's answers together as one block, everything else (his own
 * messages, answers to him, the plan, Hearth's notes) one by one between them. Nothing here
 * touches the screen.
 */
export type Block =
  | {
      type: "round";
      key: string;
      round: number;
      kind: "proposal" | "critique";
      messages: CouncilMessage[];
    }
  | { type: "message"; key: string; message: CouncilMessage };

const isRoundMessage = (m: CouncilMessage) => m.kind === "proposal" || m.kind === "critique";

export function blocksOf(messages: readonly CouncilMessage[]): Block[] {
  const blocks: Block[] = [];
  for (const m of messages) {
    if (isRoundMessage(m)) {
      const kind = m.kind as "proposal" | "critique";
      // An owner's word or a note in the middle of a round does not split it: its answers stay
      // side by side, and the word shows after the round.
      const open = [...blocks]
        .reverse()
        .find(
          (b): b is Extract<Block, { type: "round" }> =>
            b.type === "round" && b.round === m.round && b.kind === kind,
        );
      if (open && !open.messages.some((x) => x.author === m.author)) {
        open.messages.push(m);
        continue;
      }
      blocks.push({
        type: "round",
        key: `round-${m.round}-${m.id}`,
        round: m.round,
        kind,
        messages: [m],
      });
      continue;
    }
    blocks.push({ type: "message", key: `m-${m.id}`, message: m });
  }
  return blocks;
}

/** A round's heading: "Round 1: each agent's own plan", "Round 2: debate". */
export function roundTitle(b: { round: number; kind: "proposal" | "critique" }): string {
  return b.kind === "proposal"
    ? `Round ${b.round}: each agent's own plan`
    : `Round ${b.round}: debate`;
}

/** A folded round in one line: "Round 1: 4 plans". */
export function roundSummary(b: {
  round: number;
  kind: "proposal" | "critique";
  messages: unknown[];
}): string {
  const n = b.messages.length;
  return b.kind === "proposal"
    ? `Round ${b.round}: ${n} ${n === 1 ? "plan" : "plans"}`
    : `Round ${b.round}: ${n} ${n === 1 ? "answer" : "answers"} in the debate`;
}

/** Whether this round block is the one the agents are working on now. */
export function isCurrentRound(
  b: { round: number; kind: "proposal" | "critique" },
  room: Pick<CouncilView, "phase" | "round">,
): boolean {
  if (room.phase !== "rounds" || b.round !== room.round) return false;
  return b.round === 1 ? b.kind === "proposal" : b.kind === "critique";
}
