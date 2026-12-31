import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  AUTO_ROW_LIMITS,
  AUTO_ROW_TEMPLATES,
  AUTO_ROW_DEFAULTS,
  checkAutoRow,
  checkScheme,
  due,
  eligibleCount,
  fillTitles,
  inSeason,
  interleaves,
  isLockedRowId,
  libraryLineup,
  libraryOrder,
  lineupSchedule,
  nextDueAt,
  withSchedule,
  lineupByLibrary,
  lineupLibraries,
  newRowId,
  nextLocalHour,
  normalizeOrder,
  orderLibrary,
  orderMixed,
  orderWords,
  plexRowKey,
  poolLibraries,
  libraryWord,
  replacementFor,
  surpriseScheme,
  templateById,
  tooSmall,
  type AutoRow,
  type AutoRowTitle,
  type AutoRowsView,
  type AutoScheme,
  type LineupSchedule,
  type LockedRow,
} from "@dragon-control/core";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import { recordAudit } from "../store/audit";
import type { ManagedRow } from "./home-rows";

/**
 * Ember Automated Rows (owner spec 12-28): an opt-in lineup of discovery rows on a Plex home
 * screen that Hearth keeps fresh. The lifecycle (spec section 3): Off, then Setup (a draft is
 * edited in the Forge beside Ember, nothing on Plex changes), then Active once the owner approves
 * the plan that publishes it, with Paused and Error (and its reason) on the side.
 *
 * The owner's approval is the plan "Turn on automated rows" (app-plex-control auto-rows-publish).
 * Like a seeding rule switched to live, that one approval covers the refreshes it describes:
 * new titles in each row on its schedule and new categories from the pool for rows that rotate,
 * on the rows Hearth made for it and nothing else. Every refresh is recorded with the lineup it
 * replaced, so it can be rolled back. A changed lineup is a new plan to approve.
 *
 * Routine work never calls an AI (spec section 8): the pool and the picker are deterministic.
 *
 * Owner 12-31: "I want certain rows pinned and never changed", and Plex's own rows (Continue
 * Watching, Recently Added, Recently Released) belong in the lineup. So a pinned row never
 * changes (no refresh, no Surprise me, no Replace, by anyone, until it is unpinned), and each
 * library's other rows on Home show in the lineup as locked rows: Hearth never changes them, and
 * the lineup's order says where its own rows sit among them.
 */

type Row = typeof t.autoRows.$inferSelect;

/**
 * The app's lineup service, for the plan steps that put it on Plex (plex-control.ts
 * auto-rows-publish and auto-rows-remove): set once the app has made it, like the Request
 * line's steps.
 */
export const autoRowsSteps: { current?: AutoRows } = {};

export interface AutoRowsDeps {
  pool: (serviceId: string, fresh?: boolean) => Promise<AutoRowTitle[]>;
  publish: (
    serviceId: string,
    want: ManagedRow[],
    drop: { libraryId: string; collectionKey: string }[],
    /** Each library's Home list: the lineup's row ids and Plex's ids for locked rows, in order. */
    layout?: Record<string, string[]>,
  ) => Promise<{
    placed: Record<string, { libraryId: string; collectionKey: string; hubId: string }>;
    problems: string[];
  }>;
  /**
   * Each of these libraries' rows on Home now, in Plex's order (the lineup's own among them): what
   * the lineup shows as locked rows. Without it the lineup shows only its own rows.
   */
  home?: (
    serviceId: string,
    libraryIds: string[],
  ) => Promise<Record<string, { id: string; title: string }[]>>;
  /** The Plex service's name, for words. */
  name: (serviceId: string) => Promise<string>;
  /** Makes the Forge sheet for the lineup. */
  sheet: (serviceId: string, name: string) => Promise<{ id: string }>;
  /** Whether a Forge sheet still exists. */
  sheetExists: (id: string) => Promise<boolean>;
  /** Proposes the plan the owner approves; returns its id. */
  propose: (title: string, serviceId: string, params: Record<string, string>) => Promise<string>;
  now?: () => Date;
  timeZone?: string;
}

/** The hour of the morning refresh, the owner's time. */
const REFRESH_HOUR = 5;
/** Refreshes kept for history and rollback (spec: at least the last four). */
const KEEP_RUNS = 8;
const UNDO_DEPTH = 30;

const day = (d: Date) => d.toISOString().slice(0, 10);
/** What identifies a lineup's content: a plan stays valid only for the draft it was made from. */
export const schemeVersion = (s: AutoScheme) => {
  const rows = s.rows.map((r) => ({ ...r, titles: r.titles ?? {} }));
  // Each library's order counts too (12-29); a lineup saved before it hashes as it always did.
  return createHash("sha256")
    .update(JSON.stringify(s.order ? { rows, order: s.order } : rows))
    .digest("hex")
    .slice(0, 16);
};

/** Said whenever a pinned row is asked to change (12-31): the pin is the owner's "never". */
const pinnedSays = (name: string) =>
  `“${name}” is pinned, so it never changes. Unpin it first, then change it.`;
/** What makes a row the row it is: a pinned row keeps every one of these. */
const sameRow = (a: AutoRow, b: AutoRow) =>
  a.name === b.name &&
  a.purpose === b.purpose &&
  a.size === b.size &&
  JSON.stringify(a.source) === JSON.stringify(b.source) &&
  JSON.stringify(a.kinds) === JSON.stringify(b.kinds);

/** Said whenever an order is kept within each library instead of as asked (12-29). */
const PLEX_KEEPS_LIBRARIES =
  "Plex keeps each library's rows together on Home, so rows are ordered within their library.";

export class AutoRows {
  private running = new Set<string>();

  constructor(
    private readonly handle: DbHandle,
    private readonly deps: AutoRowsDeps,
  ) {}

  private get db() {
    return this.handle.db;
  }
  private now() {
    return this.deps.now?.() ?? new Date();
  }
  private tz() {
    return this.deps.timeZone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  }

  private async row(serviceId: string): Promise<Row | undefined> {
    return this.db.select().from(t.autoRows).where(eq(t.autoRows.serviceId, serviceId)).get();
  }

