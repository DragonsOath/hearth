import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  COUNCIL_DEFAULT_SEATS,
  councilLineup,
  type CouncilMessage,
  type CouncilMessageKind,
  type CouncilOutsideAction,
  type CouncilPhase,
  type CouncilReplyTo,
  type CouncilSeatId,
  type CouncilSeats,
  type CouncilSeatState,
  type CouncilStep,
} from "@dragon-control/core";
import { secretMask } from "../security/secret-mask";

/**
 * What Hearth keeps about each Council (the councils and council_messages tables). Reads and
 * writes are synchronous, so a change to one seat, step or action made while several agents answer
 * at once always starts from the row as it is now, never from an older copy.
 */

export interface CouncilRow {
  id: string;
  title: string;
  task: string;
  background: string;
  project: string;
  phase: CouncilPhase;
  round: number;
  maxRounds: number;
  attempt: number;
  draftedBy: CouncilSeatId | null;
  running: boolean;
  stopped: string | null;
  /** The seats of its team (two to six), each with how it joined. */
  seats: CouncilSeats;
  steps: CouncilStep[];
  actions: CouncilOutsideAction[];
  createdAt: string;
  updatedAt: string;
}

interface Raw {
  id: string;
  title: string;
  task: string;
  background: string;
  project: string;
  phase: string;
  round: number;
  max_rounds: number;
  attempt: number;
  drafted_by: string | null;
  running: number;
  stopped: string | null;
  seats: string;
  steps: string;
  actions: string;
  created_at: string;
  updated_at: string;
}

const now = () => new Date().toISOString();

