import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { CouncilCli, PastChat } from "@dragon-control/core";

/**
 * Past chats, for "Resume a past chat" in the War Room and the Council (12-23, the owner: "I
 * already have been discussing something with an agent, it has a ton of context, and I want it
 * to be one of the 4").
 *
 * Read only: Hearth lists what Claude Code and Codex keep in their own stores on this PC and
 * never writes there. A chosen chat joins as a COPY, made by the program itself, so the original
 * stays as it is and can still be used on its own:
 *
 *   Claude Code  claude --resume <id> --fork-session        (checked against 2.1.330)
 *   Codex        codex exec fork <id> -                     (checked against 0.177.3)
 *
 * The copy gets a new id (Claude's `session_id`, Codex's `thread_id`), which later turns continue
 * with `--resume <new id>` and `codex exec resume <new id> -`.
 *
 * Where the chats are:
 *
 *   Claude Code  ~/.claude/projects/<folder>/<session id>.jsonl, one JSON object per line. The
 *                owner's turns are {type:"user", message:{role,content}, cwd, sessionId,
 *                timestamp, isSidechain}; a title is {type:"custom-title", customTitle} (the
 *                owner's own) or {type:"ai-title", aiTitle}.
 *   Codex        ~/.codex/sessions/<year>/<month>/<day>/rollout-<time>-<id>.jsonl. The first line
 *                is {type:"session_meta", payload:{id, cwd, timestamp, source}}; the owner's
 *                turns are {type:"response_item", payload:{type:"message", role:"user",
 *                content:[{type:"input_text", text}]}}. Names are in ~/.codex/session_index.jsonl
 *                as {id, thread_name, updated_at}.
 *
 * A chat file can be hundreds of megabytes (one on the test PC was over 500 MB), so only the
 * start and the end of each file are read.
 */

const HEAD_BYTES = 256 * 1024;
/**
 * How far in the owner's first words are looked for when the usual read did not reach them.
 * Codex writes its tools' descriptions before the first message: on the test PC that put the
 * first message 256 KB to 1 MB in for 48 of 63 chats (12-23).
 */
const DEEP_BYTES = 2 * 1024 * 1024;
const TAIL_BYTES = 64 * 1024;
/** Newest chats looked at per program; older ones are found by searching. */
const SCAN_LIMIT = 400;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class SessionError extends Error {}

export interface SessionStores {
  /** Claude Code's folder (default ~/.claude, or CLAUDE_CONFIG_DIR). */
  claudeHome?: string;
  /** Codex's folder (default ~/.codex, or CODEX_HOME). */
  codexHome?: string;
}

export const claudeHome = (s: SessionStores = {}) =>
  s.claudeHome ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude");
export const codexHome = (s: SessionStores = {}) =>
  s.codexHome ?? process.env.CODEX_HOME ?? path.join(homedir(), ".codex");

/** The whole lines at the start and the end of a file, without reading what is between. */
function edges(
  file: string,
  size: number,
  headBytes = HEAD_BYTES,
): { head: string[]; tail: string[] } {
  const fd = openSync(file, "r");
  try {
    const a = Buffer.alloc(Math.min(headBytes, size));
    readSync(fd, a, 0, a.length, 0);
    const headText = a.toString("utf8");
    const head = headText.split("\n");
    // The last piece is cut mid-line unless the whole file was read.
    if (size > a.length) head.pop();
    let tail: string[] = [];
    if (size > a.length) {
      const b = Buffer.alloc(Math.min(TAIL_BYTES, size - a.length));
      readSync(fd, b, 0, b.length, size - b.length);
      tail = b.toString("utf8").split("\n").slice(1);
    }
    return { head: head.filter(Boolean), tail: tail.filter(Boolean) };
  } finally {
    closeSync(fd);
  }
}

function json(line: string): Record<string, unknown> | undefined {
  try {
    const v = JSON.parse(line) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** A message's words: a plain string, or the text parts of a list of blocks. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b: { type?: string; text?: string }) =>
      b && (b.type === "text" || b.type === "input_text") && typeof b.text === "string"
        ? b.text
        : "",
    )
    .join(" ");
}

/**
 * What the owner typed, without what the programs add around it (reminders, command wrappers,
 * environment blocks). Empty when the whole turn was one of those.
 */