  private async write(serviceId: string, set: Partial<Row>) {
    const at = this.now().toISOString();
    const cur = await this.row(serviceId);
    if (cur)
      await this.db
        .update(t.autoRows)
        .set({ ...set, updatedAt: at })
        .where(eq(t.autoRows.serviceId, serviceId));
    else
      await this.db.insert(t.autoRows).values({ serviceId, state: "off", ...set, updatedAt: at });
  }

  private empty(): AutoScheme {
    return {
      rows: [],
      categoryCooldownDays: AUTO_ROW_DEFAULTS.categoryCooldownDays,
      titleCooldownDays: AUTO_ROW_DEFAULTS.titleCooldownDays,
      timezone: this.tz(),
    };
  }

  /** What the panel and the Forge show. `counts` needs the library: left out when it can't be read. */
  async view(serviceId: string, withCounts = true): Promise<AutoRowsView> {
    const r = await this.row(serviceId);
    if (!r) return { serviceId, state: "off" };
    let counts: Record<string, number> | undefined;
    let libraries: AutoRowsView["libraries"];
    let samples: Record<string, { title: string; year?: number; thumb?: string }> | undefined;
    const scheme = r.draft ?? r.approved ?? undefined;
    const locked =
      withCounts && scheme && r.state !== "off"
        ? await this.locked(serviceId, scheme, r)
        : undefined;
    if (withCounts && scheme?.rows.length) {
      const pool = await this.deps.pool(serviceId).catch(() => undefined);
      if (pool) {
        const now = this.now();
        counts = Object.fromEntries(scheme.rows.map((x) => [x.id, eligibleCount(x, pool, now)]));
        libraries = poolLibraries(pool);
        const byId = new Map(pool.map((x) => [x.id, x]));
        samples = {};
        for (const row of scheme.rows)
          for (const id of Object.values(row.titles ?? {})
            .flat()
            .slice(0, 12)) {
            const x = byId.get(id);
            if (x)
              samples[id] = {
                title: x.title,
                ...(x.year ? { year: x.year } : {}),
                ...(x.thumb ? { thumb: x.thumb } : {}),
              };
          }
      }
    }
    const live = r.approved ?? r.draft ?? undefined;
    const running = r.state === "active" && r.approved;
    const nextTitlesAt = running
      ? nextDueAt(r.approved!, "content", this.now(), REFRESH_HOUR)
      : undefined;
    const nextRowsAt = running
      ? nextDueAt(r.approved!, "category", this.now(), REFRESH_HOUR)
      : undefined;
    return {
      serviceId,
      state: r.state,
      ...(live ? { schedule: lineupSchedule(live) } : {}),
      ...(nextTitlesAt ? { nextTitlesAt } : {}),
      ...(nextRowsAt ? { nextRowsAt } : {}),
      ...(r.reason ? { reason: r.reason } : {}),
      ...(r.draft ? { draft: r.draft } : {}),
      ...(r.approved ? { approved: r.approved } : {}),
      ...(r.approvedAt ? { approvedAt: r.approvedAt } : {}),
      ...(r.conversationId ? { conversationId: r.conversationId } : {}),
      ...(r.nextContentAt ? { nextContentAt: r.nextContentAt } : {}),
      ...(r.nextCategoryAt ? { nextCategoryAt: r.nextCategoryAt } : {}),
      ...(r.lastRunAt ? { lastRunAt: r.lastRunAt } : {}),
      ...(r.lastRunResult ? { lastRunResult: r.lastRunResult } : {}),
      ...(counts ? { counts } : {}),
      ...(libraries ? { libraries } : {}),
      ...(locked ? { home: locked.home } : {}),
      ...(locked?.continueWatching ? { continueWatching: true } : {}),
      ...(samples ? { samples } : {}),
      changed: Boolean(
        r.draft && (!r.approved || schemeVersion(r.draft) !== schemeVersion(r.approved)),
      ),
      updatedAt: r.updatedAt,
    };
  }

  /**
   * The locked rows (12-31): each lineup library's other rows on Home now, in Plex's order, and
   * whether Continue Watching is on Home. Never the lineup's own rows (known by Plex's id, never
   * by name). Undefined when Plex's rows can't be read: the lineup then shows only its own rows.
   */
  private async locked(
    serviceId: string,
    scheme: AutoScheme,
    r?: Row,
  ): Promise<{ home: Record<string, LockedRow[]>; continueWatching: boolean } | undefined> {
    const libs = lineupLibraries(scheme);
    if (!this.deps.home || !libs.length) return undefined;
    const got = await this.deps.home(serviceId, libs).catch(() => undefined);
    if (!got) return undefined;
    const mine = new Set(Object.values(r?.placed ?? {}).map((x) => x.hubId));
    const home: Record<string, LockedRow[]> = {};
    let continueWatching = false;
    for (const lib of libs) {
      home[lib] = [];
      for (const h of got[lib] ?? []) {
        if (mine.has(h.id)) continue;
        // Continue Watching is one fixed row at the top of Home, across every library.
        if (plexRowKey(h.id) === "inprogress") continueWatching = true;
        else home[lib].push({ id: h.id, title: h.title, plex: plexRowKey(h.id) !== undefined });
      }
    }
    return { home, continueWatching };
  }

  /** The past refreshes, newest first (for View history and Restore). */
  async history(serviceId: string) {
    const r = await this.row(serviceId);
    return (r?.runs ?? [])
      .map((x, i) => ({
        index: i,
        at: x.at,
        kind: x.kind,
        ok: x.ok,
        result: x.result,
        rows: x.scheme.rows.map((y) => y.name),
      }))
      .reverse();
  }

  /**
   * The toggle turned on, or "Edit with Ember": the Forge sheet for the lineup, made once and
   * reopened after. Turning on never changes Plex. An active lineup keeps running while its
   * draft is edited.
   */
  async enable(serviceId: string): Promise<{ view: AutoRowsView; workspaceId: string }> {
    const r = await this.row(serviceId);
    const name = await this.deps.name(serviceId);
    let workspaceId = r?.workspaceId ?? undefined;
    if (!workspaceId || !(await this.deps.sheetExists(workspaceId)))
      workspaceId = (await this.deps.sheet(serviceId, name)).id;
    const state = !r || r.state === "off" ? "setup" : r.state;
    const draft = r?.draft ?? r?.approved ?? this.empty();
    await this.write(serviceId, {
      state,
      workspaceId,
      draft,
      ...(state === "setup" ? { reason: null } : {}),
    });
    return { view: await this.view(serviceId), workspaceId };
  }

