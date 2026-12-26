import type { ApprovalEffect } from "@dragon-control/core";
import type { Word } from "./command-lex";

/**
 * What one program run is, and how to say it in plain words (agent/command-check.ts asks this for
 * each part of a command). Conservative on purpose: a run is a read only when the program is a
 * known reader AND nothing in its arguments can write a file, run another program or change a
 * setting. Anything else is a change, or "Hearth can't tell", never a read.
 */

export interface Invocation {
  /** The program's name, without its folder or ".exe". */
  prog: string;
  args: Word[];
  /** Its input is the output of the command before it. */
  piped: boolean;
  /** Whether a file it names is inside the project folder (false when Hearth can't tell). */
  inProject: (w: Word) => boolean;
}

export interface Verdict {
  kind: "read" | "small" | "risky";
  effect: ApprovalEffect;
  /** What it does, as the start of a sentence: "Read the logs of". "%s" marks where the things go. */
  say: string;
  /** What it does it to: container names, files, addresses. Steps that say the same are joined. */
  things: string[];
  /** For the effect line: "restarts jellyfin (it is offline for a moment)". */
  does?: string;
  /** Why Hearth can't be sure what it does. */
  unsure?: string;
  /** Only passes on what it was given (grep, tail, sort in a pipe): not worth a line of its own. */
  filter?: boolean;
}

const look = (say: string, things: string[] = [], filter = false): Verdict => ({
  kind: "read",
  effect: "looks",
  say,
  things,
  ...(filter ? { filter } : {}),
});
const change = (say: string, things: string[], does: string, small = false): Verdict => ({
  kind: small ? "small" : "risky",
  effect: "changes",
  say,
  things,
  does,
});
const gone = (say: string, things: string[], does: string): Verdict => ({
  kind: "risky",
  effect: "destructive",
  say,
  things,
  does,
});
const unsure = (say: string, things: string[], why: string): Verdict => ({
  kind: "risky",
  effect: "unsure",
  say,
  things,
  unsure: why,
});

const texts = (a: Word[]) => a.map((w) => w.text);
const isFlag = (t: string) => t.startsWith("-") && t !== "-";
/** Arguments that aren't flags (file names, container names, patterns). */
const names = (a: Word[]) => texts(a).filter((t) => !isFlag(t));
const has = (a: Word[], ...flags: string[]) => texts(a).some((t) => flags.includes(t));
const hasPrefix = (a: Word[], ...prefixes: string[]) =>
  texts(a).some((t) => prefixes.some((p) => t.startsWith(p)));
/**
 * A one-letter flag, alone, bundled with others or with its value attached: "-o", "-no out",
 * "-o/tmp/x". Errs towards yes: a letter anywhere in the run of letters after the dash counts.
 */
const hasShort = (a: Word[], letters: string) =>
  texts(a).some(
    (t) =>
      /^-[A-Za-z]/.test(t) &&
      [...(/^-([A-Za-z]*)/.exec(t)?.[1] ?? "")].some((c) => letters.includes(c)),
  );
