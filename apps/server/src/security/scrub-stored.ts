import type { DatabaseSync } from "node:sqlite";
import type { BackupRecord } from "@dragon-control/core";
import type { DbHandle } from "../db/client";
import { recordAudit } from "../store/audit";
import { secretMask, type SecretMasker } from "./secret-mask";

/**
 * The one-time clean-up after 12-25 (Ember saw two indexer keys in Prowlarr's history, and they
 * were kept in that conversation): everything Hearth stored of what an AI read or wrote passes
 * the same mask new text does (security/secret-mask.ts), so a leaked key does not stay in
 * Hearth's database. Conversations, Council messages, the War Room, the steps and the audit log
 * are rewritten in place; nothing is ever deleted.
 *
 * A backup is made first, in the backup log like any other, and nothing is touched when it
 * fails. That backup, and every older one, still holds the text as it was: the manual says so.
 * It runs once (a mark in app_meta), and again only when the mask's rules change (SCRUB_VERSION).
 */

/** Raise it when the mask learns a new shape, so stored text is cleaned once more. */
export const SCRUB_VERSION = "1";
const MARK = "secret_scrub_version";

interface Target {
  table: string;
  /** Plain text columns. */
  text: string[];
  /** Columns holding JSON: every text inside is masked, the shape stays. */
  json?: string[];
}

/** Where Hearth keeps what an AI read, wrote or typed. */
export const SCRUB_TARGETS: Target[] = [
  { table: "conversation_messages", text: ["text"], json: ["evidence", "meta"] },
  { table: "conversation_activity", text: ["label", "detail"], json: ["evidence"] },
  { table: "conversations", text: ["title"] },
  { table: "agent_sessions", text: ["summary"] },
  { table: "incident_timeline", text: ["text"] },
  { table: "council_messages", text: ["body", "reply_quote"] },
  { table: "councils", text: ["title", "task", "background"] },
  { table: "audit_log", text: ["action"], json: ["detail"] },
  { table: "engine_messages", text: ["text"], json: ["meta"] },
  { table: "engine_task_log", text: ["text"] },
  { table: "engine_task_events", text: ["detail"] },
  { table: "engine_tasks", text: ["title", "prompt", "result", "error"] },
];

export interface ScrubResult {
  /** Rows that held something and were rewritten (or would be, on a dry run). */
  rows: number;
  /** Keys and passwords hidden in them. */
  hidden: number;
  /** Rewritten rows by table. */
  tables: Record<string, number>;
}

function maskColumn(
  mask: SecretMasker,
  value: unknown,
  json: boolean,
  count: { n: number },
): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  let out: string;
  if (json) {
    try {
      out = JSON.stringify(mask.deep(JSON.parse(value) as unknown, count));
    } catch {
      out = mask.deep(value, count);
    }
    // Only a real change counts: re-writing JSON may only change its spacing.
    if (!count.n) return undefined;
  } else out = mask.deep(value, count);
  return out === value ? undefined : out;
}

/** One pass over every target. With `write` off nothing is changed: it only counts. */
function pass(sqlite: DatabaseSync, mask: SecretMasker, write: boolean): ScrubResult {
  const result: ScrubResult = { rows: 0, hidden: 0, tables: {} };
  for (const target of SCRUB_TARGETS) {
    const cols = [...target.text, ...(target.json ?? [])];
    let rows: Record<string, unknown>[];
    try {
      rows = sqlite
        .prepare(`SELECT rowid AS _rid, ${cols.join(", ")} FROM ${target.table}`)
        .all() as Record<string, unknown>[];
    } catch {
      continue; // A table this version does not have.
    }
    for (const row of rows) {
      const changes: [string, string][] = [];
      const rowCount = { n: 0 };
      for (const col of cols) {
        const count = { n: 0 };
        const next = maskColumn(mask, row[col], Boolean(target.json?.includes(col)), count);
        if (next === undefined) continue;
        changes.push([col, next]);
        rowCount.n += count.n;
      }
      if (!changes.length) continue;
      result.rows++;
      result.hidden += rowCount.n;
      result.tables[target.table] = (result.tables[target.table] ?? 0) + 1;
      if (write)
        sqlite
          .prepare(
            `UPDATE ${target.table} SET ${changes.map(([c]) => `${c}=?`).join(", ")} WHERE rowid=?`,
          )
          .run(...changes.map(([, v]) => v), row._rid as number);
    }
  }
  return result;
}

/** Counts what a clean-up would rewrite, changing nothing. */
export function scrubNeeded(sqlite: DatabaseSync, mask: SecretMasker = secretMask): ScrubResult {
  return pass(sqlite, mask, false);
}

/**
 * Rewrites stored text through the mask. Twice when the first pass found something: a key hidden
 * by its name in one message is then also hidden where another message has it bare.
 */
export function scrubStored(sqlite: DatabaseSync, mask: SecretMasker = secretMask): ScrubResult {
  const total: ScrubResult = { rows: 0, hidden: 0, tables: {} };
  for (let i = 0; i < 2; i++) {
    sqlite.exec("BEGIN");
    let r: ScrubResult;
    try {
      r = pass(sqlite, mask, true);
      sqlite.exec("COMMIT");
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
    total.rows += r.rows;
    total.hidden += r.hidden;
    for (const [t, n] of Object.entries(r.tables)) total.tables[t] = (total.tables[t] ?? 0) + n;
    if (!r.rows) break;
  }
  return total;
}

/**
 * The clean-up, once per SCRUB_VERSION: nothing to hide means nothing happens; otherwise a backup
 * first (nothing is touched if it fails, and it is tried again at the next start), then the
 * rewrite, then a line in the audit log saying how much was hidden. Never the values themselves.
 */
export async function scrubStoredOnce(
  handle: DbHandle,
  deps: {
    backup: () => Promise<Pick<BackupRecord, "ok" | "detail" | "file">>;
    mask?: SecretMasker;
    log?: (message: string) => void;
  },
): Promise<ScrubResult | undefined> {
  const { sqlite } = handle;
  const mask = deps.mask ?? secretMask;
  const done = sqlite.prepare("SELECT value FROM app_meta WHERE key=?").get(MARK) as
    { value?: string } | undefined;
  if (done?.value === SCRUB_VERSION) return undefined;
  await mask.fresh();
  const mark = () =>
    sqlite
      .prepare(
        "INSERT INTO app_meta (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(MARK, SCRUB_VERSION);
  const needed = scrubNeeded(sqlite, mask);
  if (!needed.rows) {
    mark();
    return needed;
  }
  const backup = await deps.backup();
  if (!backup.ok) {
    deps.log?.(
      `Stored conversations were not cleaned of keys: the backup before it failed (${backup.detail}). Hearth tries again at the next start.`,
    );
    return undefined;
  }
  const result = scrubStored(sqlite, mask);
  mark();
  await recordAudit(handle.db, {
    actor: "dragon-control",
    action: `Hid ${result.hidden} ${result.hidden === 1 ? "key" : "keys or passwords"} in ${result.rows} stored ${result.rows === 1 ? "message" : "messages and records"}`,
    target: "secret-mask",
    detail: {
      tables: result.tables,
      backup: backup.file ?? "made first",
      note: "Keys an app showed Ember were kept in stored conversations. They are hidden now; nothing was deleted. Change any key that was shown.",
    },
  });
  return result;
}