  /**
   * The Automatic rows tab's switches (12-30): fresh titles on a schedule, and new rows (new
   * categories for the rows that rotate) on a schedule. The owner's own switch: turning one on is
   * the standing permission for those changes to go on Plex by themselves on that schedule, as the
   * approved lineup already allows; off ("never") stops them. Saved on the live lineup at once
   * (and on the draft, so the Forge shows the same), with no new plan: only how often changes.
   */
  async setSchedule(serviceId: string, change: Partial<LineupSchedule>) {
    const r = await this.row(serviceId);
    if (!r || r.state === "off" || (!r.approved && !r.draft))
      throw new Error("Turn on Ember Automated Rows first.");
    const approved = r.approved ? withSchedule(r.approved, change) : undefined;
    const draft = r.draft ? withSchedule(r.draft, change) : undefined;
    await this.write(serviceId, {
      ...(approved ? { approved } : {}),
      ...(draft ? { draft } : {}),
    });
    const s = lineupSchedule(approved ?? draft!);
    await recordAudit(this.handle.db, {
      actor: "you",
      action: `Automated rows schedule: titles ${s.content}, rows ${s.category}`,
      target: `service:${serviceId}`,
    }).catch(() => undefined);
    return this.view(serviceId, false);
  }

  /** Remembers the conversation the setup happens in (so the Forge reopens beside it). */
  async linkConversation(serviceId: string, conversationId: string) {
    if (await this.row(serviceId)) await this.write(serviceId, { conversationId });
  }

  /**
   * Edits the draft: the previous one is kept for Undo. Returns the new view. The draft is kept
   * in Plex's shape: one ordered list per library (normalizeOrder).
   */
  private async edit(serviceId: string, fn: (s: AutoScheme, pool: AutoRowTitle[]) => AutoScheme) {
    const r = await this.row(serviceId);
    if (!r || r.state === "off") throw new Error("Turn on automated rows first.");
    const before = r.draft ?? r.approved ?? this.empty();
    const pool = await this.deps.pool(serviceId);
    const after = normalizeOrder(fn(structuredClone(before), pool));
    await this.write(serviceId, {
      draft: after,
      undo: [...(r.undo ?? []), before].slice(-UNDO_DEPTH),
    });
    return this.view(serviceId);
  }

  /** Titles for rows that have none yet (or `only` this row), for today. */
  private fill(s: AutoScheme, pool: AutoRowTitle[], only?: string, seed?: string) {
    const now = this.now();
    const needs = s.rows.filter((r) =>
      only ? r.id === only : !r.titles || !Object.keys(r.titles).length,
    );
    let out = s;
    for (const r of needs) out = fillTitles(out, pool, { now, day: seed ?? day(now), only: r.id });
    return out;
  }

  /** "Surprise me": a starting lineup; pinned rows stay exactly as they are, titles too. */
  async surprise(serviceId: string, count?: number) {
    const pool = await this.deps.pool(serviceId);
    const sample = surpriseScheme(pool, { now: this.now(), seed: "check" });
    if (!sample.rows.length)
      throw new Error(
        pool.length
          ? `None of Hearth's row ideas has at least ${AUTO_ROW_LIMITS.minSize} titles in this library yet. Ask Ember to pick titles by hand for a row instead.`
          : "Hearth couldn't find any movies or shows on this Plex.",
      );
    return this.edit(serviceId, (s, pool) => {
      const fresh = surpriseScheme(pool, {
        now: this.now(),
        seed: `${day(this.now())}|${s.rows.map((r) => r.id).join(",")}|${Date.now()}`,
        count: count ?? 7,
        timezone: s.timezone,
      });
      const pinned = s.rows.filter((r) => r.pinned);
      const used = new Set(
        pinned.flatMap((r) => ("template" in r.source ? [r.source.template] : [])),
      );
      const rows = [
        ...pinned,
        ...fresh.rows.filter((r) => !("template" in r.source && used.has(r.source.template))),
      ].slice(0, Math.max(pinned.length, count ?? 7));
      return this.fill({ ...s, rows }, pool);
    });
  }

  /** Replace: a different idea for this row only, same place; nothing left says so. */
  async replace(serviceId: string, rowId: string) {
    let none = false;
    const cooling = await this.retiredIds(serviceId);
    const view = await this.edit(serviceId, (s, pool) => {
      const cur = s.rows.find((r) => r.id === rowId);
      if (!cur) throw new Error("That row is not in the lineup any more.");
      if (cur.pinned) throw new Error(pinnedSays(cur.name));
      const next = replacementFor(s, rowId, pool, {
        now: this.now(),
        seed: `${rowId}|${Date.now()}`,
        cooling,
      });
      if (!next) {
        none = true;
        return s;
      }
      const rows = s.rows.map((r) => (r.id === rowId ? next : r));
      return this.fill({ ...s, rows }, pool, rowId);
    });
    if (none)
      throw new Error(
        "Every idea that fits your library is already in the lineup or was just replaced. Ask Ember for a new one.",
      );
    return view;
  }

  /** Refresh titles: same category and rules, a different lineup of titles. */
  async refresh(serviceId: string, rowId: string) {
    return this.edit(serviceId, (s, pool) => {
      const cur = s.rows.find((r) => r.id === rowId);
      if (!cur) throw new Error("That row is not in the lineup any more.");
      if (cur.pinned) throw new Error(pinnedSays(cur.name));
      return this.fill(s, pool, rowId, `${day(this.now())}|${Date.now()}`);
    });
  }

