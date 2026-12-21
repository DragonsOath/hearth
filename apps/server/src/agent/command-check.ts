import path from "node:path";

/**
 * Security checklist F20, part A (docs/design/EMBER_COMMAND_CHECKS.md): every shell command Ember
 * types goes to Hearth before it runs, and Hearth decides by the owner's ask level, not the AI.
 *
 * The classifier is deliberately conservative: a command is a "read" only when every part of it
 * is a known reading program with no way to write, run another program, or reach a protected
 * path. Anything Hearth can't read with confidence counts as a change.
 */

export type CommandKind = "read" | "small" | "risky" | "protected";
export type AskLevel = "strict" | "moderate" | "free";
export type CommandDecision =
  | { action: "allow"; kind: CommandKind }
  | { action: "ask"; kind: CommandKind; why: string }
  | { action: "deny"; kind: CommandKind; why: string };

/** Programs that only read (with the flags they take), on their own. */
const READERS = new Set([
  "ls",
  "dir",
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "wc",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "find",
  "stat",
  "file",
  "du",
  "df",
  "free",
  "uptime",
  "uname",
  "whoami",
  "id",
  "hostname",
  "date",
  "echo",
  "printf",
  "pwd",
  "which",
  "type",
  "env",
  "printenv",
  "ps",
  "top",
  "lsblk",
  "lsusb",
  "lspci",
  "ip",
  "ss",
  "netstat",
  "ping",
  "dig",
  "nslookup",
  "host",
  "journalctl",
  "dmesg",
  "nproc",
  "lscpu",
  "sort",
  "uniq",
  "cut",
  "tr",
  "column",
  "jq",
  "tree",
  "realpath",
  "dirname",
  "basename",
  "sha256sum",
  "md5sum",
  "diff",
  "cmp",
  "true",
  "test",
  "[",
]);

/** Subcommands that only read, for programs that also change things. */
const READ_SUBCOMMANDS: Record<string, Set<string>> = {
  git: new Set([
    "status",
    "log",
    "diff",
    "show",
    "branch",
    "remote",
    "rev-parse",
    "ls-files",
    "blame",
    "describe",
    "tag",
  ]),
  docker: new Set(["ps", "images", "inspect", "logs", "stats", "version", "info", "top", "port"]),
  systemctl: new Set([
    "status",
    "is-active",
    "is-enabled",
    "list-units",
    "list-timers",
    "show",
    "cat",
  ]),
  npm: new Set(["ls", "list", "view", "outdated", "--version", "-v"]),
  pnpm: new Set(["ls", "list", "why", "outdated", "--version", "-v"]),
  node: new Set(["--version", "-v"]),
  python3: new Set(["--version", "-V"]),
  python: new Set(["--version", "-V"]),
};

/** Small, easily undone changes (inside the project folder). */
const SMALL = new Set(["mkdir", "touch", "cp", "mv", "tee", "sed", "git"]);
const SMALL_GIT = new Set(["add", "commit", "stash", "checkout", "switch", "restore", "init"]);

