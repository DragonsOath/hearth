/**
 * "Check my setup" (docs/design/INVESTIGATION.md): one read-only sweep, judged in plain words.
 * A check that could not look says so ("unseen"); it is never reported as healthy.
 */

export type CheckStatus = "ok" | "attention" | "problem" | "unseen";
export type CheckArea = "network" | "resent" | "pressure" | "kernel" | "hearth";

export interface CheckItem {
  area: CheckArea;
  status: CheckStatus;
  title: string;
  detail: string;
  evidence?: string[];
  /** A finding with more (its number, for opening it). */
  findingNumber?: number;
}

export interface SetupCheck {
  checkedAt: string;
  /** Worst first: problems, then attention, then what couldn't be seen, then what is fine. */
  items: CheckItem[];
  /** One sentence for the top: all good, or what needs you. */
  headline: string;
  /** Whether this machine's own health was looked at (host administration on), and if not, why. */
  host: { looked: boolean; why?: string };
}

export const CHECK_ORDER: Record<CheckStatus, number> = {
  problem: 0,
  attention: 1,
  unseen: 2,
  ok: 3,
};
