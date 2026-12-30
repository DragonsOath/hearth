import { worseEffect, type ApprovalEffect } from "@dragon-control/core";
import { lex, type Word } from "./command-lex";
import { judge, type Verdict } from "./command-rules";

/**
 * Security checklist F20, part A (docs/design/EMBER_COMMAND_CHECKS.md): every shell command Ember
 * types goes to Hearth before it runs, and Hearth decides by the owner's ask level, not the AI.
 *
 * The classifier is deliberately conservative: a command is a "read" only when every part of it
 * is a known reading program with no way to write, run another program, or reach a protected
 * path. Anything Hearth can't read with confidence counts as a change.
 *
 * The same reading gives each approval its plain words (agent/command-plain.ts): what each part
 * does and its honest effect. "Only looks" is said only of a command that is a read here.
 */

export type CommandKind = "read" | "small" | "risky" | "protected";
export type AskLevel = "strict" | "moderate" | "free";
export type CommandDecision =
  | { action: "allow"; kind: CommandKind }
  | { action: "ask"; kind: CommandKind; why: string }
  | { action: "deny"; kind: CommandKind; why: string };

export interface CommandContext {
  /** The project folder the run works in: small changes there are small. */
  projectDir?: string;
  /** Hearth's data, keys, vault and backups, and the Docker socket: never touched by a command. */
  protectedPaths: string[];
  /**
   * Where the run's shell is now, when Hearth followed an earlier "cd" (the project folder when
   * absent). `null`: an earlier command moved somewhere Hearth couldn't follow.
   */
  cwd?: string | null;
}

/** One part of a command, judged and put in plain words. */
export interface CommandStep extends Verdict {
  /** Moving to a folder, or a filter in a pipe: left out of the plain words unless it is all there is. */
  quiet?: boolean;
}

export interface CommandAnalysis {
  kind: CommandKind;
  /** Hearth's own reading of what it does to the owner's systems. "looks" only when kind is "read". */
  effect: ApprovalEffect;
  steps: CommandStep[];
  /** Comment lines before the first command (the AI's own description, when its tool has no field). */
  comment: string;
  /** Why Hearth couldn't read the whole command, in plain words. */
  unreadable?: string;
  /** Where the shell is after it: a folder, or `null` when Hearth couldn't follow. */
  cwd: string | null | undefined;
}

const ORDER: CommandKind[] = ["read", "small", "risky", "protected"];

/* ---------- paths, without touching the disk ---------- */

const slash = (p: string) => p.replace(/\\/g, "/");
const isAbsolute = (p: string) => p.startsWith("/") || /^[A-Za-z]:\//.test(p);