  /**
   * Edits one row (name, rules, size, schedules, pin, source); its titles are chosen again if its
   * rules changed. A row that is pinned and stays pinned keeps its name, rules and titles.
   */
  async editRow(serviceId: string, rowId: string, patch: unknown) {
    return this.edit(serviceId, (s, pool) => {
      const cur = s.rows.find((r) => r.id === rowId);
      if (!cur) throw new Error("That row is not in the lineup any more.");
      const known = new Set(pool.map((x) => x.id));
      const next = checkAutoRow({ ...cur, ...(patch as object), id: rowId }, known);
      if (cur.pinned && next.pinned && !sameRow(cur, next)) throw new Error(pinnedSays(cur.name));
      const rulesChanged =
        JSON.stringify(next.source) !== JSON.stringify(cur.source) ||
        JSON.stringify(next.kinds) !== JSON.stringify(cur.kinds) ||
        next.size !== cur.size;
      const rows = s.rows.map((r) =>
        r.id === rowId ? { ...next, ...(rulesChanged ? {} : { titles: cur.titles }) } : r,
      );
      return rulesChanged ? this.fill({ ...s, rows }, pool, rowId) : { ...s, rows };
    });
  }

  /** Adds a row (an idea from the pool, or Ember's own list), at the end or at `at`. */
  async addRow(serviceId: string, input: unknown, at?: number) {
    return this.edit(serviceId, (s, pool) => {
      if (s.rows.length >= AUTO_ROW_LIMITS.rows)
        throw new Error(`A lineup has at most ${AUTO_ROW_LIMITS.rows} rows.`);
      const known = new Set(pool.map((x) => x.id));
      const o = (input ?? {}) as Record<string, unknown>;
      // An idea by id alone is enough: its name, purpose and kinds come from the pool.
      const tpl = typeof o.template === "string" ? templateById(o.template) : undefined;
      const have = new Set(pool.map((x) => x.kind));
      const row = checkAutoRow(
        tpl
          ? {
              name: tpl.name,
              purpose: tpl.purpose,
              kinds: tpl.kinds.filter((k) => have.has(k)),
              ...o,
              source: { template: tpl.id },
            }
          : o,
        known,
      );
      row.id = newRowId();
      const rows = [...s.rows];
      rows.splice(at === undefined ? rows.length : Math.max(0, Math.min(rows.length, at)), 0, row);
      return this.fill({ ...s, rows }, pool, row.id);
    });
  }

  async removeRow(serviceId: string, rowId: string) {
    return this.edit(serviceId, (s) => ({ ...s, rows: s.rows.filter((r) => r.id !== rowId) }));
  }

  /**
   * One library's rows in this order (ids); its rows not named keep their order after. Plex keeps
   * each library's rows together on Home, so a row only moves within its library (12-29). The
   * ids may name the library's locked rows too (Plex's own ids): that sets where the lineup's
   * rows sit among them. Named without them, the lineup's rows trade places among themselves and
   * every locked row stays where it is.
   * Without `libraryId` (a single mixed order, as Ember may send), each library takes its own
   * rows in that sequence, and the answer's `note` says so: never an order Plex can't show.
   */
  async reorder(serviceId: string, ids: string[], libraryId?: string) {
    let strays: string[] = [];
    let mixed = false;
    let crossed = false;
    // The library's locked rows on Home now (12-31): the order may name them, to say where the
    // lineup's rows sit among them. Only rows really on Home count.
    const r = await this.row(serviceId);
    const scheme = r?.draft ?? r?.approved ?? undefined;
    const locked =
      libraryId !== undefined && scheme && ids.some(isLockedRowId)
        ? await this.locked(serviceId, scheme, r)
        : undefined;
    const v = await this.edit(serviceId, (s) => {
      if (libraryId !== undefined) {
        if (!lineupLibraries(s).includes(libraryId))
          throw new Error("None of the lineup's rows are in that library.");
        const out = orderLibrary(
          s,
          libraryId,
          ids,
          locked?.home[libraryId]?.map((x) => x.id),
        );
        strays = out.strays.filter((id) => s.rows.some((r) => r.id === id));
        return out.scheme;
      }
      crossed = interleaves(s, ids);
      const out = orderMixed(s, ids);
      mixed = out.mixed;
      return out.scheme;
    });
    const names = (id: string) => v.draft?.rows.find((r) => r.id === id)?.name ?? id;
    if (libraryId !== undefined && strays.length)
      v.note = `${strays.map((id) => `“${names(id)}”`).join(", ")} ${strays.length === 1 ? "is" : "are"} not in ${libraryWord(v.libraries, libraryId)}, so ${strays.length === 1 ? "it stays" : "they stay"} in ${strays.length === 1 ? "its" : "their"} own library. ${PLEX_KEEPS_LIBRARIES}`;
    else if (mixed && v.draft)
      v.note = `${
        crossed
          ? "Plex can't show one library's rows between another library's, so Hearth did not mix them."
          : "Hearth ordered each library on its own."
      } ${PLEX_KEEPS_LIBRARIES} The order now: ${orderWords(v.draft, v.libraries)}`;
    return v;
  }

