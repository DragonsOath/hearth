import { statSync } from "node:fs";
import path from "node:path";

/**
 * A PC joined for a setup job (Professional Installer, 12-10) is someone else's: the installer's
 * Hearth works on it over the link, but must never leave an AI sign-in of its own there. These are
 * the requests that would, refused when they come over the link while the job runs. The PC's
 * owner, signed in at the PC itself, can still do all of them.
 */
const REFUSED: [method: string, path: RegExp][] = [
  // Signing Claude Code in, and the code step of that sign-in.
  ["POST", /^\/api\/agent\/claude\/sign-in(\/[^/]+\/code)?$/],
  // Connecting Ember to an AI service (Claude Code, Codex, Ollama and the rest).
  ["POST", /^\/api\/agent\/providers\/[^/]+\/connect$/],
  // Where Ollama is (shared from the installer's Hearth, or typed in), and preparing its model.
  ["PUT", /^\/api\/engine\/ollama$/],
  ["POST", /^\/api\/engine\/ollama\/prepare$/],
  // Ember's Browser, driven by hand: a sign-in there would stay in that PC's browser profile.
  ["POST", /^\/api\/browser\/owner(\/input)?$/],
];

export const SETUP_JOB_REFUSAL =
  "This PC is someone else's, joined for a setup job, so AI sign-ins and Ember's Browser can't be used on it from your Hearth. Its owner can connect their own AI on the PC itself after the hand-over.";

/** The refusal for a request over the link to a setup-job PC, or null when it may go ahead. */
export function setupJobRefusal(method: string, url: string): string | null {
  const path = url.split("?")[0]!.replace(/\/+$/, "");
  // An escaped address (/api/agent/claude/%73ign-in) reaches the same route once decoded.
  if (path.includes("%")) return SETUP_JOB_REFUSAL;
  const m = method.toUpperCase();
  return REFUSED.some(([rm, re]) => rm === m && re.test(path)) ? SETUP_JOB_REFUSAL : null;
}

/**
 * The same for live connections over the link (12-19): the War Room's terminal runs Claude Code
 * on the PC itself, where a sign-in typed into it would stay. Refused while the job runs.
 */
export function setupJobSocketRefusal(url: string): string | null {
  const p = url.split("?")[0]!.replace(/\/+$/, "");
  return p === "/api/engine/ws/term" || p.includes("%") ? SETUP_JOB_REFUSAL : null;
}

/**
 * The AI sign-ins on this PC, by name (12-19). No secret is read: only whether a sign-in file is
 * there, and which AI Ember uses. Taken when a setup job starts and again at the hand-over, so
 * one that appeared while the job ran (through the link, a remote desktop, anything) stops the
 * hand-over until it is signed out. (Claude Code on macOS keeps its sign-in in the Keychain,
 * which this can't see; Hearth's own refusals still apply there.)
 */
export function aiSignIns(o: {
  home: string;
  env: NodeJS.ProcessEnv;
  operator?: string | null;
}): Record<string, string> {
  const out: Record<string, string> = {};
  const there = (name: string, file: string) => {
    try {
      if (statSync(file).isFile()) out[name] = "signed in";
    } catch {
      // Not there: not signed in.
    }
  };
  there(
    "Claude Code",
    path.join(o.env.CLAUDE_CONFIG_DIR || path.join(o.home, ".claude"), ".credentials.json"),
  );
  there("Codex", path.join(o.env.CODEX_HOME || path.join(o.home, ".codex"), "auth.json"));
  if (o.operator) out["Ember's AI connection"] = o.operator;
  return out;
}

/** The sign-ins that are new or different since the job started. */
export function signInsSince(
  before: Record<string, string>,
  now: Record<string, string>,
): string[] {
  return Object.keys(now).filter((k) => now[k] !== before[k]);
}

/** Why a hand-over stopped: AI sign-ins appeared on the PC while the job ran. */
export function signInsLeftMessage(names: string[]): string {
  const how: Record<string, string> = {
    "Claude Code": "Claude Code: run claude on that PC and type /logout",
    Codex: "Codex: run codex logout on that PC",
    "Ember's AI connection": "Ember's AI connection: disconnect it in Ember's settings on that PC",
  };
  const list =
    names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `Hand over stopped: ${list} ${names.length === 1 ? "was" : "were"} signed in on this PC while the setup job ran, and nothing of yours may stay on it. Sign out first (${names.map((n) => how[n] ?? n).join("; ")}), then hand over again. Nothing was changed.`;
}
