import type { JobStep } from "./jobs";
import type { ActionKind } from "./policy";

/**
 * Approvals in plain words (the owner, 12-25: "tell me in layman's terms what you're doing,
 * otherwise what's the point of asking?"). Every approval leads with what it will do, why, and
 * one honest line about its effect. The effect line is always Hearth's own reading, never the
 * AI's claim; the code behind it stays one tap away (Settings, Ember, Show commands).
 */

/** What an approval would do to the owner's systems, from least to most serious. */
export type ApprovalEffect = "looks" | "unsure" | "changes" | "destructive";

export const APPROVAL_EFFECTS: readonly ApprovalEffect[] = [
  "looks",
  "unsure",
  "changes",
  "destructive",
];

/** The more serious of two effects. */
export const worseEffect = (a: ApprovalEffect, b: ApprovalEffect): ApprovalEffect =>
  APPROVAL_EFFECTS.indexOf(a) >= APPROVAL_EFFECTS.indexOf(b) ? a : b;

export const ONLY_LOOKS = "Only looks. Changes nothing.";

/** An approval, in plain words, as every screen and notice shows it. */
export interface PlainApproval {
  /** What it will do, one short plain sentence each. */
  what: string[];
  /** Whose words `what` is: the AI's (checked against Hearth's reading) or Hearth's own. */
  by: "ember" | "hearth";
  effect: ApprovalEffect;
  /** The honest effect line. Always written by Hearth from the command or steps themselves. */
  effectLine: string;
  /** The AI's words and Hearth's reading disagree: said plainly, and Hearth's reading is shown. */
  warning?: string;
  /** Why: the owner's own request this work serves. */
  why?: string;
}

/** A short list in a sentence: "a", "a and b", "a, b and c", "a, b and 2 more". */
export function listWords(items: string[], max = 3): string {
  const seen = [...new Set(items.filter(Boolean))];
  if (seen.length > max) {
    const more = seen.length - (max - 1);
    return `${seen.slice(0, max - 1).join(", ")} and ${more} more`;
  }
  if (seen.length <= 1) return seen[0] ?? "";
  return `${seen.slice(0, -1).join(", ")} and ${seen[seen.length - 1]}`;
}

/** Plan steps that delete for good, whatever their parameters. */
const DESTRUCTIVE_KINDS: ReadonlySet<ActionKind> = new Set<ActionKind>([
  "app-radarr-delete-file",
  "app-sonarr-delete-file",
  "app-plex-delete-media",
  "app-qbt-remove-with-data",
  "app-arr-delete",
]);

/** Hearth's own step labels that say a step deletes or wipes. */
const DESTRUCTIVE_LABEL = /\b(delet(e|es|ing)|eras(e|es|ing)|wip(e|es|ing)|format(s|ting)?)\b/i;

const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);

/**
 * A plan's honest effect line, from the steps themselves (Hearth wrote each step's label and
 * decided whether it changes anything; the AI's title and reason are not used).
 */
export function planEffect(steps: Pick<JobStep, "kind" | "label" | "changes">[]): {
  effect: ApprovalEffect;
  effectLine: string;
} {
  const changing = steps.filter((s) => s.changes);
  if (!changing.length) return { effect: "looks", effectLine: ONLY_LOOKS };
  const gone = changing.filter(
    (s) => DESTRUCTIVE_KINDS.has(s.kind) || DESTRUCTIVE_LABEL.test(s.label),
  );
  if (gone.length)
    return {
      effect: "destructive",
      effectLine: `Can't be undone: ${listWords(
        gone.map((s) => lowerFirst(s.label)),
        2,
      )}.`,
    };
  return {
    effect: "changes",
    effectLine: `Changes: ${listWords(
      changing.map((s) => lowerFirst(s.label)),
      2,
    )}.`,
  };
}
