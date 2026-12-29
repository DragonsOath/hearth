import { and, eq, inArray, lt, notInArray } from "drizzle-orm";
import {
  SEASON_FOLLOW,
  seasonFollowEntries,
  seasonProgress,
  showKeyOf,
  type MediaServerApp,
  type SeasonFollowRecord,
  type SeasonFollowsView,
  type ShowIds,
} from "@dragon-control/core";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import { withTransaction } from "../db/tx";
import {
  readJellyfinPlays,
  readJellyfinShow,
  readPlexPlays,
  readPlexShow,
  type Get,
  type HistoryRead,
  type SeasonShow,
} from "./season-history";

/**
 * Season following, part 1 (docs/design/SEASON_FOLLOWING.md): who has finished which season.
 *
 * On a timer, for each media server, Hearth reads the plays that are new since its last read
 * (season-history.ts), adds them to what it keeps per account, show and season, and decides with
 * the pure rules (core season-follow.ts) whether that season is finished. An account that
 * finished a season follows the show. No AI is involved, nothing on any server changes, and
 * nothing leaves Hearth.
 *
 * Safe to stop at any point: the place a read stopped is saved only after everything it found is
 * kept, and taking the same play in twice changes nothing.
 */

type Row = typeof t.seasonFollows.$inferSelect;

export interface FollowServer {
  id: string;
  name: string;
  app: MediaServerApp;
}

export interface SeasonFollowsDeps {
  /** The media servers to read: Plex, Jellyfin and Emby that Hearth watches. */
  servers: () => Promise<FollowServer[]>;
  /** Every service Hearth still has; what was kept for one that was removed is deleted. */
  known?: () => Promise<string[]>;
  plexGet: <T>(serviceId: string, path: string, purpose: string) => Promise<T>;
  jellyfinGet: <T>(serviceId: string, path: string, purpose: string) => Promise<T>;
  /** A show's aired episodes by season, from a Sonarr that has it (nothing otherwise). */
  aired?: (ids: ShowIds) => Promise<Map<number, number[]> | undefined>;
  now?: () => number;
}

const PURPOSE = "read which seasons each account finished (season following)";
/** Each server is read once an hour; the timer looks every few minutes for one that is due. */
export const SEASON_SYNC_EVERY_MS = 60 * 60_000;
const DAY = 86_400_000;

const iso = (ms: number) => new Date(ms).toISOString();
const plain = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Season number to episode number to when it was played (nothing: the server has no date). */
type Seasons = Map<number, Map<number, number | undefined>>;

export class SeasonFollows {
  private running = new Set<string>();

  constructor(
    private readonly handle: DbHandle,
    private readonly deps: SeasonFollowsDeps,
  ) {}

  private get db() {
    return this.handle.db;
  }
  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  /** The timer's work: reads each server that is due. Returns what could not be read, in words. */
  async tick(): Promise<string[]> {
    await this.age();
    await this.prune();
    const failed: string[] = [];
    for (const server of await this.deps.servers()) {
      const state = await this.db
        .select()
        .from(t.seasonFollowSync)
        .where(eq(t.seasonFollowSync.serviceId, server.id))
        .get();
      const tried = state?.lastTriedAt ? Date.parse(state.lastTriedAt) : 0;
      if (this.now() - tried < SEASON_SYNC_EVERY_MS) continue;
      await this.sync(server).catch((e: unknown) => failed.push(`${server.name}: ${plain(e)}`));
    }
    return failed;
  }

  /** Check now: every server, due or not. What went wrong is in the view, per server. */
  async checkNow(): Promise<SeasonFollowsView> {
    await this.age();
    for (const server of await this.deps.servers()) await this.sync(server).catch(() => undefined);
    return this.view();
  }