  /**
   * The whole draft at once (Ember, after a conversation): checked like any edit. Each library's
   * order is `order` when sent, else the rows' own order; a list that mixes libraries is ordered
   * within each library, and the answer's `note` says so (12-29).
   */
  async setDraft(serviceId: string, input: unknown) {
    let crossed = false;
    let disagree: string[] = [];
    const kept = new Set<string>();
    const v = await this.edit(serviceId, (s, pool) => {
      // A pinned row never changes (12-31). It stays pinned unless the draft says pinned: false
      // in so many words, and a draft that leaves it out keeps it, as Surprise me does.
      const sent = (input ?? {}) as { rows?: unknown };
      const asked = (Array.isArray(sent.rows) ? sent.rows : []) as Record<string, unknown>[];
      const pinned = s.rows.filter((r) => r.pinned);
      const stays = (x: Record<string, unknown> | null) =>
        Boolean(x) && x!.pinned !== false && pinned.some((p) => p.id === x!.id);
      const left = pinned.filter((p) => !asked.some((x) => x?.id === p.id));
      for (const p of left) kept.add(p.name);
      const next = checkScheme(
        {
          timezone: s.timezone,
          ...(input as object),
          rows: [...asked.map((x) => (stays(x) ? { ...x, pinned: true } : x)), ...left],
        },
        new Set(pool.map((x) => x.id)),
      );
      // Rows whose rules did not change keep their titles; a pinned row keeps everything.
      const rows = next.rows.map((r) => {
        const old = s.rows.find((x) => x.id === r.id);
        if (old?.pinned && r.pinned) {
          if (!sameRow(old, r)) kept.add(old.name);
          return {
            ...r,
            name: old.name,
            purpose: old.purpose,
            source: old.source,
            kinds: old.kinds,
            size: old.size,
            titles: old.titles,
          };
        }
        return old && JSON.stringify(old.source) === JSON.stringify(r.source) && !r.titles
          ? { ...r, titles: old.titles }
          : r;
      });
      const filled = this.fill({ ...next, rows }, pool);
      crossed = interleaves(
        filled,
        rows.map((r) => r.id),
      );
      // A sent `order` decides; say so where the rows' own order says something else.
      if (next.order)
        disagree = lineupLibraries(filled).filter(
          (lib) =>
            libraryOrder(filled, lib).join("|") !==
            libraryOrder({ rows: filled.rows }, lib).join("|"),
        );
      // A draft that does not place the locked rows keeps them where the owner put them: the
      // lineup's rows take their new order in the places between.
      let out = normalizeOrder(filled);
      for (const lib of lineupLibraries(out)) {
        const was = s.order?.[lib] ?? [];
        if (!was.some(isLockedRowId)) continue;
        if (libraryLineup(out, lib).some(isLockedRowId)) continue;
        out = orderLibrary(
          { ...out, order: { ...out.order, [lib]: was } },
          lib,
          libraryOrder(out, lib),
        ).scheme;
      }
      return out;
    });
    if (v.draft && kept.size)
      v.note = `${[...kept].map((n) => `“${n}”`).join(", ")} ${kept.size === 1 ? "is" : "are"} pinned, so Hearth kept ${kept.size === 1 ? "it" : "them"} exactly as ${kept.size === 1 ? "it is" : "they are"}. A pinned row changes only after the owner asks to unpin it (pinned: false).`;
    if (v.draft && (crossed || disagree.length))
      v.note = [
        v.note ?? "",
        crossed
          ? "Plex can't show one library's rows between another library's, so Hearth kept each library's rows together."
          : "",
        disagree.length
          ? `The rows' own order and \`order\` disagree for ${disagree.map((lib) => libraryWord(v.libraries, lib)).join(" and ")}; Hearth used \`order\`. To move a row, use POST /api/home-rows/auto/order with its libraryId.`
          : "",
        PLEX_KEEPS_LIBRARIES,
        `The order now: ${orderWords(v.draft, v.libraries)}`,
      ]
        .filter(Boolean)
        .join(" ");
    return v;
  }

  /** Undo the last draft edit. */
  async undo(serviceId: string) {
    const r = await this.row(serviceId);
    const prev = r?.undo?.at(-1);
    if (!r || !prev) throw new Error("There is nothing to undo.");
    await this.write(serviceId, { draft: prev, undo: r.undo!.slice(0, -1) });
    return this.view(serviceId);
  }

  /** Back to what is live: the draft's changes are dropped. */
  async discard(serviceId: string) {
    const r = await this.row(serviceId);
    if (!r?.approved) throw new Error("Nothing is live yet to go back to.");
    await this.write(serviceId, {
      draft: r.approved,
      undo: [...(r.undo ?? []), ...(r.draft ? [r.draft] : [])].slice(-UNDO_DEPTH),
    });
    return this.view(serviceId);
  }

  /** Every idea in the pool, with how many titles of this library fit it now. */
  async ideas(serviceId: string) {
    const pool = await this.deps.pool(serviceId);
    const now = this.now();
    const have = new Set(pool.map((x) => x.kind));
    const r = await this.row(serviceId);
    const inUse = new Set(
      (r?.draft?.rows ?? []).flatMap((x) => ("template" in x.source ? [x.source.template] : [])),
    );
    return AUTO_ROW_TEMPLATES.filter((tpl) => tpl.kinds.some((k) => have.has(k))).map((tpl) => {
      const kinds = tpl.kinds.filter((k) => have.has(k));
      const count = eligibleCount(
        {
          id: "x",
          name: tpl.name,
          purpose: "",
          source: { template: tpl.id },
          kinds,
          size: 20,
          pinned: false,
          categoryEvery: "weekly",
          contentEvery: "daily",
        },
        pool,
        now,
      );
      return {
        id: tpl.id,
        name: tpl.name,
        purpose: tpl.purpose,
        kinds,
        count,
        inSeason: inSeason(tpl, now),
        ...(tpl.season ? { season: tpl.season } : {}),
        inUse: inUse.has(tpl.id),
        tooSmall: tooSmall(count),
      };
    });
  }

  /** Categories rotated out recently (cooldown), for Replace and rotation to skip. */
  private retiredIds(serviceId: string): Promise<string[]> {
    return this.row(serviceId).then((r) => {
      const cut =
        this.now().getTime() -
        (r?.approved?.categoryCooldownDays ?? AUTO_ROW_DEFAULTS.categoryCooldownDays) * 86_400_000;
      return Object.entries(r?.retired ?? {})
        .filter(([, at]) => Date.parse(at) > cut)
        .map(([id]) => id);
    });
  }