function parse<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function toRow(r: Raw): CouncilRow {
  const stored = parse<CouncilSeats>(r.seats, {});
  // The seats kept are the team. A row that names none (a damaged one) gets the usual four.
  const kept = councilLineup(stored);
  const lineup = kept.length ? kept : COUNCIL_DEFAULT_SEATS;
  return {
    id: r.id,
    title: r.title,
    task: r.task,
    background: r.background,
    project: r.project,
    phase: r.phase as CouncilPhase,
    round: r.round,
    maxRounds: r.max_rounds,
    attempt: r.attempt,
    draftedBy: (r.drafted_by as CouncilSeatId | null) ?? null,
    running: r.running === 1,
    stopped: r.stopped,
    seats: Object.fromEntries(
      lineup.map((id) => [id, stored[id] ?? { mode: "new" }]),
    ) as CouncilSeats,
    steps: parse<CouncilStep[]>(r.steps, []),
    actions: parse<CouncilOutsideAction[]>(r.actions, []),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const COLUMNS: Record<string, string> = {
  title: "title",
  task: "task",
  background: "background",
  phase: "phase",
  round: "round",
  maxRounds: "max_rounds",
  attempt: "attempt",
  draftedBy: "drafted_by",
  running: "running",
  stopped: "stopped",
  seats: "seats",
  steps: "steps",
  actions: "actions",
};

export type CouncilPatch = Partial<
  Pick<
    CouncilRow,
    | "title"
    | "task"
    | "background"
    | "phase"
    | "round"
    | "maxRounds"
    | "attempt"
    | "draftedBy"
    | "running"
    | "stopped"
    | "seats"
    | "steps"
    | "actions"
  >
>;

export class CouncilStore {
  constructor(private readonly db: DatabaseSync) {}

  private run(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).run(...params);
  }

  create(c: {
    title: string;
    task: string;
    background: string;
    project: string;
    maxRounds: number;
    seats: CouncilSeats;
  }): CouncilRow {
    const id = randomUUID();
    const at = now();
    this.run(
      `INSERT INTO councils (id, title, task, background, project, phase, round, max_rounds, seats,
         created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      secretMask.text(c.title),
      secretMask.text(c.task),
      secretMask.text(c.background),
      c.project,
      "draft",
      0,
      c.maxRounds,
      JSON.stringify(c.seats),
      at,
      at,
    );
    return this.get(id)!;
  }

  get(id: string): CouncilRow | undefined {
    const r = this.db.prepare("SELECT * FROM councils WHERE id=?").get(id) as unknown as
      Raw | undefined;
    return r ? toRow(r) : undefined;
  }

  list(): CouncilRow[] {
    const rows = this.db.prepare("SELECT * FROM councils ORDER BY updated_at DESC").all();
    return (rows as unknown as Raw[]).map(toRow);
  }

  update(id: string, patch: CouncilPatch) {
    const sets: string[] = [];
    const values: SQLInputValue[] = [];
    for (const [k, v] of Object.entries(patch)) {
      const col = COLUMNS[k];
      if (!col || v === undefined) continue;
      sets.push(`${col}=?`);
      values.push(
        typeof v === "boolean"
          ? v
            ? 1
            : 0
          : v !== null && typeof v === "object"
            ? JSON.stringify(v)
            : (v as SQLInputValue),
      );
    }
    sets.push("updated_at=?");
    values.push(now());
    this.run(`UPDATE councils SET ${sets.join(", ")} WHERE id=?`, ...values, id);
  }

  /** One seat changed, starting from the row as it is now. */
  patchSeat(id: string, seat: CouncilSeatId, patch: Partial<CouncilSeatState>) {
    const c = this.get(id);
    // A seat that is not in this Council's team is never added by a patch.
    const now = c?.seats[seat];
    if (!c || !now) return;
    const next = { ...now, ...patch };
    for (const k of Object.keys(next) as (keyof CouncilSeatState)[])
      if (next[k] === undefined) delete next[k];
    this.update(id, { seats: { ...c.seats, [seat]: next } });
  }

  patchStep(id: string, n: number, patch: Partial<CouncilStep>) {
    const c = this.get(id);
    if (!c) return;
    this.update(id, { steps: c.steps.map((s) => (s.n === n ? { ...s, ...patch } : s)) });
  }

  patchAction(id: string, actionId: string, patch: Partial<CouncilOutsideAction>) {
    const c = this.get(id);
    if (!c) return;
    this.update(id, {
      actions: c.actions.map((a) => (a.id === actionId ? { ...a, ...patch } : a)),
    });
  }

  addAction(id: string, action: CouncilOutsideAction) {
    const c = this.get(id);
    if (!c) return;
    this.update(id, { actions: [...c.actions, action] });
  }

  remove(id: string) {
    this.run("DELETE FROM council_messages WHERE council_id=?", id);
    this.run("DELETE FROM councils WHERE id=?", id);
  }

  say(
    councilId: string,
    m: {
      author: CouncilMessage["author"];
      kind: CouncilMessageKind;
      body: string;
      round?: number;
      devil?: boolean;
      step?: number;
      replyTo?: CouncilReplyTo;
    },
  ): CouncilMessage {
    const at = now();
    // The mask (security/secret-mask.ts): what an agent or the owner said is kept without keys,
    // and so is what the next agent is handed.
    const body = secretMask.text(m.body);
    const quote = m.replyTo?.quote ? secretMask.text(m.replyTo.quote) : m.replyTo?.quote;
    const r = this.run(
      `INSERT INTO council_messages
         (council_id, at, author, kind, round, body, devil, step, reply_to, reply_quote)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      councilId,
      at,
      m.author,
      m.kind,
      m.round ?? 0,
      body,
      m.devil ? 1 : 0,
      m.step ?? null,
      m.replyTo?.id ?? null,
      quote ?? null,
    );
    this.run("UPDATE councils SET updated_at=? WHERE id=?", at, councilId);
    return {
      id: Number(r.lastInsertRowid),
      at,
      author: m.author,
      kind: m.kind,
      round: m.round ?? 0,
      body,
      ...(m.devil ? { devil: true } : {}),
      ...(m.step ? { step: m.step } : {}),
      ...(m.replyTo ? { replyTo: { ...m.replyTo, ...(quote ? { quote } : {}) } } : {}),
    };
  }

  messages(councilId: string): CouncilMessage[] {
    const rows = this.db
      .prepare("SELECT * FROM council_messages WHERE council_id=? ORDER BY id")
      .all(councilId) as unknown as {
      id: number;
      at: string;
      author: string;
      kind: string;
      round: number;
      body: string;
      devil: number;
      step: number | null;
      reply_to?: number | null;
      reply_quote?: string | null;
    }[];
    return rows.map((r) => ({
      id: r.id,
      at: r.at,
      author: r.author as CouncilMessage["author"],
      kind: r.kind as CouncilMessageKind,
      round: r.round,
      body: r.body,
      ...(r.devil ? { devil: true } : {}),
      ...(r.step ? { step: r.step } : {}),
      ...(r.reply_to
        ? { replyTo: { id: r.reply_to, ...(r.reply_quote ? { quote: r.reply_quote } : {}) } }
        : {}),
    }));
  }

  /** Councils found running when Hearth starts were interrupted: they wait for the owner. */
  recover(): number {
    const r = this.run(
      "UPDATE councils SET running=0, stopped=? WHERE running=1",
      "Hearth restarted while this Council was working. Press Continue to pick it up.",
    );
    return Number(r.changes);
  }
}