/** Ways a "read" could run something else or write: never a read. */
const SHELL_TRICKS =
  /\$\(|`|\beval\b|\bexec\b|\bsource\b|<\(|>\(|\bxargs\b|-exec\b|-execdir\b|-delete\b|\bsh\s+-c\b|\bbash\s+-c\b|\bpython3?\s+-c\b|\bnode\s+-e\b|\bperl\s+-e\b/;

export interface CommandContext {
  /** The project folder the run works in: small changes there are small. */
  projectDir?: string;
  /** Hearth's data, keys, vault and backups, and the Docker socket: never touched by a command. */
  protectedPaths: string[];
}

/** Splits on ; && || | and newlines, outside quotes (enough to judge each part). */
function parts(command: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      cur += c;
      continue;
    }
    // "&" next to ">" is part of a redirection (2>&1, &>), not "run in the background".
    const redirectAmp = c === "&" && (command[i - 1] === ">" || command[i + 1] === ">");
    if (!redirectAmp && (c === ";" || c === "\n" || c === "|" || c === "&")) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const words = (part: string) =>
  part
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.replace(/^['"]|['"]$/g, ""));

/** Forward slashes, no trailing slash, lower case (no regex over the input: linear time). */
const norm = (p: string) => {
  const s = p.replace(/\\/g, "/");
  let end = s.length;
  while (end > 0 && s[end - 1] === "/") end--;
  return s.slice(0, end).toLowerCase();
};

const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
const isSpace = (c: string | undefined) => c === " " || c === "\t";

/**
 * A part's output redirections (`> file`, `>> file`, `2> file`, `&> file`; not `>&1`), and the part
 * without them. One pass, left to right, outside quotes (linear time, whatever the input).
 */
function redirections(part: string): { targets: string[]; rest: string } {
  const targets: string[] = [];
  let rest = "";
  let quote: string | null = null;
  for (let i = 0; i < part.length; i++) {
    const c = part[i]!;
    if (quote) {
      rest += c;
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      rest += c;
      continue;
    }
    if (c !== ">") {
      rest += c;
      continue;
    }
    // The fd before it ("2>", "&>") belongs to the redirection, not to a word.
    if (isDigit(rest[rest.length - 1]) || rest[rest.length - 1] === "&") rest = rest.slice(0, -1);
    let j = i + 1;
    if (part[j] === ">") j++;
    // ">&1", ">&2", ">&-": into another output, not a file.
    if (part[j] === "&") {
      j++;
      while (j < part.length && (isDigit(part[j]) || part[j] === "-")) j++;
      i = j - 1;
      continue;
    }
    while (j < part.length && isSpace(part[j])) j++;
    let target = "";
    let q: string | null = null;
    while (j < part.length && (q || !isSpace(part[j]))) {
      const d = part[j++]!;
      if (q) {
        if (d === q) q = null;
        else target += d;
      } else if (d === "'" || d === '"') q = d;
      else target += d;
    }
    targets.push(target);
    rest += " ";
    i = j - 1;
  }
  return { targets, rest };
}

export function classifyCommand(command: string, ctx: CommandContext): CommandKind {
  const text = command.trim();
  if (!text) return "read";
  const prot = ctx.protectedPaths.map(norm).filter(Boolean);
  const lower = norm(text);
  if (prot.some((p) => lower.includes(p)) || /docker\.sock/.test(lower)) return "protected";
  if (/\bsudo\b|\bsu\b|\bdoas\b|\bpkexec\b/.test(text)) return "risky";
  if (SHELL_TRICKS.test(text)) return "risky";
  let kind: CommandKind = "read";
  const raise = (k: CommandKind) => {
    const order: CommandKind[] = ["read", "small", "risky", "protected"];
    if (order.indexOf(k) > order.indexOf(kind)) kind = k;
  };
  for (const part of parts(text)) {
    // Writing to a file through the shell: small inside the project, risky elsewhere.
    const { targets, rest } = redirections(part);
    for (const target of targets) {
      if (target === "/dev/null") continue; // discarding output is still a read
      raise(target && insideProject(target, ctx.projectDir) ? "small" : "risky");
    }
    const [prog0, ...args] = words(rest);
    const prog = path.basename(prog0 ?? "").replace(/\.exe$/i, "");
    if (!prog) continue;
    // ". script" runs a script in this shell (like source).
    if (prog0 === ".") {
      raise("risky");
      continue;
    }
    if (READERS.has(prog)) continue;
    const sub = args.find((a) => !a.startsWith("-")) ?? args[0];
    if (READ_SUBCOMMANDS[prog]?.has(sub ?? "")) continue;
    if (SMALL.has(prog) && (prog !== "git" || SMALL_GIT.has(sub ?? ""))) {
      const targets = args.filter((a) => !a.startsWith("-"));
      if (prog === "sed" && !args.some((a) => a.startsWith("-i"))) continue; // sed without -i reads
      raise(targets.every((t) => insideProject(t, ctx.projectDir)) ? "small" : "risky");
      continue;
    }
    raise("risky");
  }
  return kind;
}

function insideProject(target: string, projectDir?: string): boolean {
  if (!projectDir) return false;
  if (target.startsWith("~")) return false;
  const abs = path.isAbsolute(target) ? target : path.join(projectDir, target);
  const rel = path.relative(projectDir, abs);
  return !rel.startsWith("..") && !path.isAbsolute(rel);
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
      kind === "small"
        ? "You chose to be asked before every change."
        : "It changes something outside the project, or can't be put back easily.",
  };
}