  /** The list the owner sees. Never the plays themselves: only where each account stands. */
  async view(): Promise<SeasonFollowsView> {
    const servers = await this.deps.servers();
    const ids = servers.map((s) => s.id);
    if (!ids.length) return { servers: [], entries: [] };
    const rows = await this.db
      .select()
      .from(t.seasonFollows)
      .where(inArray(t.seasonFollows.serviceId, ids));
    const syncs = await this.db
      .select()
      .from(t.seasonFollowSync)
      .where(inArray(t.seasonFollowSync.serviceId, ids));
    const names = new Map(servers.map((s) => [s.id, s.name]));
    const records: SeasonFollowRecord[] = rows.map((r) => ({
      serviceId: r.serviceId,
      app: r.app,
      accountId: r.accountId,
      accountName: r.accountName,
      showKey: r.showKey,
      title: r.title,
      ...(r.year !== null ? { year: r.year } : {}),
      ...(r.tvdb !== null ? { tvdb: r.tvdb } : {}),
      ...(r.tmdb !== null ? { tmdb: r.tmdb } : {}),
      season: r.season,
      state: r.state,
      ...(r.finishedBy ? { finishedBy: r.finishedBy } : {}),
      ...(r.finishedAt ? { finishedAt: r.finishedAt } : {}),
      lastPlayedAt: r.lastPlayedAt,
      watched: r.watched,
      total: r.total,
    }));
    return {
      servers: servers.map((s) => {
        const sync = syncs.find((x) => x.serviceId === s.id);
        return {
          serviceId: s.id,
          name: s.name,
          app: s.app,
          ...(sync?.lastSyncAt ? { lastSyncAt: sync.lastSyncAt } : {}),
          ...(sync?.error ? { error: sync.error } : {}),
        };
      }),
      entries: seasonFollowEntries(records, (id) => names.get(id) ?? "A media server"),
    };
  }

  /**
   * Reads one server's new plays and keeps them. Returns how many plays it read and how many
   * seasons changed; nothing when a read of that server is already running.
   */
  async sync(server: FollowServer): Promise<{ plays: number; changed: number } | undefined> {
    if (this.running.has(server.id)) return undefined;
    this.running.add(server.id);
    const now = this.now();
    try {
      const state = await this.db
        .select()
        .from(t.seasonFollowSync)
        .where(eq(t.seasonFollowSync.serviceId, server.id))
        .get();
      const get: Get =
        server.app === "plex"
          ? (path) => this.deps.plexGet(server.id, path, PURPOSE)
          : (path) => this.deps.jellyfinGet(server.id, path, PURPOSE);
      const read =
        server.app === "plex"
          ? await readPlexPlays(get, state?.cursor ?? {})
          : await readJellyfinPlays(get, state?.cursor ?? {}, now);
      const changed = await this.absorb(server, get, read, now);
      await this.rename(server.id, read.accounts);
      // Last: a read that stopped halfway is simply made again.
      await this.mark(server.id, now, { cursor: read.cursor, lastSyncAt: iso(now), error: null });
      return { plays: read.plays.length, changed };
    } catch (e) {
      await this.mark(server.id, now, { error: plain(e) });
      throw e;
    } finally {
      this.running.delete(server.id);
    }
  }

  private async mark(
    serviceId: string,
    now: number,
    set: Partial<typeof t.seasonFollowSync.$inferInsert>,
  ) {
    const at = iso(now);
    await this.db
      .insert(t.seasonFollowSync)
      .values({ serviceId, ...set, lastTriedAt: at, updatedAt: at })
      .onConflictDoUpdate({
        target: t.seasonFollowSync.serviceId,
        set: { ...set, lastTriedAt: at, updatedAt: at },
      });
  }