export function ownWords(text: string): string {
  // A War Room message to Codex starts with Hearth's own note and guide (engine/runners.ts):
  // what the owner typed comes after them.
  const guide = text.lastIndexOf("</hearth-guide>");
  return (guide >= 0 ? text.slice(guide + "</hearth-guide>".length) : text)
    .replace(/<([a-z][\w-]*)(\s[^>]*)?>[\s\S]*?<\/\1>/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/* ---------- Claude Code ---------- */

function claudeChat(file: string): PastChat | undefined {
  const id = path.basename(file, ".jsonl");
  if (!UUID.test(id)) return undefined;
  let st;
  try {
    st = statSync(file);
  } catch {
    return undefined;
  }
  if (!st.isFile() || st.size === 0) return undefined;
  const { head, tail } = edges(file, st.size);
  let first = "";
  let folder = "";
  let custom = "";
  let ai = "";
  let sidechain = false;
  for (const line of [...head, ...tail]) {
    // A cheap look before parsing: most lines are long assistant turns we do not need.
    if (!line.includes('"type":"user"') && !line.includes('-title"')) continue;
    const j = json(line);
    if (!j) continue;
    if (j.type === "custom-title" && typeof j.customTitle === "string") custom = j.customTitle;
    else if (j.type === "ai-title" && typeof j.aiTitle === "string") ai = j.aiTitle;
    else if (j.type === "user") {
      if (j.isSidechain === true) sidechain = true;
      if (!folder && typeof j.cwd === "string") folder = j.cwd;
      if (!first) first = ownWords(textOf((j.message as { content?: unknown })?.content));
    }
  }
  // The first words can sit past the usual read (long lines before them): look deeper, once.
  if (!first && !sidechain && st.size > HEAD_BYTES)
    for (const line of edges(file, st.size, DEEP_BYTES).head) {
      if (!line.includes('"type":"user"')) continue;
      const j = json(line);
      if (j?.type !== "user") continue;
      if (j.isSidechain === true) sidechain = true;
      if (!folder && typeof j.cwd === "string") folder = j.cwd;
      first = ownWords(textOf((j.message as { content?: unknown })?.content));
      if (first) break;
    }
  // A helper agent's own transcript, or a file with nothing the owner said: not a chat to resume.
  if (sidechain || (!first && !custom && !ai)) return undefined;
  return {
    id,
    cli: "claude",
    title: short(custom || ai || first, 90),
    firstMessage: short(first, 200),
    folder,
    updatedAt: st.mtime.toISOString(),
  };
}

function claudeFiles(home: string): { file: string; mtime: number }[] {
  const root = path.join(home, "projects");
  const out: { file: string; mtime: number }[] = [];
  let dirs: string[];
  try {
    dirs = readdirSync(root);
  } catch {
    return out;
  }
  for (const d of dirs) {
    let names: string[];
    try {
      names = readdirSync(path.join(root, d));
    } catch {
      continue;
    }
    for (const n of names) {
      if (!n.endsWith(".jsonl")) continue;
      const file = path.join(root, d, n);
      try {
        out.push({ file, mtime: statSync(file).mtimeMs });
      } catch {
        /* gone while listing */
      }
    }
  }
  return out;
}

/* ---------- Codex ---------- */

function codexNames(home: string): Map<string, string> {
  const names = new Map<string, string>();
  const file = path.join(home, "session_index.jsonl");
  try {
    const st = statSync(file);
    const { head, tail } = edges(file, st.size);
    for (const line of [...head, ...tail]) {
      const j = json(line);
      if (j && typeof j.id === "string" && typeof j.thread_name === "string" && j.thread_name)
        names.set(j.id, j.thread_name);
    }
  } catch {
    /* no names: first messages are shown instead */
  }
  return names;
}

function codexChat(file: string, names: Map<string, string>): PastChat | undefined {
  let st;
  try {
    st = statSync(file);
  } catch {
    return undefined;
  }
  if (!st.isFile() || st.size === 0) return undefined;
  const { head } = edges(file, st.size);
  const meta = json(head[0] ?? "");
  const p = meta?.type === "session_meta" ? (meta.payload as Record<string, unknown>) : undefined;
  // The id in the file's name is the fallback when the first line is too long to read whole.
  const fromName = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(
    file,
  )?.[1];
  const id = (typeof p?.id === "string" && p.id) || fromName;
  if (!id) return undefined;
  // A helper agent Codex started on its own: not a chat the owner had.
  if (p && typeof p.source === "object" && p.source !== null) return undefined;
  const firstIn = (lines: string[]) => {
    for (const line of lines) {
      if (!line.includes('"role":"user"')) continue;
      const j = json(line);
      const pl = j?.type === "response_item" ? (j.payload as Record<string, unknown>) : undefined;
      if (pl?.type !== "message" || pl.role !== "user") continue;
      const said = ownWords(textOf(pl.content));
      if (said) return said;
    }
    return "";
  };
  let first = firstIn(head.slice(1));
  // Usually past the first read: Codex lists its tools before the first message. Look deeper.
  if (!first && st.size > HEAD_BYTES)
    first = firstIn(edges(file, st.size, DEEP_BYTES).head.slice(1));
  const name = names.get(id) ?? "";
  if (!first && !name) return undefined;
  return {
    id,
    cli: "codex",
    title: short(name || first, 90),
    firstMessage: short(first, 200),
    folder: typeof p?.cwd === "string" ? p.cwd : "",
    updatedAt: st.mtime.toISOString(),
  };
}

function codexFiles(home: string): { file: string; mtime: number }[] {
  const out: { file: string; mtime: number }[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 4) walk(p, depth + 1);
      } else if (/^rollout-.*\.jsonl$/.test(e.name)) {
        try {
          out.push({ file: p, mtime: statSync(p).mtimeMs });
        } catch {
          /* gone while listing */
        }
      }
    }
  };
  walk(path.join(home, "sessions"), 0);
  return out;
}