  /**
   * Approve & Enable (or Apply Changes): checks the draft and proposes the plan that publishes
   * it. Nothing changes on Plex until the owner approves that plan.
   */
  async approve(serviceId: string): Promise<{ jobId: string; summary: string[] }> {
    const r = await this.row(serviceId);
    if (!r?.draft?.rows.length)
      throw new Error("The lineup has no rows yet. Try Surprise me, or ask Ember.");
    const pool = await this.deps.pool(serviceId, true);
    const known = new Set(pool.map((x) => x.id));
    const checked = checkScheme(r.draft, known);
    // Every row needs titles; a row whose titles left the library gets new ones. A pinned row
    // never gets new ones: it only loses the titles that are gone.
    const gone = (x: AutoRow) =>
      Object.values(x.titles ?? {})
        .flat()
        .some((id) => !known.has(id));
    const stale = checked.rows.filter((x) => !x.pinned && gone(x));
    let draft = this.fill(
      {
        ...checked,
        rows: checked.rows.map((x) =>
          x.pinned && gone(x)
            ? {
                ...x,
                titles: Object.fromEntries(
                  Object.entries(x.titles ?? {})
                    .map(([lib, ids]) => [lib, ids.filter((id) => known.has(id))] as const)
                    .filter(([, ids]) => ids.length),
                ),
              }
            : x,
        ),
      },
      pool,
    );
    for (const x of stale) draft = this.fill(draft, pool, x.id);
    const empty = draft.rows.filter((x) => !Object.values(x.titles ?? {}).flat().length);
    if (empty.length)
      throw new Error(
        `No titles fit ${empty.map((x) => `“${x.name}”`).join(", ")}. Replace or remove ${empty.length === 1 ? "it" : "them"} first.`,
      );
    await this.write(serviceId, { draft });
    const summary = this.summarize(r.approved ?? undefined, draft);
    const name = await this.deps.name(serviceId);
    const jobId = await this.deps.propose(
      r.approved ? `Change the automated rows on ${name}` : `Turn on automated rows on ${name}`,
      serviceId,
      { op: "auto-rows-publish", version: schemeVersion(draft) },
    );
    return { jobId, summary };
  }

  /** What an approval will add, change, keep and take away, in plain words. */
  summarize(before: AutoScheme | undefined, after: AutoScheme): string[] {
    const was = new Map((before?.rows ?? []).map((r) => [r.id, r]));
    const out: string[] = [];
    for (const r of after.rows) {
      const n = Object.values(r.titles ?? {}).flat().length;
      const old = was.get(r.id);
      const sched = r.pinned
        ? "pinned: never changes"
        : [
            r.categoryEvery === "never" ? "category stays" : `category ${r.categoryEvery}`,
            r.contentEvery === "never" ? "titles stay" : `titles ${r.contentEvery}`,
          ].join(", ");
      if (!old) out.push(`Add “${r.name}” (${n} titles; ${sched})`);
      else if (old.name !== r.name || JSON.stringify(old.source) !== JSON.stringify(r.source))
        out.push(`Change “${old.name}” to “${r.name}” (${n} titles; ${sched})`);
      else out.push(`Keep “${r.name}” (${n} titles; ${sched})`);
    }
    for (const r of before?.rows ?? [])
      if (!after.rows.some((x) => x.id === r.id))
        out.push(`Take off “${r.name}” (its titles stay in the library)`);
    return out;
  }

  /**
   * Each library's Home, top to bottom, as the lineup will leave it (12-31): for the approval,
   * only for a library that has locked rows on Home. Locked rows are named as such.
   */
  async homeLines(serviceId: string, scheme: AutoScheme): Promise<string[]> {
    const locked = await this.locked(serviceId, scheme, await this.row(serviceId));
    if (!locked) return [];
    const pool = await this.deps.pool(serviceId).catch(() => undefined);
    const libraries = pool ? poolLibraries(pool) : undefined;
    const byId = new Map(scheme.rows.map((r) => [r.id, r.name]));
    return lineupLibraries(scheme)
      .filter((lib) => locked.home[lib]?.length)
      .map((lib) => {
        const rows = locked.home[lib]!;
        const names = libraryLineup(
          scheme,
          lib,
          rows.map((x) => x.id),
        ).map((id) => {
          const l = rows.find((x) => x.id === id);
          return l
            ? `${l.title} (${l.plex ? "Plex's own row" : "your own row"}, not changed)`
            : `“${byId.get(id) ?? id}”`;
        });
        return `${libraryWord(libraries, lib)}: ${names.join(", ")}`;
      });
  }

  /** The plan step's check: the draft it was made from is still the draft. */
  async plannedStep(serviceId: string, version: string, run?: number) {
    const r = await this.row(serviceId);
    if (run !== undefined) {
      const earlier = r?.runs?.[run];
      if (!earlier) throw new Error("That earlier lineup is not kept any more.");
      return {
        draft: earlier.scheme,
        before: r?.approved ?? undefined,
        name: await this.deps.name(serviceId),
      };
    }
    if (!r?.draft) throw new Error("There is no automated rows lineup to put on Plex.");
    if (schemeVersion(r.draft) !== version)
      throw new Error(
        "The lineup changed after this plan was made. Approve the new one from the Forge.",
      );
    return {
      draft: r.draft,
      before: r.approved ?? undefined,
      name: await this.deps.name(serviceId),
    };
  }

  /**
   * The approved plan's step: the draft goes live on Plex and becomes the approved lineup, and
   * the schedule starts. A rollback (`runIndex`) puts an earlier lineup back the same way.
   */
  async runApproved(
    serviceId: string,
    version: string,
    runIndex?: number,
  ): Promise<{ ok: boolean; result: string }> {
    const r = await this.row(serviceId);
    let scheme: AutoScheme | undefined;
    if (runIndex !== undefined) scheme = r?.runs?.[runIndex]?.scheme;
    else scheme = r?.draft ?? undefined;
    if (!r || !scheme)
      return {
        ok: false,
        result: "There is no automated rows lineup to put on Plex. Nothing was changed.",
      };
    if (runIndex === undefined && schemeVersion(scheme) !== version)
      return {
        ok: false,
        result:
          "The lineup changed after this plan was made. Nothing was changed; approve the new one.",
      };
    const at = this.now().toISOString();
    // Each row starts its schedules now.
    const stamped: AutoScheme = {
      ...scheme,
      rows: scheme.rows.map((x) => ({ ...x, categoryAt: x.categoryAt ?? at, contentAt: at })),
    };
    const out = await this.publish(
      serviceId,
      stamped,
      runIndex !== undefined ? "rollback" : "publish",
    );
    if (out.ok) {
      const next = nextLocalHour(this.now(), stamped.timezone, REFRESH_HOUR).toISOString();
      await this.write(serviceId, {
        state: "active",
        reason: null,
        approved: stamped,
        approvedAt: at,
        draft: stamped,
        nextContentAt: next,
        nextCategoryAt: next,
      });
      await recordAudit(this.handle.db, {
        actor: "you",
        action:
          runIndex !== undefined
            ? "Put back earlier automated rows"
            : "Automated rows approved and live",
        target: `service:${serviceId}`,
        detail: { rows: stamped.rows.map((x) => x.name) },
      }).catch(() => undefined);
    }
    return out;
  }

