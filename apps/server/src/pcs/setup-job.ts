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
  const m = method.toUpperCase();
  return REFUSED.some(([rm, re]) => rm === m && re.test(path)) ? SETUP_JOB_REFUSAL : null;
}
