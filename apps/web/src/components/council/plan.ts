import type { CouncilView } from "@dragon-control/core";

/** The step numbers a step's words lean on ("from step 5"), so skipping one can be flagged. */
export function stepsUsed(text: string): number[] {
  const found = new Set<number>();
  for (const m of text.matchAll(/\bsteps?\s+(\d+)(?:\s*(?:,|and|&)\s*(\d+))*/gi))
    for (const d of m[0].match(/\d+/g) ?? []) found.add(Number(d));
  return [...found];
}

/**
 * The plan in one line (12-25, the owner: "the plan takes too much space, it needs to be smaller,
 * out of sight"): the room shows this beside a Plan button, and the plan itself opens only when he
 * asks for it. `needs` is how many steps wait for him, for the small count on the button: every
 * step while the plan waits for his approval, then only the ones that are his to do or approve.
 */
export function planLine(
  room: Pick<CouncilView, "phase" | "steps">,
): { text: string; needs: number } | null {
  const n = room.steps.length;
  if (!n) return null;
  const steps = n === 1 ? "1 step" : `${n} steps`;
  if (room.phase === "review") return { text: `Plan: ${steps}, ready for your approval`, needs: n };
  const needs = room.steps.filter(
    (s) => s.status === "yours" || s.status === "needs-approval",
  ).length;
  const done = room.steps.filter((s) => s.status === "done" || s.status === "skipped").length;
  if (needs)
    return { text: `Plan: ${steps}, ${needs} ${needs === 1 ? "needs" : "need"} you`, needs };
  if (done === n) return { text: `Plan: ${steps}, all done`, needs: 0 };
  const failed = room.steps.some((s) => s.status === "failed");
  return {
    text: `Plan: ${steps}, ${done} done${failed ? ", 1 did not work" : ""}`,
    needs: 0,
  };
}