  /** Adds a read's plays to what is kept and decides each touched season again. */
  private async absorb(server: FollowServer, get: Get, read: HistoryRead, now: number) {
    const byShow = new Map<string, { title?: string; accounts: Map<string, Seasons> }>();
    for (const p of read.plays) {
      // Specials never count.
      if (p.season < 1) continue;
      const show = byShow.get(p.serverShowId) ?? { accounts: new Map<string, Seasons>() };
      byShow.set(p.serverShowId, show);
      if (p.showTitle) show.title = p.showTitle;
      const seasons = show.accounts.get(p.accountId) ?? new Map();
      show.accounts.set(p.accountId, seasons);
      const eps = seasons.get(p.season) ?? new Map<number, number | undefined>();
      seasons.set(p.season, eps);
      const had = eps.get(p.episode);
      eps.set(p.episode, p.at === undefined ? had : Math.max(had ?? 0, p.at));
    }
    if (!byShow.size) return 0;

    // What Hearth already keeps for these shows on this server.
    const kept: Row[] = [];
    for (const ids of chunks([...byShow.keys()], 200))
      kept.push(
        ...(await this.db
          .select()
          .from(t.seasonFollows)
          .where(
            and(
              eq(t.seasonFollows.serviceId, server.id),
              inArray(t.seasonFollows.serverShowId, ids),
            ),
          )),
      );

    let changed = 0;
    for (const [showId, bucket] of byShow) {
      const known = kept.filter((r) => r.serverShowId === showId);
      const at = (accountId: string, season: number) =>
        known.find((r) => r.accountId === accountId && r.season === season);
      // Only plays Hearth has not kept yet: a show with nothing new is not asked about again.
      const fresh = new Map<string, Seasons>();
      for (const [accountId, seasons] of bucket.accounts)
        for (const [season, eps] of seasons) {
          const have = at(accountId, season)?.plays ?? {};
          for (const [episode, when] of eps) {
            const old = have[String(episode)];
            if (old !== undefined && (when === undefined || when <= old)) continue;
            const s = fresh.get(accountId) ?? new Map();
            fresh.set(accountId, s);
            const e = s.get(season) ?? new Map<number, number | undefined>();
            s.set(season, e);
            e.set(episode, when);
          }
        }
      if (!fresh.size) continue;

      const facts: SeasonShow | undefined =
        server.app === "plex"
          ? await readPlexShow(get, showId, now)
          : await readJellyfinShow(get, showId, [...fresh.keys()][0]!, now);
      const before = known[0];
      // A show that has left the library keeps the identity Hearth already had for it.
      const ids: ShowIds =
        facts?.ids ??
        (before
          ? {
              ...(before.tvdb ? { tvdb: before.tvdb } : {}),
              ...(before.tmdb ? { tmdb: before.tmdb } : {}),
              ...(before.imdb ? { imdb: before.imdb } : {}),
            }
          : {});
      const showKey = facts || !before ? showKeyOf(ids, server.id, showId) : before.showKey;
      const title = facts?.title ?? before?.title ?? bucket.title ?? "A show";
      const year = facts?.year ?? before?.year ?? undefined;
      const aired =
        ids.tvdb && this.deps.aired ? await this.deps.aired(ids).catch(() => undefined) : undefined;

      // The server matched the show to something else since (a fixed match): what was kept under
      // its old identity moves to the new one.
      const moved = known.filter((r) => r.showKey !== showKey);
      const carried = new Map<string, Row>();
      for (const r of moved) {
        carried.set(`${r.accountId}\u0000${r.season}`, r);
        const s = fresh.get(r.accountId) ?? new Map();
        fresh.set(r.accountId, s);
        const e = s.get(r.season) ?? new Map<number, number | undefined>();
        s.set(r.season, e);
        for (const [episode, when] of Object.entries(r.plays))
          e.set(Number(episode), Math.max(e.get(Number(episode)) ?? 0, when));
      }
      const current = await this.db
        .select()
        .from(t.seasonFollows)
        .where(and(eq(t.seasonFollows.serviceId, server.id), eq(t.seasonFollows.showKey, showKey)));

      const writes: (typeof t.seasonFollows.$inferInsert)[] = [];
      for (const [accountId, seasons] of fresh)
        for (const [season, eps] of seasons) {
          const had =
            current.find((r) => r.accountId === accountId && r.season === season) ??
            carried.get(`${accountId}\u0000${season}`);
          const plays: Record<string, number> = { ...(had?.plays ?? {}) };
          for (const [episode, when] of eps) {
            const old = plays[String(episode)];
            // No date from the server (marked played by hand): it counts from now.
            if (when === undefined) plays[String(episode)] = old ?? now;
            else if (old === undefined || when > old) plays[String(episode)] = when;
          }
          const progress = seasonProgress({
            season,
            episodes: [
              ...new Set([...(facts?.episodes.get(season) ?? []), ...(aired?.get(season) ?? [])]),
            ],
            plays,
            now,
            ...(had
              ? {
                  was: {
                    state: had.state,
                    ...(had.finishedBy ? { finishedBy: had.finishedBy } : {}),
                    ...(had.finishedAt ? { finishedAt: Date.parse(had.finishedAt) } : {}),
                  },
                }
              : {}),
          });
          if (!progress) continue;
          writes.push({
            serviceId: server.id,
            app: server.app,
            accountId,
            accountName: read.accounts.get(accountId) ?? had?.accountName ?? `Account ${accountId}`,
            showKey,
            serverShowId: showId,
            title,
            year: year ?? null,
            tvdb: ids.tvdb ?? null,
            tmdb: ids.tmdb ?? null,
            imdb: ids.imdb ?? null,
            season,
            state: progress.state,
            finishedBy: progress.finishedBy ?? null,
            finishedAt: progress.finishedAt ? iso(progress.finishedAt) : null,
            lastPlayedAt: iso(progress.lastPlayedAt),
            plays,
            watched: progress.watched,
            total: progress.total,
            source:
              server.app === "plex"
                ? "plex-history"
                : server.app === "emby"
                  ? "emby-played"
                  : "jellyfin-played",
            updatedAt: iso(now),
          });
        }
      if (!writes.length && !moved.length) continue;
      await withTransaction(this.handle, async () => {
        for (const r of moved)
          await this.db
            .delete(t.seasonFollows)
            .where(
              and(
                eq(t.seasonFollows.serviceId, r.serviceId),
                eq(t.seasonFollows.accountId, r.accountId),
                eq(t.seasonFollows.showKey, r.showKey),
                eq(t.seasonFollows.season, r.season),
              ),
            );
        for (const v of writes)
          await this.db
            .insert(t.seasonFollows)
            .values(v)
            .onConflictDoUpdate({
              target: [
                t.seasonFollows.serviceId,
                t.seasonFollows.accountId,
                t.seasonFollows.showKey,
                t.seasonFollows.season,
              ],
              set: v,
            });
      });
      changed += writes.length;
    }
    return changed;
  }