/* ---------- The picker ---------- */

/**
 * Past chats of one program on this PC, newest first. `query` filters by title, first message or
 * folder. Nothing is written, and nothing but a chat's own title, first words, folder and date
 * leaves the files.
 */
export function listPastChats(
  cli: CouncilCli,
  opts: { query?: string; limit?: number; stores?: SessionStores } = {},
): PastChat[] {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const q = (opts.query ?? "").trim().toLowerCase();
  const files =
    cli === "claude" ? claudeFiles(claudeHome(opts.stores)) : codexFiles(codexHome(opts.stores));
  files.sort((a, b) => b.mtime - a.mtime);
  const names = cli === "codex" ? codexNames(codexHome(opts.stores)) : new Map<string, string>();
  const chats: PastChat[] = [];
  for (const f of files.slice(0, SCAN_LIMIT)) {
    let chat: PastChat | undefined;
    try {
      chat = cli === "claude" ? claudeChat(f.file) : codexChat(f.file, names);
    } catch {
      chat = undefined; // one unreadable file never hides the rest
    }
    if (!chat) continue;
    if (q && !`${chat.title}\n${chat.firstMessage}\n${chat.folder}`.toLowerCase().includes(q))
      continue;
    chats.push(chat);
    if (chats.length >= limit) break;
  }
  return chats;
}

/** One past chat by its id, or undefined when this PC no longer has it. */
export function findPastChat(
  cli: CouncilCli,
  id: string,
  stores?: SessionStores,
): PastChat | undefined {
  if (!UUID.test(id)) return undefined;
  if (cli === "claude") {
    const hit = claudeFiles(claudeHome(stores)).find((f) => path.basename(f.file, ".jsonl") === id);
    return hit ? claudeChat(hit.file) : undefined;
  }
  const home = codexHome(stores);
  const hit = codexFiles(home).find((f) => f.file.endsWith(`${id}.jsonl`));
  return hit ? codexChat(hit.file, codexNames(home)) : undefined;
}

/** The chat to copy, checked to be on this PC (a clear error when it is not). */
export function requirePastChat(cli: CouncilCli, id: string, stores?: SessionStores): PastChat {
  const chat = findPastChat(cli, id, stores);
  if (!chat)
    throw new SessionError(
      `That past ${cli === "claude" ? "Claude" : "Codex"} chat is not on this PC any more. Pick another one, or start a new chat.`,
    );
  return chat;
}

/** Whether a program's store is there at all (the picker says so when it is not). */
export function storeNote(cli: CouncilCli, stores?: SessionStores): string | undefined {
  const dir =
    cli === "claude"
      ? path.join(claudeHome(stores), "projects")
      : path.join(codexHome(stores), "sessions");
  return existsSync(dir)
    ? undefined
    : `${cli === "claude" ? "Claude Code" : "Codex"} has no past chats on this PC yet.`;
}

/**
 * Whether a failed run failed because the chat to copy or continue is gone. Claude Code says
 * "No conversation found with session ID: <id>" and exits 1; Codex says "thread not loaded:
 * <id>" (or "no rollout found") and exits 1.
 */
export function missingSession(text: string): boolean {
  return /no conversation found with session id|thread not loaded|no rollout found|session .* not found|no saved session/i.test(
    text,
  );
}

/** Claude Code's arguments for starting from a copy of a past chat. */
export const claudeForkArgs = (id: string): string[] => ["--resume", id, "--fork-session"];