  /**
   * Puts a lineup on Plex: each row once per library it has titles in. Rows that no longer exist
   * are taken off after the new ones are placed. Records the run; a run where nothing could be
   * done leaves what was on Plex as it was.
   */
  private async publish(
    serviceId: string,
    scheme: AutoScheme,
    kind: "publish" | "content" | "category" | "rollback",
    /** What changed, said first in the run's result (new rows by name). */
    what?: string,
  ) {
    const r = await this.row(serviceId);
    const placed = { ...(r?.placed ?? {}) };
    const want: ManagedRow[] = [];
    const pool = await this.deps.pool(serviceId).catch(() => [] as AutoRowTitle[]);
    const kindOf = new Map(pool.map((x) => [x.id, x.kind]));
    const layout: Record<string, string[]> = {};
    // Library by library, each in its own lineup order: Plex keeps a library's rows together.
    for (const { libraryId: lib, rows } of lineupByLibrary(scheme)) {
      // Where the lineup's rows sit among the library's locked rows (12-31).
      layout[lib] = libraryLineup(scheme, lib);
      for (const row of rows) {
        // A title that left the library is left out. A pinned row is never given new titles, so
        // without this one deleted movie would fail its row every morning.
        const ids = (row.titles?.[lib] ?? []).filter((id) => !pool.length || kindOf.has(id));
        if (!ids.length) continue;
        const key = `${row.id}|${lib}`;
        want.push({
          key,
          libraryId: lib,
          kind: kindOf.get(ids[0]!) ?? "movie",
          name: row.name,
          titles: ids,
          ...(placed[key] ? { collectionKey: placed[key].collectionKey } : {}),
        });
      }
    }
    const wanted = new Set(want.map((w) => w.key));
    const drop = Object.entries(placed)
      .filter(([k]) => !wanted.has(k))
      .map(([, v]) => ({ libraryId: v.libraryId, collectionKey: v.collectionKey }));
    const at = this.now().toISOString();
    let result: string;
    let ok: boolean;
    try {
      const res = await this.deps.publish(serviceId, want, drop, layout);
      const nextPlaced: Record<
        string,
        { libraryId: string; collectionKey: string; hubId: string }
      > = {};
      for (const w of want) {
        const p = res.placed[w.key] ?? placed[w.key];
        if (p) nextPlaced[w.key] = p;
      }
      // A dropped row that could not be removed stays known, so the next run tries again.
      for (const [k, v] of Object.entries(placed))
        if (!wanted.has(k) && res.problems.some((p) => p.startsWith("An old automated row")))
          nextPlaced[k] = v;
      const shown = { ...(r?.shown ?? {}) };
      for (const w of want) if (res.placed[w.key]) for (const id of w.titles) shown[id] = at;
      ok = Object.keys(res.placed).length > 0 || want.length === 0;
      const done = Object.keys(res.placed).length;
      result = res.problems.length
        ? `${done} of ${want.length} rows are up to date. ${res.problems.slice(0, 3).join(" ")}`
        : `${done} row${done === 1 ? "" : "s"} up to date on Plex (read back).`;
      if (what) result = `${what} ${result}`;
      await this.write(serviceId, {
        placed: nextPlaced,
        shown: prune(shown, 120),
        lastRunAt: at,
        lastRunResult: result,
        runs: [...(r?.runs ?? []), { at, kind, ok, result, scheme }].slice(-KEEP_RUNS),
        ...(!ok ? { state: "error", reason: result } : {}),
      });
      // Hearth's own refreshes are on the record, under Hearth's name.
      if (kind === "content" || kind === "category")
        await recordAudit(this.handle.db, {
          actor: "dragon-control",
          action:
            kind === "category"
              ? "Automated rows: new categories and titles"
              : "Automated rows: fresh titles",
          target: `service:${serviceId}`,
          detail: { rows: scheme.rows.map((x) => x.name), ok, result },
        }).catch(() => undefined);
    } catch (error) {
      ok = false;
      result = `Plex could not be updated: ${error instanceof Error ? error.message : "no answer"}. What was on Plex stays as it was.`;
      await this.write(serviceId, {
        lastRunAt: at,
        lastRunResult: result,
        runs: [...(r?.runs ?? []), { at, kind, ok, result, scheme }].slice(-KEEP_RUNS),
      });
    }
    return { ok, result };
  }

  /**
   * Every few minutes (index.ts): an active lineup whose morning refresh is due gets new titles
   * in the rows due for them and new categories in the rows due for one, then one publish.
   * Never two at once for one server; a missed day runs once, not once per missed day.
   */
  async tick(): Promise<void> {
    const rows = await this.db.select().from(t.autoRows).where(eq(t.autoRows.state, "active"));
    for (const r of rows) {
      if (!r.approved || !r.nextContentAt || Date.parse(r.nextContentAt) > this.now().getTime())
        continue;
      if (this.running.has(r.serviceId)) continue;
      this.running.add(r.serviceId);
      try {
        await this.refreshNow(r.serviceId, false);
      } finally {
        this.running.delete(r.serviceId);
      }
    }
  }