  /** An account renamed on the server is renamed in what Hearth keeps. */
  private async rename(serviceId: string, accounts: Map<string, string>) {
    if (!accounts.size) return;
    const have = await this.db
      .selectDistinct({ id: t.seasonFollows.accountId, name: t.seasonFollows.accountName })
      .from(t.seasonFollows)
      .where(eq(t.seasonFollows.serviceId, serviceId));
    for (const a of have) {
      const name = accounts.get(a.id);
      if (name && name !== a.name)
        await this.db
          .update(t.seasonFollows)
          .set({ accountName: name })
          .where(
            and(eq(t.seasonFollows.serviceId, serviceId), eq(t.seasonFollows.accountId, a.id)),
          );
    }
  }

  /** A partly watched season with no play for 60 days is no longer being watched. */
  private async age() {
    const now = this.now();
    await this.db
      .update(t.seasonFollows)
      .set({ state: "stopped", updatedAt: iso(now) })
      .where(
        and(
          eq(t.seasonFollows.state, "watching"),
          lt(t.seasonFollows.lastPlayedAt, iso(now - SEASON_FOLLOW.watchingDays * DAY)),
        ),
      );
  }

  /** A media server removed from Hearth takes what was kept about its accounts with it. */
  private async prune() {
    const known = await this.deps.known?.();
    if (!known) return;
    if (!known.length) {
      await this.db.delete(t.seasonFollows);
      await this.db.delete(t.seasonFollowSync);
      return;
    }
    await this.db.delete(t.seasonFollows).where(notInArray(t.seasonFollows.serviceId, known));
    await this.db.delete(t.seasonFollowSync).where(notInArray(t.seasonFollowSync.serviceId, known));
  }
}