/** The value after a flag ("-u jellyfin", "--unit=jellyfin"). */
function valueOf(a: Word[], ...flags: string[]): string | undefined {
  const t = texts(a);
  for (let i = 0; i < t.length; i++) {
    if (flags.includes(t[i]!)) return t[i + 1];
    for (const f of flags)
      if (f.startsWith("--") && t[i]!.startsWith(`${f}=`)) return t[i]!.slice(f.length + 1);
  }
  return undefined;
}
/** Arguments that aren't flags and aren't the value of one of the given flags. */
function namesWithout(a: Word[], valued: string[]): string[] {
  const t = texts(a);
  const out: string[] = [];
  for (let i = 0; i < t.length; i++) {
    if (valued.includes(t[i]!)) {
      i++;
      continue;
    }
    if (!isFlag(t[i]!)) out.push(t[i]!);
  }
  return out;
}
/** "ghcr.io/flaresolverr/flaresolverr:latest" reads as "flaresolverr". */
const imageName = (ref: string) => {
  const last = ref.split("/").pop() ?? ref;
  const [name, tag] = last.split(/[:@]/);
  return tag && tag !== "latest" && !/^sha256/.test(tag) && tag.length <= 20
    ? `${name} (${tag})`
    : (name ?? ref);
};
const here = (list: string[]) => (list.length ? list : ["this folder"]);
const hostOf = (url: string) => {
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]*@)?([^/:?#]+)/i.exec(url);
  return m?.[1] ?? url;
};

/** Programs that only read, whatever their flags. */
const PLAIN_READERS: Record<string, (a: Word[], piped: boolean) => Verdict> = {
  ls: (a) => look("List the files in", here(names(a))),
  dir: (a) => look("List the files in", here(names(a))),
  cat: (a, piped) => fileReader(names(a), piped),
  head: (a, piped) => fileReader(namesWithout(a, ["-n", "-c", "--lines", "--bytes"]), piped),
  tail: (a, piped) => fileReader(namesWithout(a, ["-n", "-c", "--lines", "--bytes"]), piped),
  wc: (a, piped) =>
    names(a).length ? look("Count the lines in", names(a)) : look("Count the lines", [], piped),
  grep: (a, piped) => searcher(a, piped),
  egrep: (a, piped) => searcher(a, piped),
  fgrep: (a, piped) => searcher(a, piped),
  stat: (a) => look("Check the details of", names(a)),
  du: (a) => look("Measure how much space is used by", here(names(a))),
  df: () => look("Check free disk space"),
  free: () => look("Check memory use"),
  uptime: () => look("Check how long this machine has been running"),
  uname: () => look("Check the system's version"),
  whoami: () => look("Check which account it runs as"),
  id: () => look("Check which account it runs as"),
  echo: () => look("Print some text", [], true),
  printf: () => look("Print some text", [], true),
  pwd: () => look("Check which folder it is in"),
  which: (a) => look("Check where a program is installed:", names(a)),
  type: (a) => look("Check where a program is installed:", names(a)),
  printenv: () => look("Read this run's environment settings"),
  ps: () => look("List the running programs"),
  top: () => look("List the running programs"),
  lsblk: () => look("List the drives"),
  lsusb: () => look("List the USB devices"),
  lspci: () => look("List the hardware devices"),
  netstat: () => look("List open network connections and ports"),
  ping: (a) =>
    look(
      "Check whether %s answers",
      namesWithout(a, ["-c", "-i", "-W", "-w", "-s", "-t"]).slice(-1),
    ),
  dig: (a) =>
    look(
      "Look up the address of",
      names(a)
        .filter((t) => !/^[+@]/.test(t))
        .slice(0, 1),
    ),
  nslookup: (a) => look("Look up the address of", names(a).slice(0, 1)),
  host: (a) => look("Look up the address of", names(a).slice(0, 1)),
  nproc: () => look("Check the processor"),
  lscpu: () => look("Check the processor"),
  cut: (a, piped) => fileReader([], piped || !names(a).length),
  tr: (_a, piped) => fileReader([], piped || true),
  column: (a, piped) => fileReader(names(a), piped),
  jq: (a, piped) => fileReader(names(a).slice(1), piped),
  realpath: () => look("Work out a file's full path", [], true),
  dirname: () => look("Work out a file's full path", [], true),
  basename: () => look("Work out a file's full path", [], true),
  sha256sum: (a) => look("Check the fingerprint of", names(a)),
  md5sum: (a) => look("Check the fingerprint of", names(a)),
  diff: (a) => look("Compare", names(a)),
  cmp: (a) => look("Compare", names(a)),
  true: () => look("Check a condition", [], true),
  test: () => look("Check a condition", [], true),
  "[": () => look("Check a condition", [], true),
};

function fileReader(files: string[], piped: boolean): Verdict {
  return files.length ? look("Read", files) : look("Read what it was given", [], piped || true);
}

function searcher(a: Word[], piped: boolean): Verdict {
  const rest = namesWithout(a, ["-e", "-f", "-m", "-A", "-B", "-C", "--include", "--exclude"]);
  // The first name is what to look for, unless -e gave it; the rest are where.
  const where = has(a, "-e", "-f") ? rest : rest.slice(1);
  if (!where.length && piped) return look("Keep the matching lines", [], true);
  return look("Search", here(where));
}

/** A sed script that can only print, delete or swap text on its way through (no files, no programs). */
function safeSedScript(script: string): boolean {
  // Lines by number or by a /pattern/, then print, delete, quit or number them.
  const at = String.raw`(?:\d+|\$|/(?:\\.|[^/\\\n])*/)`;
  if (new RegExp(`^(?:${at})?(?:,${at})?[pdq=]?$`).test(script)) return true;
  const m = /^s(.)/.exec(script);
  if (!m) return false;
  const d = m[1]!;
  if (/[\\\n\w\s]/.test(d)) return false;
  const esc = d.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  // s<d>pattern<d>replacement<d>flags, with no unescaped delimiter inside, and only the flags
  // that can't write a file (w) or run a program (e).
  return new RegExp(
    `^s${esc}(?:\\\\.|[^\\\\\\n${esc}])*${esc}(?:\\\\.|[^\\\\\\n${esc}])*${esc}[gIip0-9]*$`,
  ).test(script);
}

/** Readers with flags or forms that write, run something, or change a setting: checked first. */
function guardedReader(prog: string, a: Word[], piped: boolean): Verdict | undefined {
  const t = texts(a);
  const n = names(a);
  switch (prog) {
    case "less":
    case "more":
      if (hasShort(a, "oOk") || hasPrefix(a, "--log-file", "--LOG-FILE", "--lesskey"))
        return unsure("Read a file with %s", [prog], "it is told to write a file too");
      return fileReader(n, piped);
    case "sort":
      if (hasShort(a, "o") || hasPrefix(a, "--output", "--compress-program"))
        return unsure("Sort into a file", [], "it writes a file or runs another program");
      return fileReader(namesWithout(a, ["-k", "-t", "-S", "-T"]), piped);
    case "uniq":
      if (namesWithout(a, ["-f", "-s", "-w"]).length > 1)
        return unsure("Remove repeated lines into a file", [], "it writes a second file");
      return fileReader(n.slice(0, 1), piped);
    case "tree":
      if (hasShort(a, "oR") || hasPrefix(a, "--output"))
        return unsure("List files into a file", [], "it writes files");
      return look("List the files in", here(namesWithout(a, ["-L", "-P", "-I"])));
    case "find": {
      if (has(a, "-delete"))
        return gone(
          "Find and delete files in",
          here(findRoots(t)),
          `deletes files it finds in ${here(findRoots(t)).join(", ")}`,
        );
      if (t.some((x) => /^-(exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(x)))
        return unsure(
          "Find files in %s and run something on them",
          here(findRoots(t)),
          "it runs another program on what it finds, or writes a file",
        );
      return look("Look for files in", here(findRoots(t)));
    }
    case "file":
      if (hasShort(a, "C") || has(a, "--compile"))
        return unsure("Build a file-type list", [], "it writes a file");
      return look("Check what kind of file %s is", n);
    case "ss":
      if (hasShort(a, "K") || has(a, "--kill"))
        return change("Close network connections", [], "closes open network connections");
      return look("List open network connections and ports");
    case "date": {
      const free = namesWithout(a, ["-d", "--date", "-r", "--reference", "-f", "--file"]);
      // "-Iseconds" is a way of printing, not "-s".
      const flags = a.filter((w) => !w.text.startsWith("-I"));
      if (hasShort(flags, "s") || hasPrefix(a, "--set") || free.some((x) => !x.startsWith("+")))
        return change("Set this machine's date and time", [], "sets this machine's clock");
      return look("Check the date and time");
    }
    case "hostname":
      if (n.length || hasShort(a, "Fb") || has(a, "--file", "--boot"))
        return change("Rename this machine", n, "changes this machine's name");
      return look("Check this machine's name");
    case "env":
      // "env NAME=value program" runs a program: only the bare list is a read.
      if (a.length)
        return unsure("Run a program with changed settings", [], "it starts another program");
      return look("Read this run's environment settings");
    case "rg":
      if (hasPrefix(a, "--pre", "--hostname-bin"))
        return unsure("Search with a helper program", [], "it runs another program on each file");
      return searcher(a, piped);
    case "ip": {
      const flagsOk = t
        .filter(isFlag)
        .every((f) =>
          /^-(4|6|br|brief|c|color|o|oneline|s|stats|statistics|d|details|j|json|p|pretty|h|human|r|resolve|a|all)$/.test(
            f,
          ),
        );
      const verb = n[1];
      if (!flagsOk || (verb !== undefined && !/^(show|list|ls|lst|sh|get|s|l)$/.test(verb)))
        return change(
          "Change this machine's network settings",
          [],
          "changes this machine's network settings",
        );
      return look("Check the network addresses and routes");
    }
    case "journalctl": {
      if (
        hasPrefix(a, "--vacuum") ||
        has(
          a,
          "--rotate",
          "--flush",
          "--sync",
          "--relinquish-var",
          "--smart-relinquish-var",
          "--setup-keys",
          "--update-catalog",
        )
      )
        return gone("Clear out the system log", [], "deletes or moves old system log entries");
      const unit = valueOf(a, "-u", "--unit");
      return unit ? look("Read the system log for", [unit]) : look("Read the system log");
    }
    case "dmesg":
      if (
        hasShort(a, "CcDEn") ||
        has(a, "--clear", "--read-clear", "--console-off", "--console-on", "--console-level")
      )
        return change("Clear the kernel's messages", [], "clears the kernel's message log");
      return look("Read the kernel's messages");
    case "sed": {
      const inPlace = t.some((x) => /^(-[A-Za-z]*i|--in-place)/.test(x));
      if (inPlace) return undefined; // a change: judged with the other small changes
      const rest = namesWithout(a, ["-e", "-f", "--expression", "--file"]);
      const scripts = has(a, "-e", "--expression")
        ? t.filter((_x, i) => t[i - 1] === "-e" || t[i - 1] === "--expression")
        : rest.slice(0, 1);
      const files = has(a, "-e", "--expression") ? rest : rest.slice(1);
      const flagsOk = t
        .filter(isFlag)
        .every((f) =>
          /^(-[nErszu]+|-e|--quiet|--silent|--regexp-extended|--expression|--null-data|--separate|--unbuffered|--posix|--debug)$/.test(
            f,
          ),
        );
      if (!flagsOk || !scripts.length || !scripts.every(safeSedScript))
        return unsure(
          "Run a text-editing script",
          files,
          "its script can write files or run programs",
        );
      return files.length
        ? look("Read part of", files)
        : look("Pick out part of the text", [], true);
    }
    default:
      return undefined;
  }
}

/** The folders a find starts from: the names before its first test. */
function findRoots(t: string[]): string[] {
  const out: string[] = [];
  for (const x of t) {
    if (isFlag(x) || x === "!" || x === "(") break;
    out.push(x);
  }
  return out;
}

/* ---------- git ---------- */

function git(a: Word[], inv: Invocation): Verdict {
  const t = texts(a);
  // Global options before the subcommand: -C <folder> and --no-pager are harmless; "-c name=value"
  // can make git run any program, so it is never a read.
  let i = 0;
  // "-C <folder>" works in another folder: its changes are not the project's small ones.
  const elsewhere = t[0] === "-C" || t.includes("-C");
  while (i < t.length && isFlag(t[i]!)) {
    if (t[i] === "-C") i += 2;
    else if (t[i] === "--no-pager" || t[i] === "-P") i++;
    else
      return unsure(
        "Run Git with changed settings",
        [],
        "its settings can make Git run other programs",
      );
  }
  const sub = t[i] ?? "";
  const rest = a.slice(i + 1);
  const r = texts(rest);
  const rn = names(rest);
  if (
    ["status", "log", "diff", "show", "rev-parse", "ls-files", "blame", "describe"].includes(sub)
  ) {
    if (hasPrefix(rest, "--output", "--ext-diff"))
      return unsure(
        "Write Git information into a file",
        [],
        "it writes a file or runs another program",
      );
    const says: Record<string, string> = {
      status: "Check what has changed in the project (Git)",
      log: "Read the project's history (Git)",
      diff: "Show what has changed in the project (Git)",
      show: "Read a saved change in the project's history (Git)",
      blame: "Check who last changed each line (Git)",
    };
    return look(says[sub] ?? "Read the project's Git details");
  }
  if (sub === "branch") {
    const listing = has(
      rest,
      "--list",
      "-l",
      "--merged",
      "--no-merged",
      "--contains",
      "--no-contains",
      "--points-at",
    );
    const flagsOk = r
      .filter(isFlag)
      .every((f) =>
        /^(-a|--all|-r|--remotes|-v|-vv|--verbose|--list|-l|--show-current|--no-color|--color(=.*)?|--merged|--no-merged|--contains|--no-contains|--points-at|--sort=.*|--format=.*)$/.test(
          f,
        ),
      );
    if (flagsOk && (listing || !rn.length)) return look("List the project's branches (Git)");
    if (has(rest, "-D") || (has(rest, "-d", "--delete") && has(rest, "-f", "--force")))
      return gone(
        "Delete the Git branch",
        rn,
        `deletes the branch ${rn.join(", ")}, even if its work isn't merged`,
      );
    if (has(rest, "-d", "--delete"))
      return change("Delete the merged Git branch", rn, `deletes the branch ${rn.join(", ")}`);
    return change("Create or change a Git branch", rn, "creates or changes a branch");
  }
  if (sub === "tag") {
    const flagsOk = r
      .filter(isFlag)
      .every((f) => /^(-l|--list|-n\d*|--sort=.*|--contains|--points-at|--format=.*)$/.test(f));
    if (flagsOk && (!rn.length || has(rest, "-l", "--list", "--contains", "--points-at")))
      return look("List the project's tags (Git)");
    return change("Create or delete a Git tag", rn, "creates or deletes a tag");
  }
  if (sub === "remote") {
    if (
      !r.length ||
      (r.length === 1 && /^(-v|--verbose)$/.test(r[0]!)) ||
      (/^(show|get-url)$/.test(rn[0] ?? "") && !r.slice(1).some(isFlag))
    )
      return look("Check where the project's code is kept online (Git)");
    return change(
      "Change where the project's code is kept online",
      [],
      "changes the project's Git remotes",
    );
  }
  const targets = rest.filter((w) => !isFlag(w.text));
  const small = !elsewhere && targets.every((w) => inv.inProject(w));
  switch (sub) {
    case "add":
      return change(
        "Mark files to be saved in the project's history (Git)",
        [],
        "marks files for the next save in Git",
        small,
      );
    case "commit":
      return change(
        "Save the project's changes in its history (Git)",
        [],
        "saves a new entry in the project's Git history",
        small,
      );
    case "init":
      return change("Start Git history in", here(rn), "creates a Git history folder", small);
    case "stash":
      if (/^(drop|clear)$/.test(rn[0] ?? ""))
        return gone(
          "Throw away set-aside changes (Git)",
          [],
          "throws away changes that were set aside in Git",
        );
      return change(
        "Set the project's unsaved changes aside (Git)",
        [],
        "sets unsaved changes aside (they can be brought back)",
        small,
      );
    case "switch":
      if (has(rest, "--discard-changes", "-f", "--force"))
        return gone(
          "Switch branch and discard unsaved changes (Git)",
          rn,
          "discards unsaved changes in the project",
        );
      return change(
        "Switch the project to the branch",
        rn,
        `switches the project to the branch ${rn.join(", ")}`,
        small,
      );
    case "checkout":
      if (has(rest, "--", ".", "-f", "--force") || r.includes("--"))
        return gone(
          "Put files back as they were last saved (Git)",
          [],
          "discards unsaved changes to files in the project",
        );
      return change(
        "Switch the project to",
        rn,
        `switches the project to ${rn.join(", ") || "another branch"}`,
        small,
      );
    case "restore":
      if (has(rest, "--staged") && !has(rest, "--worktree"))
        return change(
          "Unmark files for saving (Git)",
          [],
          "unmarks files for the next save in Git",
          small,
        );
      return gone(
        "Put files back as they were last saved (Git)",
        rn,
        `discards unsaved changes to ${rn.join(", ") || "files in the project"}`,
      );
    case "reset":
      if (has(rest, "--hard"))
        return gone(
          "Reset the project to an earlier save (Git)",
          [],
          "discards unsaved changes and moves the project back",
        );
      return change("Undo marking or saving in Git", [], "moves the project's Git history pointer");
    case "clean":
      return gone(
        "Delete files Git doesn't track",
        [],
        "deletes files in the project that Git doesn't track",
      );
    case "push":
      if (hasPrefix(rest, "--force", "-f") || hasShort(rest, "f"))
        return gone(
          "Overwrite the online copy of the project (Git)",
          [],
          "overwrites history in the online copy of the project",
        );
      return change(
        "Upload the project's saved changes (Git)",
        [],
        "uploads saved changes to where the project is kept online",
      );
    case "pull":
    case "fetch":
    case "merge":
    case "rebase":
    case "clone":
      return change(
        `Bring in changes from another copy of the project (git ${sub})`,
        [],
        "downloads or merges changes into the project",
      );
    default:
      return unsure(
        "Run a Git command (git %s)",
        [sub || "?"],
        "Hearth doesn't know what this Git command changes",
      );
  }
}

/* ---------- docker ---------- */

const DOCKER_READS = new Set([
  "ps",
  "images",
  "inspect",
  "logs",
  "stats",
  "version",
  "info",
  "top",
  "port",
  "diff",
  "history",
]);
const DOCKER_GROUP_READS: Record<string, Set<string>> = {
  image: new Set(["ls", "list", "inspect", "history"]),
  container: new Set(["ls", "list", "ps", "inspect", "logs", "top", "port", "stats", "diff"]),
  network: new Set(["ls", "list", "inspect"]),
  volume: new Set(["ls", "list", "inspect"]),
  system: new Set(["df", "info"]),
};
const COMPOSE_READS = new Set(["ps", "logs", "images", "top", "version", "ls", "port"]);
const COMPOSE_VALUED = [
  "-f",
  "--file",
  "-p",
  "--project-name",
  "--project-directory",
  "--env-file",
  "--profile",
  "--ansi",
  "--progress",
];
const LOG_VALUED = ["--since", "--until", "--tail", "-n"];
const FORMAT_VALUED = ["--format", "-f", "--filter", "--type", "-n", "--last"];

function dockerRead(sub: string, rest: Word[]): Verdict {
  const since = valueOf(rest, "--since");
  const when = since && /^\d+[smhd]$/.test(since) ? ` from the last ${spell(since)}` : "";
  // "-f" follows a log, and is the format everywhere else.
  const n = namesWithout(rest, sub === "logs" ? LOG_VALUED : FORMAT_VALUED);
  switch (sub) {
    case "ps":
    case "ls":
    case "list":
      return look("List the containers");
    case "images":
      return look("List the app images on this machine");
    case "logs":
      return look(`Read the logs${when} of`, n);
    case "inspect":
      return look("Read the settings of", n.map(imageName));
    case "stats":
    case "top":
      return look("Check how much the containers are using", n);
    case "port":
      return look("Check which ports are open on", n);
    case "diff":
    case "history":
      return look("Check what changed inside", n.map(imageName));
    default:
      return look("Check Docker's own details");
  }
}

const spell = (d: string) => {
  const m = /^(\d+)([smhd])$/.exec(d)!;
  const unit = { s: "second", m: "minute", h: "hour", d: "day" }[m[2] as "s" | "m" | "h" | "d"];
  return `${m[1]} ${unit}${m[1] === "1" ? "" : "s"}`;
};

function compose(a: Word[]): Verdict {
  const t = texts(a);
  let i = 0;
  while (i < t.length && isFlag(t[i]!)) i += COMPOSE_VALUED.includes(t[i]!) ? 2 : 1;
  const sub = t[i] ?? "";
  const rest = a.slice(i + 1);
  const n = namesWithout(rest, LOG_VALUED);
  const which = n.length ? n : ["this Compose project's apps"];
  if (COMPOSE_READS.has(sub)) {
    if (sub === "logs") return look("Read the logs of", which);
    return look("List a Compose project's containers");
  }
  switch (sub) {
    case "config":
      // It prints every setting with the passwords and keys from the project's .env filled in,
      // and can write a file: asked first, never a plain read.
      return unsure(
        "Print a Compose project's full settings",
        [],
        "it prints the project's settings with its passwords and keys filled in, and can write a file",
      );
    case "up":
      return change(
        "Start or update",
        which,
        `starts or recreates ${which.join(", ")} (an app may be offline for a moment)`,
      );
    case "down":
      if (has(rest, "-v", "--volumes"))
        return gone(
          "Stop and remove a Compose project and its saved data",
          [],
          "removes this Compose project's containers and deletes its data volumes",
        );
      return change(
        "Stop and remove a Compose project's containers",
        [],
        "stops and removes this Compose project's containers (its files and data stay)",
      );
    case "restart":
      return change(
        "Restart",
        which,
        `restarts ${which.join(", ")} (offline for a moment while it restarts)`,
      );
    case "stop":
    case "kill":
    case "pause":
      return change("Stop", which, `stops ${which.join(", ")} (offline until started again)`);
    case "start":
    case "unpause":
      return change("Start", which, `starts ${which.join(", ")}`);
    case "pull":
      return change(
        "Download newer versions of",
        which,
        `downloads newer images for ${which.join(", ")}`,
      );
    case "rm":
      return gone(
        "Remove stopped containers of",
        which,
        `removes containers of ${which.join(", ")}`,
      );
    default:
      return unsure(
        "Run a Docker Compose command (%s)",
        [sub || "?"],
        "Hearth doesn't know what this Compose command changes",
      );
  }
}

function docker(a: Word[]): Verdict {
  const t = texts(a);
  // An option before the subcommand can point Docker at another machine: never a read.
  if (t[0] && isFlag(t[0]))
    return unsure(
      "Run Docker with special options",
      [],
      "its options can point Docker somewhere else",
    );
  const sub = t[0] ?? "";
  const rest = a.slice(1);
  const n = names(rest);
  if (sub === "compose") return compose(rest);
  if (DOCKER_READS.has(sub)) return dockerRead(sub, rest);
  const group = DOCKER_GROUP_READS[sub];
  if (group) {
    const verb = t[1] ?? "";
    const tail = a.slice(2);
    if (group.has(verb) && !(t[1] && isFlag(t[1]))) {
      if (sub === "image")
        return verb === "inspect" || verb === "history"
          ? look("Check the details of the image", namesWithout(tail, FORMAT_VALUED).map(imageName))
          : look("List the app images on this machine");
      if (sub === "container") return dockerRead(verb, tail);
      if (sub === "network") return look("Check Docker's networks");
      if (sub === "volume") return look("Check Docker's storage volumes");
      return look("Check how much space Docker uses");
    }
    const what = names(tail);
    // "docker container restart x" is "docker restart x".
    if (sub === "container" && verb !== "prune") return docker(a.slice(1));
    if (sub === "image" && verb === "pull") return docker(a.slice(1));
    if (verb === "prune" || (sub === "volume" && verb === "rm"))
      return gone(
        `Delete Docker ${sub}s`,
        what,
        sub === "volume"
          ? `deletes Docker volumes and the data in them`
          : `deletes unused Docker ${sub}s`,
      );
    if (verb === "rm" && sub === "container")
      return gone(
        "Remove the container",
        what,
        `removes the container ${what.join(", ")} (anything saved only inside it is lost)`,
      );
    if (verb === "rm" && sub === "image")
      return change(
        "Remove the image",
        what.map(imageName),
        `removes the image ${what.map(imageName).join(", ")} (it can be downloaded again)`,
      );
    return unsure(
      `Change Docker's ${sub}s (%s)`,
      [verb || "?"],
      "Hearth doesn't know what this Docker command changes",
    );
  }
  switch (sub) {
    case "restart":
      return change(
        "Restart",
        n,
        `restarts ${n.join(", ")} (offline for a moment while it restarts)`,
      );
    case "stop":
    case "kill":
    case "pause":
      return change("Stop", n, `stops ${n.join(", ")} (offline until started again)`);
    case "start":
    case "unpause":
      return change("Start", n, `starts ${n.join(", ")}`);
    case "rm":
      return gone(
        "Remove the container",
        n,
        `removes the container ${n.join(", ")} (anything saved only inside it is lost)`,
      );
    case "rmi":
      return change(
        "Remove the image",
        n.map(imageName),
        `removes the image ${n.map(imageName).join(", ")} (it can be downloaded again)`,
      );
    case "pull":
      return change(
        "Download the image",
        n.map(imageName),
        `downloads the image ${n.map(imageName).join(", ")}`,
      );
    case "exec":
      return unsure(
        "Run a command inside the container",
        n.slice(0, 1),
        "Hearth can't see what the command inside the container changes",
      );
    case "run":
      return unsure("Start a new container", [], "Hearth can't see what the new container does");
    case "system":
    case "builder":
      return gone("Clean up Docker", [], "deletes unused Docker containers, images or data");
    default:
      return unsure(
        "Run a Docker command (docker %s)",
        [sub || "?"],
        "Hearth doesn't know what this Docker command changes",
      );
  }
}

/* ---------- other programs that change things ---------- */

const SYSTEMCTL_READS = new Set([
  "status",
  "is-active",
  "is-enabled",
  "is-failed",
  "list-units",
  "list-unit-files",
  "list-timers",
  "list-sockets",
  "list-dependencies",
  "show",
  "cat",
]);

function systemctl(a: Word[]): Verdict {
  const t = texts(a);
  const sub = t.find((x) => !isFlag(x)) ?? t[0] ?? "";
  const units = names(a).filter((x) => x !== sub);
  if (SYSTEMCTL_READS.has(sub))
    return units.length ? look("Check the status of", units) : look("List this machine's services");
  const which = units.length ? units : ["a service"];
  switch (sub) {
    case "restart":
    case "reload":
    case "try-restart":
    case "reload-or-restart":
      return change(
        "Restart",
        which,
        `restarts ${which.join(", ")} (offline for a moment while it restarts)`,
      );
    case "stop":
      return change("Stop", which, `stops ${which.join(", ")} (offline until started again)`);
    case "start":
      return change("Start", which, `starts ${which.join(", ")}`);
    case "enable":
    case "disable":
    case "mask":
    case "unmask":
      return change(
        `Set whether %s starts with this machine`,
        which,
        `changes whether ${which.join(", ")} starts with this machine`,
      );
    case "reboot":
    case "poweroff":
    case "halt":
    case "suspend":
    case "hibernate":
      return change("Restart or turn off this machine", [], "restarts or turns off this machine");
    default:
      return unsure(
        "Change this machine's services (systemctl %s)",
        [sub || "?"],
        "Hearth doesn't know what this command changes",
      );
  }
}

const PACKAGE_READS: Record<string, Set<string>> = {
  npm: new Set(["ls", "list", "view", "outdated", "--version", "-v"]),
  pnpm: new Set(["ls", "list", "why", "outdated", "--version", "-v"]),
  node: new Set(["--version", "-v"]),
  python3: new Set(["--version", "-V"]),
  python: new Set(["--version", "-V"]),
};

const INSTALLERS = new Set([
  "apt",
  "apt-get",
  "dnf",
  "yum",
  "pacman",
  "apk",
  "zypper",
  "brew",
  "snap",
  "flatpak",
  "pip",
  "pip3",
  "pipx",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "cargo",
  "gem",
  "go",
  "winget",
  "choco",
  "scoop",
]);

function installer(prog: string, a: Word[]): Verdict {
  const t = texts(a);
  const sub = t.find((x) => !isFlag(x)) ?? "";
  const pkgs = names(a).filter((x) => x !== sub);
  if (/^(install|add|i|-S)$/.test(sub))
    return change(
      "Install software",
      pkgs,
      `installs ${pkgs.join(", ") || "software"} on this machine`,
    );
  if (/^(remove|uninstall|purge|rm|autoremove|-R)$/.test(sub))
    return change(
      "Remove software",
      pkgs,
      `removes ${pkgs.join(", ") || "software"} from this machine`,
    );
  if (/^(update|upgrade|dist-upgrade|full-upgrade|up)$/.test(sub))
    return change(
      "Update software",
      pkgs,
      `updates ${pkgs.join(", ") || "software"} on this machine`,
    );
  if (/^(run|test|exec|start|build|dlx|x)$/.test(sub))
    return unsure(
      `Run the project's "%s" script`,
      [pkgs[0] ?? sub],
      "Hearth can't see what the script does",
    );
  return unsure(`Run ${prog} (%s)`, [sub || "?"], "Hearth doesn't know what this command changes");
}

function web(prog: string, a: Word[]): Verdict {
  const urls = texts(a).filter(
    (t) => /^[a-z][a-z0-9+.-]*:\/\//i.test(t) || /^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(t),
  );
  const hosts = urls.map(hostOf);
  const method = (valueOf(a, "-X", "--request") ?? "").toUpperCase();
  const sends =
    hasPrefix(
      a,
      "-d",
      "--data",
      "--json",
      "-F",
      "--form",
      "-T",
      "--upload-file",
      "--post-data",
      "--post-file",
      "--body-data",
      "--body-file",
    ) ||
    (method !== "" && method !== "GET" && method !== "HEAD");
  if (sends)
    return change(
      "Send information to",
      hosts,
      `sends a change or data to ${hosts.join(", ") || "a web address"}`,
    );
  if (prog === "wget" || hasPrefix(a, "-o", "-O", "--output", "--remote-name"))
    return change(
      "Download a file from",
      hosts,
      `downloads a file from ${hosts.join(", ") || "a web address"} onto this machine`,
    );
  // A plain request usually only reads, but some apps act on one (their whole API is "GET"), and
  // what it asks leaves this machine: Hearth won't promise it changes nothing.
  return unsure(
    "Ask %s for information",
    hosts.length ? hosts : ["a web address"],
    "some apps act on a web request like this, and Hearth can't see what the other side does with it",
  );
}

function deleter(prog: string, a: Word[]): Verdict {
  const n = names(a);
  return gone(
    prog === "rmdir" ? "Delete the empty folder" : "Delete",
    n,
    `deletes ${n.join(", ") || "files"}`,
  );
}

/** The small, easily undone changes (design table): small inside the project, risky outside it. */
function smallChange(prog: string, inv: Invocation): Verdict | undefined {
  const targets = inv.args.filter((w) => !isFlag(w.text));
  const n = texts(targets);
  const small = targets.length > 0 && targets.every((w) => inv.inProject(w));
  switch (prog) {
    case "mkdir":
      return change("Create the folder", n, `creates the folder ${n.join(", ")}`, small);
    case "touch":
      return change(
        "Create the empty file",
        n,
        `creates or updates the file ${n.join(", ")}`,
        small,
      );
    case "cp":
      return change(
        "Copy %s",
        [n.length > 1 ? `${n.slice(0, -1).join(", ")} to ${n[n.length - 1]}` : (n[0] ?? "files")],
        `copies files to ${n[n.length - 1] ?? "another place"}`,
        small,
      );
    case "mv":
      return change(
        "Move or rename %s",
        [n.length > 1 ? `${n.slice(0, -1).join(", ")} to ${n[n.length - 1]}` : (n[0] ?? "files")],
        `moves ${n.slice(0, -1).join(", ") || "files"} to ${n[n.length - 1] ?? "another place"}`,
        small,
      );
    case "tee":
      return change("Write to the file", n, `writes to the file ${n.join(", ")}`, small);
    case "sed": {
      const files = n.slice(1);
      return change(
        "Edit the file",
        files,
        `edits the file ${files.join(", ")} where it is`,
        small,
      );
    }
    default:
      return undefined;
  }
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "pwsh", "powershell", "cmd"]);
const SCRIPTERS = new Set([
  "python",
  "python3",
  "node",
  "perl",
  "ruby",
  "php",
  "deno",
  "bun",
  "awk",
  "gawk",
  "lua",
]);
const ADMIN = new Set(["sudo", "su", "doas", "pkexec", "runas"]);

/** One program run, judged. */
export function judge(inv: Invocation): Verdict {
  const { prog, args: a, piped } = inv;
  const t = texts(a);
  const n = names(a);
  if (ADMIN.has(prog))
    return unsure(
      "Run something with administrator rights",
      [],
      "it asks for administrator rights, and Ember doesn't run as an administrator",
    );
  const guarded = guardedReader(prog, a, piped);
  if (guarded) return guarded;
  const plain = PLAIN_READERS[prog];
  if (plain) return plain(a, piped);
  if (prog === "git") return git(a, inv);
  if (prog === "docker" || prog === "podman") return docker(a);
  if (prog === "docker-compose") return compose(a);
  if (prog === "systemctl") return systemctl(a);
  if (prog === "service") {
    const verb = t[1] ?? "";
    // "service" runs a script by name (even "status" does), so it is never a plain read.
    if (verb === "status")
      return unsure(
        "Ask a service for its status",
        t.slice(0, 1),
        "it runs the service's own script",
      );
    return change(
      /stop/.test(verb) ? "Stop" : "Restart",
      t.slice(0, 1),
      `${/stop/.test(verb) ? "stops" : "restarts"} ${t[0] ?? "a service"}`,
    );
  }
  const reads = PACKAGE_READS[prog];
  const sub = t.find((x) => !isFlag(x)) ?? t[0] ?? "";
  if (reads?.has(sub))
    return look(
      /version|^-[vV]$/.test(sub) ? `Check the version of ${prog}` : "List the installed packages",
    );
  const small = smallChange(prog, inv);
  if (small) return small;
  if (
    prog === "rm" ||
    prog === "rmdir" ||
    prog === "unlink" ||
    prog === "del" ||
    prog === "Remove-Item"
  )
    return deleter(prog, a);
  if (
    prog === "shred" ||
    prog === "truncate" ||
    prog === "dd" ||
    prog === "wipefs" ||
    /^mkfs/.test(prog) ||
    prog === "fdisk" ||
    prog === "parted" ||
    prog === "sgdisk"
  )
    return gone(
      "Overwrite or wipe",
      n.length ? n : ["a file or drive"],
      `overwrites or wipes ${n.join(", ") || "a file or drive"}`,
    );
  if (prog === "curl" || prog === "wget") return web(prog, a);
  if (prog === "chmod" || prog === "chown" || prog === "chgrp")
    return change(
      "Change who can use",
      n.slice(1),
      `changes who can read or change ${n.slice(1).join(", ") || "files"}`,
    );
  if (prog === "ln") return change("Create a link to a file", [], "creates a link to a file");
  if (prog === "kill" || prog === "pkill" || prog === "killall" || prog === "taskkill")
    return change(
      "Stop a running program",
      n.filter((x) => !/^\d+$/.test(x)),
      "stops a running program",
    );
  if (prog === "reboot" || prog === "shutdown" || prog === "poweroff" || prog === "halt")
    return change("Restart or turn off this machine", [], "restarts or turns off this machine");
  if (prog === "mount" || prog === "umount")
    return change("Attach or detach a drive", n, "attaches or detaches a drive or folder");
  if (prog === "crontab")
    return has(a, "-l") && a.length === 1
      ? look("Read the scheduled tasks")
      : change("Change the scheduled tasks", [], "changes this account's scheduled tasks");
  if (
    prog === "tar" ||
    prog === "unzip" ||
    prog === "zip" ||
    prog === "gzip" ||
    prog === "gunzip" ||
    prog === "7z"
  )
    return change("Pack or unpack an archive", [], "packs or unpacks files");
  if (prog === "ssh" || prog === "scp" || prog === "rsync" || prog === "sftp")
    return unsure(
      "Work on another machine (%s)",
      [prog],
      "Hearth can't see what it does on the other machine",
    );
  if (INSTALLERS.has(prog)) return installer(prog, a);
  if (SHELLS.has(prog))
    return unsure(
      "Run a script or another command",
      n.slice(0, 1),
      "Hearth can't see what the script does",
    );
  if (SCRIPTERS.has(prog))
    return unsure("Run a script", n.slice(0, 1), "Hearth can't see what the script does");
  if (prog === "make" || prog === "just" || prog === "task")
    return unsure("Run the project's build steps", [], "Hearth can't see what the build steps do");
  if (
    prog === "xargs" ||
    prog === "eval" ||
    prog === "exec" ||
    prog === "source" ||
    prog === "." ||
    prog === "watch" ||
    prog === "nohup" ||
    prog === "nice"
  )
    return unsure("Run another command", [], "it runs another command Hearth can't read");
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(prog))
    return unsure(
      "Run a program with changed settings",
      [],
      "it changes a setting before running something",
    );
  return unsure("Run the program", [prog], `Hearth doesn't know the program ${prog}`);
}