/** A path from a folder, with "." and ".." worked out. Undefined when there is nothing to start from. */
export function resolveFrom(base: string | null | undefined, target: string): string | undefined {
  const t = slash(target);
  const full = isAbsolute(t) ? t : base ? `${slash(base)}/${t}` : undefined;
  if (full === undefined) return undefined;
  // [\s\S], not ".": a path can hold a line break (12-29: a null here ended a Lair run).
  const m = /^([A-Za-z]:)?([\s\S]*)$/.exec(full)!;
  const out: string[] = [];
  for (const seg of m[2]!.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return `${m[1] ?? ""}/${out.join("/")}`;
}

/** Forward slashes, no trailing slash, lower case (no regex over the input: linear time). */
const norm = (p: string) => {
  const s = slash(p);
  let end = s.length;
  while (end > 0 && s[end - 1] === "/") end--;
  return s.slice(0, end).toLowerCase();
};

const inside = (child: string, parent: string) =>
  child === parent || child.startsWith(parent.endsWith("/") ? parent : `${parent}/`);

/** Output that goes nowhere or to the screen: not a file. */
const NOT_A_FILE = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty", "nul"]);

/** A program named with its folder, in one of the system's own program folders. */
const SYSTEM_PROGRAM = /^(\/usr)?(\/local)?\/s?bin\/[^/]+$|^\/opt\/homebrew\/bin\/[^/]+$/;

/** Words that mean "run this other thing", wherever they stand in a command. */
const RUNS_ANOTHER = new Set(["eval", "exec", "source", "xargs", "sudo", "doas", "pkexec", "su"]);

export function analyzeCommand(command: string, ctx: CommandContext): CommandAnalysis {
  const text = command.trim();
  const startCwd = ctx.cwd === undefined ? ctx.projectDir : ctx.cwd;
  if (!text) return { kind: "read", effect: "looks", steps: [], comment: "", cwd: startCwd };
  const lexed = lex(text);
  const steps: CommandStep[] = [];
  let cwd: string | null | undefined = startCwd;
  let kind: CommandKind = "read";
  const raise = (k: CommandKind) => {
    if (ORDER.indexOf(k) > ORDER.indexOf(kind)) kind = k;
  };

  // Windows: Git Bash writes C:\Users as /c/Users.
  const winish = [ctx.projectDir, ...ctx.protectedPaths].some((p) => p && /^[A-Za-z]:/.test(p));
  const key = (p: string) => {
    const s = norm(p);
    return winish ? s.replace(/^\/([a-z])(\/|$)/, "$1:$2") : s;
  };
  const prot = ctx.protectedPaths.map(key).filter(Boolean);
  const isProtected = (resolved: string | undefined) =>
    resolved !== undefined && prot.some((p) => inside(key(resolved), p));
  const holdsProtected = (resolved: string) => prot.some((p) => inside(p, key(resolved)));
  /**
   * Whether a word names something inside a protected folder, from anywhere the shell might be.
   * "maybe": a wildcard that starts in a folder holding one, so it could match into it.
   */
  const reaches = (w: Word): "yes" | "maybe" | "no" => {
    let found: "maybe" | "no" = "no";
    for (const piece of [w.text, ...w.text.split("=").slice(1)]) {
      let t = piece;
      let wild = false;
      if (w.dynamic) {
        // A wildcard or variable: judge the folder the fixed start of it names.
        const stop = t.search(/[*?[{$~]/);
        if (stop === 0) continue;
        if (stop > 0) {
          t = t.slice(0, t.lastIndexOf("/", stop) + 1);
          wild = true;
        }
        if (!t) continue;
      }
      for (const base of new Set([cwd, startCwd, ctx.projectDir])) {
        const at = resolveFrom(base ?? undefined, t);
        if (isProtected(at)) return "yes";
        if (wild && at !== undefined && holdsProtected(at)) found = "maybe";
      }
    }
    return found;
  };
  /** A folder (as written, or where the shell is) that holds one of Hearth's own folders. */
  const overProtected = (names: Word[]): boolean => {
    const from = [cwd, startCwd, ctx.projectDir];
    if (!names.length) return from.some((b) => b && holdsProtected(b));
    return names.some((w) =>
      from.some((b) => {
        const at = resolveFrom(b ?? undefined, w.text);
        return at !== undefined && holdsProtected(at);
      }),
    );
  };
  const refused = (): CommandAnalysis => ({
    kind: "protected",
    effect: "changes",
    steps: [],
    comment: lexed.comment,
    cwd,
  });

  // The whole text first, as written: a protected path anywhere in it, quoted or not.
  const lower = norm(text);
  if (prot.some((p) => lower.includes(p)) || /docker\.sock/.test(lower)) return refused();

  const inProject = (w: Word): boolean => {
    if (!ctx.projectDir || w.dynamic || w.text.startsWith("~")) return false;
    const at = resolveFrom(cwd ?? undefined, w.text);
    return at !== undefined && inside(key(at), key(ctx.projectDir));
  };

  for (const part of lexed.parts) {
    const all = [...part.words, ...part.reads, ...part.writes.map((x) => x.target)];
    const reach = all.map(reaches);
    if (reach.includes("yes")) return refused();
    if (reach.includes("maybe")) {
      raise("risky");
      steps.push({
        kind: "risky",
        effect: "unsure",
        say: "Use a wildcard next to Hearth's own files",
        things: [],
        unsure: "a wildcard in it could reach Hearth's own data",
        quiet: true,
      });
    }
    if (part.words.some((w) => !w.quoted && RUNS_ANOTHER.has(w.text))) raise("risky");

    // Writing to a file through the shell: small inside the project, risky elsewhere.
    for (const { target, append } of part.writes) {
      if (NOT_A_FILE.has(target.text.toLowerCase())) continue;
      const small = inProject(target);
      raise(small ? "small" : "risky");
      steps.push({
        kind: small ? "small" : "risky",
        effect: "changes",
        say: append ? "Add to the end of the file" : "Write the file",
        things: [target.text],
        does: append
          ? `adds to the end of the file ${target.text}`
          : `writes the file ${target.text}, replacing what is in it`,
      });
    }

    let words = part.words;
    // "timeout 30 <command>" and "time <command>" only wrap the command that follows.
    if (words[0]?.text === "time" && words.length > 1) words = words.slice(1);
    if (words[0]?.text === "timeout" && /^\d+(\.\d+)?[smhd]?$/.test(words[1]?.text ?? ""))
      words = words.slice(2);
    const first = words[0];
    if (!first) continue;
    // A program named through a variable or wildcard could be anything.
    if (first.dynamic) {
      raise("risky");
      steps.push({
        kind: "risky",
        effect: "unsure",
        say: "Run a program Hearth can't name",
        things: [],
        unsure: "the program's name is only known when it runs",
      });
      continue;
    }
    const named = slash(first.text);
    // A program run from a folder ("./cat", "/tmp/ls") is not the system's reader of that name:
    // only a bare name, or one in the system's own program folders, is judged by its name.
    if (named.includes("/") && !SYSTEM_PROGRAM.test(named)) {
      raise("risky");
      steps.push({
        kind: "risky",
        effect: "unsure",
        say: "Run the program",
        things: [first.text],
        unsure: `Hearth doesn't know the program ${first.text}`,
      });
      continue;
    }
    const prog = (named.split("/").pop() ?? "").replace(/\.exe$/i, "");
    const args = words.slice(1);

    if (prog === "cd") {
      const to = args.filter((w) => !w.text.startsWith("-"));
      const target = to.length === 1 && !to[0]!.dynamic ? resolveFrom(cwd, to[0]!.text) : undefined;
      // Followed only to a plain folder that neither is nor holds Hearth's own data: from there
      // every name in the rest of the command is still checked against the protected folders.
      if (target !== undefined && !holdsProtected(target)) {
        cwd = target;
        steps.push({
          kind: "read",
          effect: "looks",
          say: "Go to the folder",
          things: [to[0]!.text],
          quiet: true,
        });
      } else {
        cwd = null;
        raise("risky");
        steps.push({
          kind: "risky",
          effect: "unsure",
          say: "Move to another folder",
          things: to.map((w) => w.text).slice(0, 1),
          unsure: "it moves to a folder Hearth can't follow it into",
        });
      }
      continue;
    }

    const verdict = judge({ prog, args, piped: part.piped, inProject });
    // A search through every file under a folder that holds Hearth's own data would read it.
    const flags = args.filter((w) => /^-[A-Za-z]/.test(w.text)).map((w) => w.text);
    const walks =
      prog === "rg" ||
      (/^(e|f)?grep$/.test(prog) && flags.some((f) => /^-[A-Za-z]*[rR]/.test(f))) ||
      (/^(e|f)?grep$|^diff$/.test(prog) &&
        args.some((w) => /^--(dereference-)?recursive$/.test(w.text))) ||
      (prog === "diff" && flags.some((f) => /^-[A-Za-z]*r/.test(f)));
    if (walks && verdict.kind === "read") {
      const where = args.filter((w) => !w.text.startsWith("-"));
      // The first name is what to look for, not where.
      if (
        overProtected(prog === "diff" ? where : where.slice(1)) ||
        (where.length > 0 && overProtected(where))
      ) {
        verdict.kind = "risky";
        verdict.effect = "unsure";
        verdict.unsure = "it reads every file under a folder that holds Hearth's own data";
      }
    }
    // Anything that can't be put back is never a small change.
    if (verdict.effect === "destructive" && verdict.kind === "small") verdict.kind = "risky";
    raise(verdict.kind);
    steps.push({ ...verdict, ...(verdict.filter && part.piped ? { quiet: true } : {}) });
  }

  if (lexed.unreadable) raise("risky");
  let effect: ApprovalEffect = lexed.unreadable ? "unsure" : "looks";
  for (const s of steps) effect = worseEffect(effect, s.effect);
  // "Only looks" is said only of a command that is a read in every part.
  if (kind !== "read" && effect === "looks") effect = "unsure";
  if (kind === "read" && effect !== "looks") kind = "risky";
  return {
    kind,
    effect,
    steps,
    comment: lexed.comment,
    ...(lexed.unreadable ? { unreadable: lexed.unreadable } : {}),
    cwd,
  };
}

export function classifyCommand(command: string, ctx: CommandContext): CommandKind {
  return analyzeCommand(command, ctx).kind;
}

/** What happens to a command of this kind at this ask level (the design's table). */
export function decideCommand(kind: CommandKind, level: AskLevel): CommandDecision {
  if (kind === "protected")
    return {
      action: "deny",
      kind,
      why: "It touches Hearth's own data, keys or backups, or the Docker socket directly. Ember never does that; Hearth's own approved steps do.",
    };
  if (kind === "read") return { action: "allow", kind };
  if (level === "free") return { action: "allow", kind };
  if (kind === "small" && level === "moderate") return { action: "allow", kind };
  return {
    action: "ask",
    kind,
    why:
      level === "strict"
        ? "You chose to be asked before every change."
        : "You chose to be asked before risky steps.",
  };
}
