import { ONLY_LOOKS, type PlainApproval } from "@dragon-control/core";
import { analyzeCommand, type CommandAnalysis, type CommandContext } from "./command-check";
import { mayBeChangingProgram } from "./command-rules";

/**
 * A command in plain words (the owner, 12-25: "these allow buttons are pointless, it's just code.
 * Tell me in layman's terms what you're doing"). Every approval leads with what it will do, why,
 * and one honest line about its effect.
 *
 * The AI's own description is welcome but never trusted alone: the effect line is always Hearth's
 * reading of the command itself (agent/command-check.ts), and when the AI's words leave out a
 * change Hearth found, Hearth says so and shows its own words instead.
 */

const MAX_WORDS = 300;

/** A name as a person would say it: "." is this folder, a long path keeps its end. */
function nice(thing: string): string {
  if (thing === "." || thing === "./") return "this folder";
  if (thing === "..") return "the folder above";
  return thing.length > 64 ? `...${thing.slice(-60)}` : thing;
}

function joined(things: string[], max = 4): string {
  const seen = [...new Set(things.map(nice).filter(Boolean))];
  if (seen.length > max)
    return `${seen.slice(0, max - 1).join(", ")} and ${seen.length - (max - 1)} more`;
  if (seen.length <= 1) return seen[0] ?? "";
  return `${seen.slice(0, -1).join(", ")} and ${seen[seen.length - 1]}`;
}

/** Hearth's own description, from its reading: one sentence per kind of thing it does. */
export function hearthWords(a: CommandAnalysis): string[] {
  if (a.kind === "protected") return ["Reach into Hearth's own data, keys or backups"];
  const loud = a.steps.filter((s) => !s.quiet);
  // A command Hearth couldn't read whole: only the parts that surely change something are named
  // (their names are worth knowing); the rest would be guesses.
  const steps = a.unreadable
    ? a.steps.filter((s) => s.effect === "changes" || s.effect === "destructive")
    : loud.length
      ? loud
      : a.steps;
  // Steps that say the same thing are one sentence: "Read the logs of flaresolverr and gluetun".
  const groups = new Map<string, string[]>();
  for (const s of steps) groups.set(s.say, [...(groups.get(s.say) ?? []), ...s.things]);
  const out: string[] = [];
  for (const [say, things] of groups) {
    const list = joined(things);
    out.push(
      say.includes("%s")
        ? say.replace(/ ?%s/, list ? ` ${list}` : "").replace(/\s+/g, " ")
        : list
          ? `${say} ${list}`
          : say,
    );
  }
  if (a.unreadable || !out.length) out.unshift("Run a command Hearth can't read with confidence");
  return out.slice(0, 8);
}

/** The honest effect line. Always Hearth's own, whatever the AI said. */
export function effectLine(a: CommandAnalysis): string {
  if (a.kind === "protected")
    return "Not allowed: it touches Hearth's own data, keys or backups, or the Docker socket.";
  if (a.effect === "looks") return ONLY_LOOKS;
  const does = (effect: string) => [
    ...new Set(a.steps.filter((s) => s.effect === effect && s.does).map((s) => s.does!)),
  ];
  const gone = does("destructive");
  const changes = does("changes");
  const why =
    a.unreadable ?? a.steps.find((s) => s.effect === "unsure" && s.unsure)?.unsure ?? undefined;
  const more = why ? ` Part of it Hearth can't read (${why}), so it may do more.` : "";
  if (a.effect === "destructive")
    return `Can't be undone: ${gone.join("; ")}.${changes.length ? ` It also ${changes.join("; ")}.` : ""}${more}`;
  if (a.effect === "changes") return `Changes: ${changes.join("; ")}.${more}`;
  return `May change something. Hearth can't tell from the command alone: ${
    why ?? "it isn't a command Hearth knows only looks"
  }.`;
}

const CHANGE_WORDS =
  /\b(restart|stop|start|kill|remov|delet|eras|wip|prun|install|uninstall|updat|upgrad|writ|sav|edit|chang|modif|set|creat|add|mov|renam|copy|copi|replac|overwrit|reset|clean|clear|drop|push|pull|download|upload|send|post|appl|enabl|disabl|execut|build|deploy|migrat|fix|repair|mount|format|reboot|shut|paus|resum|recreat|truncat|append|patch|commit|merg|switch|configur|turn|discard|purg)/i;
const GONE_WORDS =
  /\b(delet|remov|eras|wip|prun|drop|destroy|overwrit|reset|clean|clear|purg|discard|format|truncat|throw|uninstall)/i;

