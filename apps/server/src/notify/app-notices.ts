import { and, asc, eq, gt, lt, lte } from "drizzle-orm";
import { appNoticeCategory } from "@dragon-control/core";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";

/**
 * Notifications for the Hearth app on a phone (owner 12-28: "ember should have access to the push
 * notification when permission is given", "a bunch of options for notifications that you can
 * toggle on or off"). No Google account and nothing outside the home network: each phone that
 * turned notifications on fetches its own from Hearth, with a key that opens nothing else.
 *
 * Every phone is a destination of its own (a notification_channels row of kind "app"), so What
 * goes where decides what it gets, like any other channel. Its messages wait here, one line per
 * phone. The phone asks for what came after the last one it showed, waiting up to a minute for
 * one to appear, so a notification arrives within seconds. What it has shown is removed and never
 * handed over again; what nobody fetched in two days is dropped.
 */

export interface AppNotice {
  id: number;
  /** The notification category on the phone (APP_NOTICE_CATEGORIES). */
  category: string;
  title: string;
  body: string;
  severity: "info" | "warning" | "critical";
  /** The page in Hearth a tap opens. */
  path: string;
  at: string;
}

/** A notification nobody fetched is dropped after this long. */
export const APP_NOTICE_KEEP_MS = 48 * 60 * 60_000;
/** The most that wait for one phone; older ones make room. */
export const APP_NOTICE_MAX = 50;
/** The most handed over in one answer. */
const BATCH = 20;

/**
 * The page in Hearth a message's link opens, as a path ("/incidents/abc"). The phone opens it at
 * its own address for Hearth, so a link written for another address still lands on the right
 * page. Anything that is not a plain path of Hearth's opens Home.
 */
export function pathOf(link: string | undefined, appUrl?: string | null): string {
  if (!link) return "/";
  let path = link;
  const base = appUrl?.replace(/\/+$/, "");
  if (base && link.startsWith(base)) path = link.slice(base.length) || "/";
  else if (/^https?:\/\//i.test(link)) {
    try {
      const u = new URL(link);
      path = `${u.pathname}${u.search}${u.hash}`;
    } catch {
      return "/";
    }
  }
  if (!path.startsWith("/") || path.startsWith("//") || /[\s\\]/.test(path) || path.length > 300)
    return "/";
  return path;
}

export class AppNotices {
  /** Phones waiting for a notification right now, by their id. */
  private readonly waiters = new Map<string, Set<() => void>>();

  constructor(
    private readonly handle: DbHandle,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private get db() {
    return this.handle.db;
  }

  /** Puts one message in a phone's line and lets the phone go if it is waiting. */
  async add(
    channelId: string,
    message: { title: string; lines: string[]; severity: "info" | "warning" | "critical" },
    category: string,
    path: string,
  ): Promise<void> {
    await this.db.insert(t.appNotices).values({
      channelId,
      category: appNoticeCategory(category).id,
      title: message.title.slice(0, 160),
      body: message.lines.filter(Boolean).join("\n").slice(0, 600),
      severity: message.severity,
      path,
      at: this.now().toISOString(),
    });
    // The line never grows without end for a phone that is switched off in a drawer.
    const rows = await this.db
      .select({ id: t.appNotices.id })
      .from(t.appNotices)
      .where(eq(t.appNotices.channelId, channelId))
      .orderBy(asc(t.appNotices.id));
    const extra = rows.length - APP_NOTICE_MAX;
    if (extra > 0)
      await this.db
        .delete(t.appNotices)
        .where(
          and(eq(t.appNotices.channelId, channelId), lte(t.appNotices.id, rows[extra - 1]!.id)),
        );
    for (const wake of [...(this.waiters.get(channelId) ?? [])]) wake();
  }

  /** The highest number ever given to a notification (numbers are never used twice). */
  private highest(): number {
    const row = this.handle.sqlite
      .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'app_notices'")
      .get() as { seq?: number } | undefined;
    return Number(row?.seq ?? 0);
  }

  /**
   * What waits for one phone after the last notification it showed (`after`). Everything up to
   * `after` is removed first: shown once, never handed over again. Waits up to `waitMs` for one
   * to appear. `cursor` is what the phone says next time.
   */
  async inbox(
    channelId: string,
    after: number,
    waitMs = 0,
  ): Promise<{ notices: AppNotice[]; cursor: number }> {
    // A number Hearth never gave out (its database was put back from a backup): start over, so
    // the phone is not left waiting for numbers that are a long way off.
    const from = Number.isInteger(after) && after > 0 && after <= this.highest() ? after : 0;
    const due = async () => {
      await this.db
        .delete(t.appNotices)
        .where(
          lt(t.appNotices.at, new Date(this.now().getTime() - APP_NOTICE_KEEP_MS).toISOString()),
        );
      if (from > 0)
        await this.db
          .delete(t.appNotices)
          .where(and(eq(t.appNotices.channelId, channelId), lte(t.appNotices.id, from)));
      return this.db
        .select()
        .from(t.appNotices)
        .where(and(eq(t.appNotices.channelId, channelId), gt(t.appNotices.id, from)))
        .orderBy(asc(t.appNotices.id))
        .limit(BATCH);
    };
    let rows = await due();
    if (!rows.length && waitMs > 0) {
      await new Promise<void>((resolve) => {
        const set = this.waiters.get(channelId) ?? new Set<() => void>();
        this.waiters.set(channelId, set);
        const done = () => {
          clearTimeout(timer);
          set.delete(done);
          if (!set.size) this.waiters.delete(channelId);
          resolve();
        };
        const timer = setTimeout(done, waitMs);
        set.add(done);
      });
      rows = await due();
    }
    return {
      notices: rows.map((r) => ({
        id: r.id,
        category: r.category,
        title: r.title,
        body: r.body,
        severity: r.severity,
        path: r.path,
        at: r.at,
      })),
      cursor: rows.at(-1)?.id ?? from,
    };
  }

  /** How many wait for a phone (the page says so when a phone has not fetched in a while). */
  async waiting(channelId: string): Promise<number> {
    return (
      await this.db
        .select({ id: t.appNotices.id })
        .from(t.appNotices)
        .where(eq(t.appNotices.channelId, channelId))
    ).length;
  }

  /** A phone's notifications were turned off: nothing waits for it any more. */
  async clear(channelId: string): Promise<void> {
    await this.db.delete(t.appNotices).where(eq(t.appNotices.channelId, channelId));
    for (const wake of [...(this.waiters.get(channelId) ?? [])]) wake();
  }

  /** Lets every waiting phone go at once (Hearth is stopping). */
  stop() {
    for (const set of [...this.waiters.values()]) for (const wake of [...set]) wake();
  }
}