  /**
   * One refresh of the approved lineup (the morning one, or Refresh now). A pinned row keeps its
   * category and its titles, on Refresh now too; Continue Watching and the server's other rows
   * are never changed.
   */
  async refreshNow(serviceId: string, manual = true): Promise<{ ok: boolean; result: string }> {
    const r = await this.row(serviceId);
    if (!r?.approved || (r.state !== "active" && !(manual && r.state === "error")))
      throw new Error("Automated rows are not on for this server.");
    if (manual && this.running.has(serviceId)) throw new Error("A refresh is already running.");
    const now = this.now();
    const pool = await this.deps.pool(serviceId, true).catch(() => undefined);
    const next = nextLocalHour(now, r.approved.timezone, REFRESH_HOUR).toISOString();
    if (!pool?.length) {
      await this.write(serviceId, {
        nextContentAt: next,
        lastRunAt: now.toISOString(),
        lastRunResult:
          "Plex could not be read, so the rows stay as they are. Hearth tries again tomorrow.",
      });
      return { ok: false, result: "Plex could not be read; the rows stay as they are." };
    }
    let scheme = structuredClone(r.approved);
    const retired = { ...(r.retired ?? {}) };
    const at = now.toISOString();
    const cooling = await this.retiredIds(serviceId);
    let kind: "content" | "category" = "content";
    const swapped: string[] = [];
    for (const row of scheme.rows) {
      if (manual || !due(row, "category", now)) continue;
      if (!("template" in row.source)) continue; // Ember's own lists keep their theme.
      const next = replacementFor(scheme, row.id, pool, {
        now,
        seed: `${day(now)}|${row.id}`,
        cooling,
      });
      if (!next) continue;
      retired[row.source.template] = at;
      swapped.push(`“${row.name}” is now “${next.name}”`);
      scheme = {
        ...scheme,
        rows: scheme.rows.map((x) =>
          x.id === row.id ? { ...next, categoryAt: at, replaced: [] } : x,
        ),
      };
      kind = "category";
    }
    const refill = scheme.rows.filter(
      (row) => !row.pinned && (manual || due(row, "content", now) || row.categoryAt === at),
    );
    for (const row of refill) {
      scheme = fillTitles(scheme, pool, {
        now,
        day: `${day(now)}${manual ? `|${Date.now()}` : ""}`,
        shown: r.shown ?? {},
        only: row.id,
      });
      scheme = {
        ...scheme,
        rows: scheme.rows.map((x) => (x.id === row.id ? { ...x, contentAt: at } : x)),
      };
    }
    if (!refill.length) {
      await this.write(serviceId, { nextContentAt: next });
      return {
        ok: true,
        result:
          manual && scheme.rows.length
            ? "Every row is pinned, so nothing was changed."
            : "Nothing was due today.",
      };
    }
    const out = await this.publish(
      serviceId,
      scheme,
      kind,
      swapped.length ? `New rows: ${swapped.join(", ")}.` : undefined,
    );
    // The approved lineup moves on only when the refresh worked; a draft being edited is kept.
    const draftIsLive = r.draft && schemeVersion(r.draft) === schemeVersion(r.approved);
    await this.write(serviceId, {
      nextContentAt: next,
      ...(out.ok ? { approved: scheme, retired, ...(draftIsLive ? { draft: scheme } : {}) } : {}),
    });
    return out;
  }

  async pause(serviceId: string) {
    const r = await this.row(serviceId);
    if (r?.state !== "active" && r?.state !== "error")
      throw new Error("Automated rows are not running.");
    await this.write(serviceId, { state: "paused", reason: null });
    return this.view(serviceId);
  }

  /** Back on: the next refresh is the next morning, not a backlog of missed ones. */
  async resume(serviceId: string) {
    const r = await this.row(serviceId);
    if (r?.state !== "paused" || !r.approved) throw new Error("Automated rows are not paused.");
    await this.write(serviceId, {
      state: "active",
      reason: null,
      nextContentAt: nextLocalHour(this.now(), r.approved.timezone, REFRESH_HOUR).toISOString(),
    });
    return this.view(serviceId);
  }

  /**
   * Off. Scheduled work stops at once. `remove`: a plan to take Hearth's rows off Plex (the owner
   * approves it); otherwise the rows stay on Plex as they are now, as ordinary rows.
   */
  async disable(
    serviceId: string,
    remove: boolean,
  ): Promise<{ view: AutoRowsView; jobId?: string }> {
    const r = await this.row(serviceId);
    if (!r) return { view: await this.view(serviceId) };
    if (!remove) {
      await this.write(serviceId, {
        state: "off",
        reason: null,
        nextContentAt: null,
        nextCategoryAt: null,
        placed: {},
      });
      return { view: await this.view(serviceId) };
    }
    await this.write(serviceId, {
      state: "off",
      reason: null,
      nextContentAt: null,
      nextCategoryAt: null,
    });
    if (!Object.keys(r.placed ?? {}).length) return { view: await this.view(serviceId) };
    const name = await this.deps.name(serviceId);
    const jobId = await this.deps.propose(`Take the automated rows off ${name}`, serviceId, {
      op: "auto-rows-remove",
    });
    return { view: await this.view(serviceId), jobId };
  }

  /** The removal plan's step: every collection Hearth made for automated rows is deleted (titles stay). */
  async runRemove(serviceId: string): Promise<{ ok: boolean; result: string }> {
    const r = await this.row(serviceId);
    const drop = Object.values(r?.placed ?? {}).map((v) => ({
      libraryId: v.libraryId,
      collectionKey: v.collectionKey,
    }));
    if (!drop.length) return { ok: true, result: "There were no automated rows on Plex." };
    const res = await this.deps.publish(serviceId, [], drop);
    const failed = res.problems.length;
    await this.write(serviceId, { placed: {} });
    return failed
      ? { ok: false, result: `Most automated rows are off Plex, but: ${res.problems.join(" ")}` }
      : {
          ok: true,
          result: `${drop.length} automated row${drop.length === 1 ? " is" : "s are"} off Plex. The titles stay in the library.`,
        };
  }

  /** Restore an earlier lineup: a plan the owner approves. */
  async proposeRollback(serviceId: string, index: number) {
    const r = await this.row(serviceId);
    const run = r?.runs?.[index];
    if (!run) throw new Error("That earlier lineup is not kept any more.");
    const name = await this.deps.name(serviceId);
    return this.deps.propose(
      `Put back the automated rows from ${run.at.slice(0, 10)} on ${name}`,
      serviceId,
      {
        op: "auto-rows-publish",
        version: "rollback",
        run: String(index),
      },
    );
  }
}

/** Keeps the `days` most recent entries of a when-shown map. */
function prune(shown: Record<string, string>, days: number) {
  const cut = Date.now() - days * 86_400_000;
  return Object.fromEntries(Object.entries(shown).filter(([, at]) => Date.parse(at) > cut));
}