/**
 * Whether a word could be a program that changes something, whatever its capitals (a Windows
 * shell runs "Rm" as rm). Used only to tell a line of command from a line of description in a
 * permission box Hearth reads off a screen (agent/command-plain.ts): a line starting with one of
 * these is never taken for a description.
 */
export function mayBeChangingProgram(name: string): boolean {
  const p = name.toLowerCase().replace(/\.exe$/, "");
  return (
    ADMIN.has(p) ||
    INSTALLERS.has(p) ||
    SHELLS.has(p) ||
    SCRIPTERS.has(p) ||
    CHANGERS.has(p) ||
    /^mkfs/.test(p)
  );
}

const CHANGERS = new Set(
  (
    "env uniq hostname date ip git docker podman docker-compose systemctl service mkdir touch cp mv tee " +
    "rm rmdir unlink del shred truncate dd wipefs fdisk parted sgdisk curl wget chmod chown chgrp ln " +
    "kill pkill killall taskkill reboot shutdown poweroff halt mount umount crontab tar unzip zip gzip " +
    "gunzip 7z ssh scp rsync sftp make just task xargs eval exec source watch nohup nice cd pushd " +
    "popd timeout time format erase copy move ren rename start install set export unset alias " +
    "function if for while do then net sc reg"
  ).split(" "),
);
