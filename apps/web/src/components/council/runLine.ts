import type { CouncilView } from "@dragon-control/core";

/**
 * The line beside Stop while a Council is working (12-24, the owner: "I thought they would talk
 * forever"): where it is, and so that it will end. "Round 2 of 3, 3 agents thinking". Nothing here
 * touches the screen, so it can be tested on its own.
 */
export function runLine(
  room: Pick<CouncilView, "phase" | "round" | "maxRounds" | "thinking" | "steps">,
): string {
  const n = room.thinking.length;
  const who = n ? `, ${n} ${n === 1 ? "agent" : "agents"} thinking` : "";
  // Agents answering the owner, outside the rounds (before Start, or between them).
  if (n && room.thinking.every((t) => t.what === "answering you")) return `Answering you${who}`;
  switch (room.phase) {
    case "rounds":
      return `Round ${Math.max(room.round, 1)} of ${room.maxRounds}${who}`;
    case "synthesis":
      return `Writing up one plan for you${who}`;
    case "doing": {
      const total = room.steps.length;
      const done = room.steps.filter((s) => s.status === "done" || s.status === "skipped").length;
      const at = room.steps.find((s) => s.status === "working")?.n ?? Math.min(done + 1, total);
      return total ? `Step ${at} of ${total}${who}` : `Doing the work${who}`;
    }
    default:
      return `Working${who}`;
  }
}