/** The AI's description, tidied, or nothing when it isn't plain words (code, or too thin). */
export function cleanDescription(description: string | undefined, command: string): string {
  const d = (description ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_WORDS);
  if (d.length < 8 || !d.includes(" ")) return "";
  // Code is not a description: shell punctuation, flags, or the command said again.
  if (/[|&$`<>{}\\]|(^|\s)--?[a-z]/i.test(d)) return "";
  if (command.replace(/\s+/g, " ").trim().startsWith(d)) return "";
  return d;
}

const sentence = (s: string) => {
  const t = s.trim().replace(/[.;,]+$/, "");
  return t ? t[0]!.toUpperCase() + t.slice(1) : "";
};

/** A reading of a command, as the approval shows it. */
export function plainCommand(
  a: CommandAnalysis,
  command: string,
  o: { description?: string; task?: string } = {},
): PlainApproval {
  const own = hearthWords(a);
  const line = effectLine(a);
  const said = cleanDescription(o.description || a.comment, command);
  const why = (o.task ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const base = { effect: a.effect, effectLine: line, ...(why ? { why } : {}) };
  if (!said) return { ...base, what: own, by: "hearth" };
  // The AI's words are checked against Hearth's reading, never the other way round.
  const hidesChange =
    (a.effect === "changes" || a.effect === "destructive" || a.kind === "protected") &&
    !CHANGE_WORDS.test(said);
  const hidesLoss = a.effect === "destructive" && !GONE_WORDS.test(said);
  if (hidesChange || hidesLoss)
    return {
      ...base,
      what: own,
      by: "hearth",
      warning: `Ember described this as "${said}". That doesn't mention ${
        hidesChange ? "a change" : "that something is deleted or overwritten"
      }, and Hearth read the command itself: it does. These are Hearth's own words.`,
    };
  const what = said
    .split(/;\s+|\.\s+(?=[A-Z])/)
    .map(sentence)
    .filter(Boolean)
    .slice(0, 6);
  return { ...base, what: what.length ? what : own, by: what.length ? "ember" : "hearth" };
}

/* ---------- a permission box read off a screen (Remote Control) ---------- */

/** A line of plain description, not a line of command. Errs towards "command". */
function isSentence(line: string): boolean {
  const words = line.trim().split(/\s+/);
  if (words.length < 2 || !/^[A-Z][a-z']*$/.test(words[0]!)) return false;
  if (/[|&;<>$`\\/={}*~"]/.test(line) || words.some((w) => w.startsWith("-"))) return false;
  return !mayBeChangingProgram(words[0]!);
}

/**
 * Claude Code's own permission box, as Remote Control shows it (engine/remote.ts reads it off the
 * screen): the plain words to lead with, and the code to keep behind "Show the command". Only for
 * boxes Hearth can read; anything else is shown as Claude Code wrote it.
 */
export function plainPermission(
  box: { title: string; details: string[] },
  ctx: CommandContext,
): (PlainApproval & { command: string }) | undefined {
  const lines = box.details.map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return undefined;
  if (/^bash( command)?$/i.test(box.title.trim())) {
    // Claude Code prints the command, then its one-line description. The last line is taken for
    // the description only when it can't be a line of command (isSentence); otherwise the whole
    // box is read as the command, which can only make Hearth's reading more careful.
    const last = lines[lines.length - 1]!;
    const split = lines.length > 1 && isSentence(last);
    const command = (split ? lines.slice(0, -1) : lines).join("\n");
    const a = analyzeCommand(command, ctx);
    return { ...plainCommand(a, command, split ? { description: last } : {}), command };
  }
  const file = lines[0]!;
  if (/^(edit|update|create|write|overwrite)( file)?$/i.test(box.title.trim()))
    return {
      what: [`${/^(create|write)/i.test(box.title) ? "Create" : "Edit"} the file ${nice(file)}`],
      by: "hearth",
      effect: "changes",
      effectLine: `Changes: ${/^(create|write)/i.test(box.title) ? "creates" : "edits"} the file ${nice(file)}.`,
      command: lines.join("\n"),
    };
  return undefined;
}

/**
 * The notice for a command that waits on the owner (Discord, ntfy and the other "Needs your
 * attention" destinations): the same plain words as the prompt in Hearth, and never the code.
 */
export function commandApprovalMessage(
  pending: { run: string; plain: PlainApproval },
  appUrl?: string,
): { title: string; lines: string[]; severity: "warning"; link?: string } {
  const { plain } = pending;
  return {
    title:
      plain.effect === "destructive"
        ? "Ember is waiting for your OK to delete something"
        : "Ember is waiting for your OK",
    lines: [
      `What it will do: ${plain.what.join(". ")}.`,
      ...(plain.why ? [`Why: your request, "${plain.why}"`] : []),
      plain.effectLine,
      ...(plain.warning ? [plain.warning] : []),
      "Open Hearth to allow or decline. It waits 10 minutes, then doesn't run.",
    ],
    severity: "warning",
    ...(appUrl ? { link: appUrl } : {}),
  };
}
