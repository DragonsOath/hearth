import { and, eq, inArray } from "drizzle-orm";
import {
  MAX_WORKSPACE_PLAN_STEPS,
  STALE_ACTION_WORDS,
  STALE_SHOWS,
  foldTitle,
  lowDrives,
  lowSpaceTrigger,
  seasonList,
  staleReclaim,
  staleSettings,
  staleShow,
  type Job,
  type JobStepInput,
  type LowDrive,
  type NotStaleWhy,
  type StaleAction,
  type StaleApproveResult,
  type StaleChoice,
  type StaleKept,
  type StalePlay,
  type StaleSettings,
  type StaleShowsView,
  type StaleVerdict,
  type WatchedDrive,
  type WorkspaceItem,
  type WorkspaceSpec,
  type WorkspaceView,
} from "@dragon-control/core";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import type { NewJob } from "../jobs/engine";
import { InvalidRequestError } from "../store/errors";
import { getSetting, setSetting, type SettingValues } from "../store/settings";
import type { FollowServer } from "./season-follows";
import { posterOf } from "./servarr-panel";

/**
 * Season following, part 3 (docs/design/SEASON_FOLLOWING.md): stale shows.
 *
 * Once a week, and when a drive Hearth watches runs low, Hearth looks in plain code for shows
 * nobody is watching: asked for and never started, or started and dropped by everyone. What it
 * reads: Sonarr's series (size on disk, seasons, when each was added) and its queue, the request
 * app's requests (who asked, when), the Request line's approved asks, and part 1's table of who
 * played what. Core's staleShow decides. The result is ONE sheet in the Forge, never a card per
 * show: the owner unticks what to keep (remembered), chooses what goes for the rest, and approves
 * one plan. Each show is checked again just before its step runs: one that was watched since, or
 * is downloading now, is skipped and the plan says so.
 *
 * Nothing is ever removed without that approval. What is laid out is counts (how many accounts,
 * how many episodes), never who watched; the name of whoever asked for a show is shown, as the
 * owner asked. No AI is involved in the look.
 */

type FollowRow = typeof t.seasonFollows.$inferSelect;
type Json = Record<string, unknown>;
type State = NonNullable<SettingValues["stale_shows"]>;

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** A look that could not be made (a server unread, an app silent) is tried again after this. */
const RETRY_MS = 6 * HOUR;
/** Part 1 reads each server hourly: one not read for this long cannot say what is unwatched. */
const SYNC_FRESH_MS = 26 * HOUR;
const ITEM = "stale:";

const iso = (ms: number) => new Date(ms).toISOString();
const plain = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const positive = (n: unknown) =>
  typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined;
const gbWords = (bytes: number) => {
  const gb = bytes / 1024 ** 3;
  return gb >= 1000
    ? `${(gb / 1024).toFixed(1)} TB`
    : `${gb >= 100 ? gb.toFixed(0) : gb.toFixed(1)} GB`;
};
const showsWord = (n: number) => `${n} show${n === 1 ? "" : "s"}`;

export interface StaleShowsDeps {
  /** The media servers part 1 reads plays from. */
  servers: () => Promise<FollowServer[]>;
  sonarrs: () => Promise<{ id: string; name: string }[]>;
  /** One read of a Sonarr; throws when it does not answer. */
  arrGet: <T>(serviceId: string, path: string) => Promise<T>;
  /** The request apps (Seerr) linked, and one read of one; throws when it does not answer. */
  seerrs?: () => Promise<{ id: string; name: string }[]>;
  seerrGet?: <T>(serviceId: string, path: string) => Promise<T>;
  /** Shows asked for on the Request line and approved: who texted, when, and TMDB's poster. */
  texted?: () => Promise<{ tmdbId: number; by: string; at: string; poster?: string }[]>;
  /** The drives Hearth watches (Storage's own table), for the low-space trigger. */
  drives?: () => Promise<WatchedDrive[]>;
  /** Reads every media server's new plays now; answers the names of those it could not read. */
  sync?: () => Promise<string[]>;
  /** The Forge's sheets (workspaces/service.ts). */
  sheets: {
    create: (spec: WorkspaceSpec) => Promise<WorkspaceView>;
    rewrite: (id: string, spec: WorkspaceSpec) => Promise<WorkspaceView>;
    get: (id: string) => Promise<WorkspaceView>;
    select: (id: string, changes: Record<string, string | null>) => Promise<WorkspaceView>;
    submit: (id: string) => Promise<WorkspaceView>;
    remove: (id: string) => Promise<void>;
  };
  /** Hearth's plans: the removal is one of them, the owner's own, so it always waits. */
  jobs: {
    create: (input: NewJob) => Promise<Job>;
    supersede?: (id: string, byJobId: string) => Promise<void>;
  };
  now?: () => number;
}

interface Request {
  seerr: { id: string; name: string };
  id: number;
  mediaId?: number;
  tvdb?: number;
  tmdb?: number;
  by: string;
  at: number;
  seasons: number[];
}

/** One series in a Sonarr, with everything the rule and the plan need. */
interface Candidate {
  id: string;
  sonarr: { id: string; name: string };
  seriesId: number;
  title: string;
  year?: number;
  showKey: string;
  tvdb?: number;
  tmdb?: number;
  monitored: boolean;
  /** Seasons ticked in Sonarr. */
  ticked: number[];
  bytes: number;
  seasons: { number: number; bytes: number }[];
  addedAt?: number;
  requests: Request[];
  requester?: string;
  poster?: string;
  downloading: boolean;
  verdict: StaleVerdict;
}

interface Gathered {
  /** Why no look could be made, when it could not. */
  blocked?: string;
  notes: string[];
  all: Map<string, Candidate>;
  /** The stale ones, the most space first. */
  stale: Candidate[];
}

const WHY: Record<NotStaleWhy, string> = {
  "no-files": "it has no files any more",
  kept: "you marked it Keep",
  downloading: "it is downloading now",
  "season-card": "a new season of it is waiting for your OK or was approved",
  grace: "it was added or asked for again lately",
  "unknown-age": "nobody can say when it was added",
  watching: "it was watched since the sheet was made",
  "recent-play": "it was watched since the sheet was made",
  "finished-latest": "somebody finished its latest season since",
  "not-requested": "nobody asked for it any more",
  "too-soon": "it has not been there long enough",
};

/** A row of part 1's table as the rule sees it: an opaque account, never a name. */
const playOf = (r: FollowRow): StalePlay => ({
  account: `${r.serviceId}\u0000${r.accountId}`,
  season: r.season,
  state: r.state,
  lastPlayedAt: Date.parse(r.lastPlayedAt),
  episodes: Object.keys(r.plays ?? {}).map(Number),
});

/**
 * The plays of one show among everything part 1 keeps: by its TVDB, TMDB or IMDb id, and, for
 * a show a media server matched to something else or to nothing, by its name and year. A doubt
 * counts as a play: it only ever keeps a show off the sheet.
 */
export function playsOf(
  rows: FollowRow[],
  show: { tvdb?: number; tmdb?: number; imdb?: string; title: string; year?: number },
): FollowRow[] {
  const name = foldTitle(show.title);
  return rows.filter((r) => {
    if (show.tvdb && r.tvdb === show.tvdb) return true;
    if (show.tmdb && r.tmdb === show.tmdb) return true;
    if (show.imdb && r.imdb === show.imdb) return true;
    // Known by another TVDB or TMDB id: a different show of the same name.
    if ((show.tvdb && r.tvdb) || (show.tmdb && r.tmdb)) return false;
    return (
      Boolean(name) &&
      foldTitle(r.title) === name &&
      (!show.year || !r.year || Math.abs(show.year - r.year) <= 1)
    );
  });
}

/** "Alex (Seerr)", "Sam (Request line), Alex (Seerr)". */
function requesterWords(texted: string[], asked: Request[]): string | undefined {
  const out: string[] = [];
  for (const name of new Set(texted.map((n) => n.trim()).filter(Boolean)))
    out.push(`${name} (Request line)`);
  for (const name of new Set(asked.map((r) => r.by.trim()).filter(Boolean)))
    out.push(`${name} (Seerr)`);
  return out.length ? out.slice(0, 4).join(", ") : undefined;
}

export class StaleShows {
  private busy = false;
  /** Each running plan reads the media servers once, before its first show. */
  private synced = new Map<string, Promise<string[]>>();

  constructor(
    private readonly handle: DbHandle,
    private readonly deps: StaleShowsDeps,
  ) {}

  private get db() {
    return this.handle.db;
  }
  private now() {
    return this.deps.now?.() ?? Date.now();
  }
  private async state(): Promise<State> {
    return (await getSetting(this.db, "stale_shows")) ?? {};
  }
  private async save(set: Partial<State>): Promise<State> {
    const next = { ...(await this.state()), ...set };
    await setSetting(this.db, "stale_shows", next);
    return next;
  }

  /* ---------- settings and the Kept list ---------- */

  async settings(): Promise<StaleSettings> {
    return staleSettings((await this.state()).settings);
  }

  async setSettings(patch: Partial<StaleSettings>): Promise<StaleSettings> {
    const S = STALE_SHOWS;
    const check = (v: number | undefined, min: number, max: number, what: string) => {
      if (v === undefined) return;
      if (!Number.isInteger(v) || v < min || v > max)
        throw new InvalidRequestError(`${what} is ${min} to ${max}.`);
    };
    check(patch.neverStartedDays, S.minDays, S.maxDays, "Days before a show nobody started");
    check(patch.droppedDays, S.minDays, S.maxDays, "Days since anybody watched");
    check(patch.graceDays, S.minGraceDays, S.maxGraceDays, "Days a new show is left alone");
    check(patch.lowSpacePercent, 0, S.maxLowSpacePercent, "The free space that opens a review");
    const next = staleSettings({ ...(await this.settings()), ...patch });
    await this.save({ settings: next });
    return next;
  }

  /**
   * Keep (never suggested again) or its undo. A show taken off the Kept list goes back to the
   * sheet's own suggestion when the sheet still lists it.
   */
  async setKept(
    show: { showKey: string; title?: string; year?: number },
    keep: boolean,
  ): Promise<StaleKept[]> {
    const st = await this.state();
    const kept = (st.kept ?? []).filter((k) => k.showKey !== show.showKey);
    if (keep)
      kept.unshift({
        showKey: show.showKey,
        title: (show.title ?? "A show").slice(0, 200),
        ...(show.year ? { year: show.year } : {}),
        at: iso(this.now()),
      });
    await this.save({ kept: kept.slice(0, 2000) });
    if (!keep && st.sheetId) {
      const sheet = await this.deps.sheets.get(st.sheetId).catch(() => undefined);
      const item = sheet?.spec.items.find((i) => i.values.showKey === show.showKey);
      if (sheet && item && sheet.selections[item.id] === "keep")
        await this.deps.sheets.select(sheet.id, { [item.id]: null }).catch(() => undefined);
    }
    return kept;
  }

  /* ---------- what the apps say ---------- */

  /** Every show request the request apps hold (GET /api/v1/request, all pages). */
  private async requests(): Promise<Request[]> {
    const out: Request[] = [];
    if (!this.deps.seerrGet) return out;
    const PAGE = 100;
    for (const seerr of (await this.deps.seerrs?.()) ?? [])
      for (let skip = 0; skip < 5000; skip += PAGE) {
        const page = await this.deps.seerrGet<{ results?: Json[] }>(
          seerr.id,
          `/api/v1/request?take=${PAGE}&skip=${skip}&filter=all&sort=added`,
        );
        const list = Array.isArray(page?.results) ? page.results : [];
        for (const r of list) {
          if (r.type !== "tv") continue;
          const media = (r.media ?? {}) as Json;
          const id = positive(r.id);
          if (!id) continue;
          const by = (r.requestedBy ?? {}) as Json;
          const at = Date.parse(String(r.createdAt ?? ""));
          out.push({
            seerr,
            id,
            ...(positive(media.id) ? { mediaId: positive(media.id)! } : {}),
            ...(positive(media.tvdbId) ? { tvdb: positive(media.tvdbId)! } : {}),
            ...(positive(media.tmdbId) ? { tmdb: positive(media.tmdbId)! } : {}),
            by: String(by.displayName ?? by.username ?? by.plexUsername ?? "Someone"),
            at: Number.isFinite(at) ? at : 0,
            seasons: (Array.isArray(r.seasons) ? (r.seasons as Json[]) : [])
              .map((s) => Number(s.seasonNumber))
              .filter((n) => Number.isInteger(n)),
          });
        }
        if (list.length < PAGE) break;
      }
    return out;
  }

  /** Whether every media server was read lately and without trouble; why not otherwise. */
  private async unread(servers: FollowServer[]): Promise<string | undefined> {
    const syncs = await this.db
      .select()
      .from(t.seasonFollowSync)
      .where(
        inArray(
          t.seasonFollowSync.serviceId,
          servers.map((s) => s.id),
        ),
      );
    for (const s of servers) {
      const sync = syncs.find((x) => x.serviceId === s.id);
      const at = sync?.lastSyncAt ? Date.parse(sync.lastSyncAt) : 0;
      if (sync?.error || this.now() - at > SYNC_FRESH_MS)
        return `Hearth has not read ${s.name}'s watch history lately, so it cannot say what nobody is watching.`;
    }
    return undefined;
  }

  /** Every series of every Sonarr with its verdict. Reads only. */
  private async gather(): Promise<Gathered> {
    const none = (blocked: string): Gathered => ({
      blocked,
      notes: [],
      all: new Map(),
      stale: [],
    });
    const sonarrs = await this.deps.sonarrs();
    if (!sonarrs.length) return none("No Sonarr is linked, so there are no shows to look at.");
    const servers = await this.deps.servers();
    if (!servers.length)
      return none(
        "No Plex, Jellyfin or Emby is linked, so Hearth cannot tell what anybody watched.",
      );
    const unread = await this.unread(servers);
    if (unread) return none(unread);

    let requests: Request[];
    try {
      requests = await this.requests();
    } catch (e) {
      return none(`The request app did not answer (${plain(e)}), so nothing was decided.`);
    }
    const texted = (await this.deps.texted?.().catch(() => [])) ?? [];
    const st = await this.state();
    const settings = staleSettings(st.settings);
    const kept = new Set((st.kept ?? []).map((k) => k.showKey));
    const follows = await this.db
      .select()
      .from(t.seasonFollows)
      .where(
        inArray(
          t.seasonFollows.serviceId,
          servers.map((s) => s.id),
        ),
      );
    const cards = await this.db
      .select({ showKey: t.seasonNews.showKey, tvdb: t.seasonNews.tvdb })
      .from(t.seasonNews)
      .where(inArray(t.seasonNews.card, ["waiting", "approved"]));
    const now = this.now();

    const notes: string[] = [];
    const all = new Map<string, Candidate>();
    for (const sonarr of sonarrs) {
      let series: Json[];
      let queued: Set<number>;
      try {
        series = await this.deps.arrGet<Json[]>(sonarr.id, "/api/v3/series");
        const queue = await this.deps.arrGet<{ records?: Json[] }>(
          sonarr.id,
          "/api/v3/queue?page=1&pageSize=1000&includeUnknownSeriesItems=false",
        );
        queued = new Set(
          (Array.isArray(queue?.records) ? queue.records : []).map((q) => Number(q.seriesId)),
        );
      } catch (e) {
        // A Sonarr that does not answer is left out; nothing of its shows is decided.
        notes.push(`${sonarr.name} did not answer (${plain(e)}), so its shows were left out.`);
        continue;
      }
      for (const s of Array.isArray(series) ? series : []) {
        const seriesId = positive(s.id);
        if (!seriesId || typeof s.title !== "string") continue;
        const tvdb = positive(s.tvdbId);
        const tmdb = positive(s.tmdbId);
        const imdb = typeof s.imdbId === "string" && s.imdbId ? s.imdbId : undefined;
        const year = positive(s.year);
        const showKey = tvdb
          ? `tvdb:${tvdb}`
          : tmdb
            ? `tmdb:${tmdb}`
            : `sonarr:${sonarr.id}:${seriesId}`;
        const stats = (s.statistics ?? {}) as Json;
        const listed = (Array.isArray(s.seasons) ? (s.seasons as Json[]) : []).map((x) => {
          const st2 = (x.statistics ?? {}) as Json;
          return {
            number: Number(x.seasonNumber),
            monitored: x.monitored === true,
            bytes: Number(st2.sizeOnDisk) || 0,
            files: Number(st2.episodeFileCount) || 0,
          };
        });
        const added = Date.parse(String(s.added ?? ""));
        // Sonarr writes year 1 for a show it was never told the date of.
        const addedAt = Number.isFinite(added) && added > Date.UTC(1990, 0, 1) ? added : undefined;
        const asked = requests.filter(
          (r) => (tvdb && r.tvdb === tvdb) || (tmdb && r.tmdb === tmdb),
        );
        const askedTmdb = tmdb ?? asked.map((r) => r.tmdb).find(positive);
        const texts = askedTmdb ? texted.filter((x) => x.tmdbId === askedTmdb) : [];
        const asks = [...asked.map((r) => r.at), ...texts.map((x) => Date.parse(x.at))].filter(
          (n) => Number.isFinite(n) && n > 0,
        );
        const requester = requesterWords(
          texts.map((x) => x.by),
          asked,
        );
        const seasons = listed
          .filter((x) => x.number >= 1 && (x.bytes > 0 || x.files > 0))
          .map((x) => ({ number: x.number, bytes: x.bytes }));
        const downloading = queued.has(seriesId);
        const verdict = staleShow({
          now,
          settings,
          ...(addedAt !== undefined ? { addedAt } : {}),
          requested: asked.length > 0 || texts.length > 0,
          ...(asks.length ? { requestedAt: Math.max(...asks) } : {}),
          bytes: Number(stats.sizeOnDisk) || 0,
          seasons,
          kept: kept.has(showKey),
          downloading,
          seasonCard: cards.some((c) => c.showKey === showKey || (tvdb && c.tvdb === tvdb)),
          plays: playsOf(follows, {
            ...(tvdb ? { tvdb } : {}),
            ...(tmdb ? { tmdb } : {}),
            ...(imdb ? { imdb } : {}),
            title: s.title,
            ...(year ? { year } : {}),
          }).map(playOf),
        });
        const poster = posterOf(s) ?? texts.map((x) => x.poster).find(Boolean);
        const id = `${ITEM}${sonarr.id}:${seriesId}`;
        all.set(id, {
          id,
          sonarr,
          seriesId,
          title: s.title,
          ...(year ? { year } : {}),
          showKey,
          ...(tvdb ? { tvdb } : {}),
          ...(askedTmdb ? { tmdb: askedTmdb } : {}),
          monitored: s.monitored === true,
          ticked: listed.filter((x) => x.monitored).map((x) => x.number),
          bytes: Number(stats.sizeOnDisk) || 0,
          seasons,
          ...(addedAt !== undefined ? { addedAt } : {}),
          requests: asked,
          ...(requester ? { requester } : {}),
          ...(poster ? { poster } : {}),
          downloading,
          verdict,
        });
      }
    }
    // No Sonarr answered at all: nothing was looked at, so nothing is concluded.
    if (!all.size && notes.length) return none(notes.join(" "));
    const reclaim = (c: Candidate) =>
      staleReclaim(c.verdict.action, { bytes: c.bytes, unreachedBytes: c.verdict.unreachedBytes });
    const stale = [...all.values()]
      .filter((c) => c.verdict.stale)
      .sort((a, b) => reclaim(b) - reclaim(a) || a.title.localeCompare(b.title));
    return { notes, all, stale };
  }

  /** TMDB's poster for a show the sheet lists, through the request app, when Sonarr has none. */
  private async posters(rows: Candidate[]): Promise<void> {
    if (!this.deps.seerrGet) return;
    for (const c of rows) {
      if (c.poster || !c.tmdb) continue;
      const seerr = c.requests[0]?.seerr ?? (await this.deps.seerrs?.().catch(() => []))?.[0];
      if (!seerr) return;
      const title = await this.deps
        .seerrGet<{ posterPath?: string }>(seerr.id, `/api/v1/tv/${c.tmdb}`)
        .catch(() => undefined);
      const file = typeof title?.posterPath === "string" ? title.posterPath : "";
      if (/^\/[\w-]+\.(jpg|jpeg|png|webp)$/i.test(file)) c.poster = file;
    }
  }

  /* ---------- the sheet ---------- */

  private item(c: Candidate): WorkspaceItem {
    const v = c.verdict;
    return {
      id: c.id,
      values: {
        title: c.title,
        year: c.year ?? null,
        requester: c.requester ?? null,
        added: c.addedAt !== undefined ? iso(c.addedAt) : null,
        lastWatched: v.lastPlayedAt !== undefined ? iso(v.lastPlayedAt) : null,
        accounts: v.accounts,
        episodes: v.episodesWatched,
        bytes: c.bytes,
        unreachedBytes: v.unreachedBytes,
        unreached: v.unreached.join(","),
        reason: v.reason ?? null,
        // What the plan and the check before each step go by.
        showKey: c.showKey,
        sonarr: c.sonarr.id,
        sonarrName: c.sonarr.name,
        seriesId: c.seriesId,
        tvdb: c.tvdb ?? null,
        tmdb: c.tmdb ?? null,
        poster: c.poster ?? null,
        lastPlayed: v.lastPlayedAt ?? 0,
      },
    };
  }

  private spec(rows: Candidate[], more: number, low: LowDrive[]): WorkspaceSpec {
    const total = rows.reduce(
      (n, c) =>
        n +
        staleReclaim(c.verdict.action, {
          bytes: c.bytes,
          unreachedBytes: c.verdict.unreachedBytes,
        }),
      0,
    );
    const why = low.length
      ? ` Opened because ${low.map((d) => `${d.label} is down to ${d.freePercent}% free`).join(" and ")}.`
      : "";
    return {
      title: "Shows nobody is watching",
      description:
        `${showsWord(rows.length)} nobody is watching, about ${gbWords(total)} to get back. Untick a show to keep it: Hearth remembers, and will not suggest it again. Choose what goes for the rest, then approve one plan. Nothing is removed before that.${why}${more ? ` ${showsWord(more)} more will be on the next sheet.` : ""}`.slice(
          0,
          1000,
        ),
      columns: [
        { key: "title", label: "Show" },
        { key: "requester", label: "Requested by" },
        { key: "added", label: "Added" },
        { key: "lastWatched", label: "Last watched" },
        { key: "accounts", label: "Accounts that watched", kind: "number" },
        { key: "episodes", label: "Episodes watched", kind: "number" },
        { key: "bytes", label: "On disk", kind: "bytes" },
        { key: "unreachedBytes", label: "In seasons nobody reached", kind: "bytes" },
      ],
      choices: [
        { value: "whole", label: STALE_ACTION_WORDS.whole, tone: "warn", acts: true },
        { value: "seasons", label: STALE_ACTION_WORDS.seasons, tone: "warn", acts: true },
        { value: "files", label: STALE_ACTION_WORDS.files, tone: "warn", acts: true },
        { value: "keep", label: STALE_ACTION_WORDS.keep, tone: "good" },
      ],
      items: rows.map((c) => this.item(c)),
      suggested: Object.fromEntries(rows.map((c) => [c.id, c.verdict.action ?? "whole"])),
      submitLabel: "Review the plan",
      layout: { kind: "stale-shows" },
    };
  }

  /**
   * The sheet Hearth made last, while it is still the one to go through: no plan made from it
   * yet (`fresh`: a later look may fill it again), or its plan still waits or runs (`busy`).
   * Once its plan has ended it is a record, and the next look makes a new sheet.
   */
  private async openSheet(
    id: string | undefined,
  ): Promise<{ sheet: WorkspaceView; fresh: boolean; busy: boolean } | undefined> {
    if (!id) return undefined;
    const sheet = await this.deps.sheets.get(id).catch(() => undefined);
    if (!sheet || sheet.spec.layout?.kind !== "stale-shows") return undefined;
    const plans = sheet.plans ?? [];
    const busy = plans.some((p) => p.status === "awaiting-approval" || p.status === "running");
    if (plans.length && !busy) return undefined;
    return { sheet, fresh: !plans.length, busy };
  }

  /**
   * A look: every show decided again, and ONE sheet in the Forge holding the stale ones (the
   * sheet from an earlier look is filled again while no plan was made from it). Nothing on any
   * app changes. `fresh`: read the media servers first (the owner pressed Look now).
   */
  async look(opts: { low?: LowDrive[]; fresh?: boolean } = {}): Promise<{
    workspaceId?: string;
    shows: number;
    bytes: number;
    result: string;
    /** No look was made (a server unread, an app silent, a plan still waiting): tried later. */
    blocked?: boolean;
  }> {
    if (this.busy) {
      const st = await this.state();
      return {
        ...(st.sheetId ? { workspaceId: st.sheetId } : {}),
        shows: 0,
        bytes: 0,
        result: "Hearth is looking already.",
        blocked: true,
      };
    }
    this.busy = true;
    try {
      const at = iso(this.now());
      const st = await this.state();
      const open = await this.openSheet(st.sheetId);
      // One review at a time: a list whose plan still waits for the owner is left as it is.
      if (open?.busy) {
        const result =
          "The list in the Forge has a plan waiting for you. Hearth looks again once that is settled.";
        await this.save({ triedAt: at });
        return {
          workspaceId: open.sheet.id,
          shows: open.sheet.spec.items.length,
          bytes: 0,
          result,
          blocked: true,
        };
      }
      if (opts.fresh) await this.deps.sync?.().catch(() => []);
      const g = await this.gather();
      if (g.blocked) {
        await this.save({ triedAt: at, lastResult: g.blocked });
        return { shows: 0, bytes: 0, result: g.blocked, blocked: true };
      }
      const rows = g.stale.slice(0, STALE_SHOWS.maxShows);
      const more = g.stale.length - rows.length;
      const had = open?.sheet;
      const tail = g.notes.length ? ` ${g.notes.join(" ")}` : "";
      if (!rows.length) {
        // Nothing to go through any more: an untouched sheet from before is taken away.
        if (had && had.kind === "temporary")
          await this.deps.sheets.remove(had.id).catch(() => undefined);
        const result = `Nothing stale: every show is being watched, was added lately, or is one you kept.${tail}`;
        await this.save({ lastLookAt: at, lastResult: result, sheetId: undefined });
        return { shows: 0, bytes: 0, result };
      }
      await this.posters(rows);
      const spec = this.spec(rows, more, opts.low ?? []);
      const sheet = had
        ? await this.deps.sheets.rewrite(had.id, spec)
        : await this.deps.sheets.create(spec);
      const bytes = rows.reduce(
        (n, c) =>
          n +
          staleReclaim(c.verdict.action, {
            bytes: c.bytes,
            unreachedBytes: c.verdict.unreachedBytes,
          }),
        0,
      );
      const result = `${showsWord(g.stale.length)} nobody is watching, about ${gbWords(bytes)} to get back. The list is in the Forge.${tail}`;
      await this.save({ lastLookAt: at, lastResult: result, sheetId: sheet.id });
      return { workspaceId: sheet.id, shows: rows.length, bytes, result };
    } finally {
      this.busy = false;
    }
  }

  /**
   * The timer's work: the weekly look, and a look when a watched drive drops below the owner's
   * free-space line (two low readings in a row, once each time it drops). Returns what it did.
   */
  async tick(): Promise<string | undefined> {
    const st = await this.state();
    const settings = staleSettings(st.settings);
    const now = this.now();
    const drives = (await this.deps.drives?.().catch(() => [])) ?? [];
    const trigger = lowSpaceTrigger(st.low, lowDrives(drives, settings.lowSpacePercent));
    const last = st.lastLookAt ? Date.parse(st.lastLookAt) : 0;
    const tried = st.triedAt ? Date.parse(st.triedAt) : 0;
    const canTry = now - tried >= RETRY_MS;
    const weekly = now - last >= STALE_SHOWS.everyDays * DAY && canTry;
    const low = canTry ? trigger.fire : [];
    // A low drive's review is spent only once a look was really made for it.
    const unspent = (mounts: LowDrive[]) => {
      const memory = { ...trigger.memory };
      for (const d of mounts) memory[d.mount] = { looks: 2, fired: false };
      return memory;
    };
    const remember = async (memory: typeof trigger.memory) => {
      if (JSON.stringify(memory) !== JSON.stringify((await this.state()).low ?? {}))
        await this.save({ low: memory });
    };
    if (!low.length && !weekly) {
      await remember(unspent(trigger.fire));
      return undefined;
    }
    const out = await this.look(low.length ? { low } : {});
    await remember(out.blocked ? unspent(trigger.fire) : trigger.memory);
    return out.result;
  }

  /** The Stale shows part of the Season followers card. No account's name is in it. */
  async view(): Promise<StaleShowsView> {
    const st = await this.state();
    const settings = staleSettings(st.settings);
    const sheet = (await this.openSheet(st.sheetId))?.sheet;
    const drives = (await this.deps.drives?.().catch(() => [])) ?? [];
    let bytes = 0;
    if (sheet)
      for (const i of sheet.spec.items)
        bytes += staleReclaim(
          (sheet.selections[i.id] ?? sheet.spec.suggested?.[i.id]) as StaleChoice | undefined,
          {
            bytes: Number(i.values.bytes) || 0,
            unreachedBytes: Number(i.values.unreachedBytes) || 0,
          },
        );
    return {
      settings,
      kept: st.kept ?? [],
      ...(st.lastLookAt ? { lastLookAt: st.lastLookAt } : {}),
      ...(st.lastResult ? { lastResult: st.lastResult } : {}),
      ...(sheet ? { sheet: { workspaceId: sheet.id, shows: sheet.spec.items.length, bytes } } : {}),
      sonarr: (await this.deps.sonarrs().catch(() => [])).length > 0,
      low: lowDrives(drives, settings.lowSpacePercent),
    };
  }

  /**
   * The owner's choice for one show on the sheet. Keep is remembered at once (the show is never
   * suggested again until it is taken off the Kept list); choosing an action again undoes it.
   */
  async choose(workspaceId: string, itemId: string, choice: StaleChoice): Promise<WorkspaceView> {
    const sheet = await this.deps.sheets.get(workspaceId);
    if (sheet.spec.layout?.kind !== "stale-shows")
      throw new InvalidRequestError("That is not the sheet of shows nobody is watching.");
    const item = sheet.spec.items.find((i) => i.id === itemId);
    if (!item) throw new InvalidRequestError("That show is not on the sheet any more.");
    if (!["whole", "seasons", "files", "keep"].includes(choice))
      throw new InvalidRequestError("Choose whole, seasons, files or keep.");
    if (choice === "seasons" && !String(item.values.unreached ?? ""))
      throw new InvalidRequestError(
        `Every season of ${String(item.values.title)} on disk was started by someone, so there is no season nobody reached.`,
      );
    const view = await this.deps.sheets.select(workspaceId, { [itemId]: choice });
    const showKey = String(item.values.showKey ?? "");
    if (showKey) {
      const st = await this.state();
      const kept = (st.kept ?? []).filter((k) => k.showKey !== showKey);
      const year = positive(item.values.year);
      if (choice === "keep")
        kept.unshift({
          showKey,
          title: String(item.values.title ?? "A show"),
          ...(year ? { year } : {}),
          at: iso(this.now()),
        });
      if (choice === "keep" || kept.length !== (st.kept ?? []).length)
        await this.save({ kept: kept.slice(0, 2000) });
    }
    return view;
  }

  /* ---------- the plan ---------- */

  /** The steps that carry out one show's action, in order, and what they do in a line. */
  private steps(
    c: Candidate,
    action: StaleAction,
    seasons: number[],
  ): { steps: JobStepInput[]; line: string } {
    const steps: JobStepInput[] = [];
    const sonarr = c.sonarr.id;
    // The request app is cleared last: only once the files are really gone.
    const clearTitle = () => {
      const seen = new Set<string>();
      for (const r of [...c.requests].sort((a, b) => b.at - a.at)) {
        const key = `${r.seerr.id}:${r.mediaId ?? `r${r.id}`}`;
        if (seen.has(key)) continue;
        seen.add(key);
        steps.push({
          kind: "app-seerr-remove",
          serviceId: r.seerr.id,
          params: { requestId: r.id, clear: r.mediaId ? "title" : "request" },
        });
      }
    };
    if (action === "whole") {
      steps.push({
        kind: "app-arr-delete",
        serviceId: sonarr,
        params: { resource: "series", id: c.seriesId, deleteFiles: true },
      });
      clearTitle();
      return {
        steps,
        line: `${c.title}: removed from ${c.sonarr.name} with its files (${gbWords(c.bytes)}).`,
      };
    }
    if (action === "files") {
      if (c.monitored)
        steps.push({
          kind: "app-sonarr-set-monitored",
          serviceId: sonarr,
          params: { seriesId: c.seriesId, monitored: false },
        });
      steps.push({
        kind: "app-sonarr-delete-file",
        serviceId: sonarr,
        params: { seriesId: c.seriesId, seasons: "all" },
      });
      clearTitle();
      return {
        steps,
        line: `${c.title}: its files deleted (${gbWords(c.bytes)}); it stays listed in ${c.sonarr.name}, not monitored.`,
      };
    }
    if (seasons.some((n) => c.ticked.includes(n)))
      steps.push({
        kind: "app-arr-edit",
        serviceId: sonarr,
        params: {
          resource: "series",
          id: c.seriesId,
          changes: JSON.stringify({
            monitoredSeasons: c.ticked.filter((n) => !seasons.includes(n)),
          }),
        },
      });
    steps.push({
      kind: "app-sonarr-delete-file",
      serviceId: sonarr,
      params: { seriesId: c.seriesId, seasons: seasons.join(",") },
    });
    // A request that asked only for seasons now gone can be made again.
    for (const r of c.requests)
      if (r.seasons.length && r.seasons.every((n) => seasons.includes(n)))
        steps.push({
          kind: "app-seerr-remove",
          serviceId: r.seerr.id,
          params: { requestId: r.id, clear: "request" },
        });
    const bytes = c.seasons
      .filter((s) => seasons.includes(s.number))
      .reduce((n, s) => n + s.bytes, 0);
    return {
      steps,
      line: `${c.title}: ${seasonList(seasons).toLowerCase()} deleted (${gbWords(bytes)}) and no longer monitored; the rest stays.`,
    };
  }

  /**
   * Approve on the sheet: ONE plan for every ticked show, the owner's own, so it always waits
   * for their OK like any plan. The media servers are read first and every show is decided
   * again: one that is no longer stale is left out, and the answer says why.
   */
  async approve(workspaceId: string): Promise<StaleApproveResult> {
    const sheet = await this.deps.sheets.get(workspaceId);
    if (sheet.spec.layout?.kind !== "stale-shows")
      throw new InvalidRequestError("That is not the sheet of shows nobody is watching.");
    const choiceOf = (i: WorkspaceItem) =>
      (sheet.selections[i.id] ?? sheet.spec.suggested?.[i.id]) as StaleChoice | undefined;
    const acting = sheet.spec.items.filter((i) => {
      const c = choiceOf(i);
      return c === "whole" || c === "seasons" || c === "files";
    });
    if (!acting.length)
      throw new InvalidRequestError(
        "Every show here is unticked, so there is nothing to remove. They are all on your Kept list.",
      );
    if (sheet.plans?.some((p) => p.status === "running"))
      throw new InvalidRequestError(
        "The plan made from this list is running now. Wait for it to finish, then look again.",
      );
    const failed = (await this.deps.sync?.()) ?? [];
    if (failed.length)
      throw new InvalidRequestError(
        `Hearth could not read ${failed.join(" and ")} just now, so it cannot be sure nobody watched these since. Try again in a moment.`,
      );
    const g = await this.gather();
    if (g.blocked) throw new InvalidRequestError(g.blocked);

    const left: string[] = [];
    const summary: string[] = [];
    const steps: JobStepInput[] = [];
    const itemIds: string[] = [];
    const planned = new Map<string, Candidate>();
    let bytes = 0;
    for (const item of acting) {
      const title = String(item.values.title ?? "A show");
      const c = g.all.get(item.id);
      if (!c) {
        left.push(`${title}: it is no longer in Sonarr.`);
        continue;
      }
      if (!c.verdict.stale) {
        left.push(`${title}: left alone, because ${WHY[c.verdict.why ?? "watching"]}.`);
        continue;
      }
      const action = choiceOf(item) as StaleAction;
      // Only seasons the owner saw as unreached, and that still are.
      const shown = String(item.values.unreached ?? "")
        .split(",")
        .filter(Boolean)
        .map(Number);
      const seasons = c.verdict.unreached.filter((n) => shown.includes(n));
      if (action === "seasons" && !seasons.length) {
        left.push(`${title}: left alone, because every season on disk was started by someone.`);
        continue;
      }
      const made = this.steps(c, action, seasons);
      if (steps.length + made.steps.length > MAX_WORKSPACE_PLAN_STEPS) {
        left.push(
          `${title}: one plan holds ${MAX_WORKSPACE_PLAN_STEPS} steps. Approve this one, then the rest.`,
        );
        continue;
      }
      steps.push(...made.steps);
      for (let i = 0; i < made.steps.length; i++) itemIds.push(item.id);
      summary.push(made.line);
      planned.set(item.id, c);
      bytes += staleReclaim(action, {
        bytes: c.bytes,
        unreachedBytes: c.seasons
          .filter((s) => seasons.includes(s.number))
          .reduce((n, s) => n + s.bytes, 0),
      });
    }
    if (!steps.length) return { summary, left };

    // The owner's choices as they are now, frozen: the plan is made from exactly these.
    const submitted = await this.deps.sheets.submit(workspaceId);
    const snapshotId = submitted.submission?.snapshotId;
    if (!snapshotId) throw new InvalidRequestError("The sheet's choices could not be saved.");
    const n = planned.size;
    const keptCount = sheet.spec.items.length - acting.length;
    const job = await this.deps.jobs.create({
      title: `Remove ${showsWord(n)} nobody is watching (${gbWords(bytes)})`,
      reason:
        `You went through the shows nobody is watching in the Forge: ${n} to remove${keptCount ? `, ${keptCount} kept` : ""}. About ${gbWords(bytes)} comes back.`.slice(
          0,
          400,
        ),
      impact:
        "Each show is checked again just before it goes: one that was watched since, or is downloading now, is skipped. Deleted files go to Sonarr's recycle bin if it has one, otherwise they are gone for good. If you decline, nothing changes.",
      steps,
      requestedBy: "you",
      workspace: {
        workspaceId,
        snapshotId,
        itemIds,
        // Each step must act on its own show: the series (or its request) the row names.
        bind: (p, i) => {
          const c = planned.get(itemIds[i]!)!;
          const params = p.params ?? {};
          const series = Number(params.seriesId ?? params.id);
          const request = Number(params.requestId);
          return series === c.seriesId || c.requests.some((r) => r.id === request)
            ? undefined
            : `"${p.label}" does not act on ${c.title}.`;
        },
      },
    });
    // An earlier plan from this sheet that still waits is replaced by this one.
    if (this.deps.jobs.supersede) {
      const older = await this.db
        .select({ id: t.jobs.id })
        .from(t.jobs)
        .where(and(eq(t.jobs.workspaceId, workspaceId), eq(t.jobs.status, "awaiting-approval")));
      for (const o of older) if (o.id !== job.id) await this.deps.jobs.supersede(o.id, job.id);
    }
    return { jobId: job.id, summary, left };
  }

  /**
   * Just before a step of the plan runs: is its show still stale? Watched since the sheet was
   * made, downloading now, kept, or with a new season waiting: a reason to skip it comes back
   * in plain words and nothing is done to it. Nothing: go ahead.
   */
  async check(
    job: { id: string; snapshotId: string },
    step: { itemId: string },
  ): Promise<string | undefined> {
    if (!step.itemId.startsWith(ITEM)) return undefined;
    const snap = await this.db
      .select({ items: t.workspaceSnapshots.items })
      .from(t.workspaceSnapshots)
      .where(eq(t.workspaceSnapshots.id, job.snapshotId))
      .get();
    const item = (snap?.items as WorkspaceItem[] | undefined)?.find((i) => i.id === step.itemId);
    if (!item) return "The sheet this plan was made from could not be found.";
    const v = item.values;
    const showKey = String(v.showKey ?? "");
    const st = await this.state();
    if ((st.kept ?? []).some((k) => k.showKey === showKey)) return "You marked it Keep.";

    // The media servers are read once for the plan, before its first show.
    let sync = this.synced.get(job.id);
    if (!sync) {
      sync = (this.deps.sync?.() ?? Promise.resolve([])).catch((e: unknown) => [plain(e)]);
      this.synced.set(job.id, sync);
      if (this.synced.size > 20) this.synced.delete(this.synced.keys().next().value!);
    }
    const unread = await sync;
    if (unread.length)
      return `Hearth could not read ${unread.join(" and ")} just now, so it cannot be sure nobody watched it since.`;

    const tvdb = positive(v.tvdb);
    const tmdb = positive(v.tmdb);
    const year = positive(v.year);
    const servers = (await this.deps.servers()).map((s) => s.id);
    const follows = servers.length
      ? await this.db
          .select()
          .from(t.seasonFollows)
          .where(inArray(t.seasonFollows.serviceId, servers))
      : [];
    const plays = playsOf(follows, {
      ...(tvdb ? { tvdb } : {}),
      ...(tmdb ? { tmdb } : {}),
      title: String(v.title ?? ""),
      ...(year ? { year } : {}),
    });
    const seen = Number(v.lastPlayed) || 0;
    if (plays.some((r) => r.state === "watching" || Date.parse(r.lastPlayedAt) > seen))
      return "It was watched since the sheet was made.";
    const cards = await this.db
      .select({ showKey: t.seasonNews.showKey, tvdb: t.seasonNews.tvdb })
      .from(t.seasonNews)
      .where(inArray(t.seasonNews.card, ["waiting", "approved"]));
    if (cards.some((c) => c.showKey === showKey || (tvdb && c.tvdb === tvdb)))
      return "A new season of it is waiting for your OK or was approved.";

    const sonarr = String(v.sonarr ?? "");
    const seriesId = Number(v.seriesId);
    try {
      const queue = await this.deps.arrGet<{ records?: Json[] }>(
        sonarr,
        "/api/v3/queue?page=1&pageSize=1000&includeUnknownSeriesItems=false",
      );
      if ((queue?.records ?? []).some((q) => Number(q.seriesId) === seriesId))
        return "It is downloading now.";
    } catch (e) {
      return `${String(v.sonarrName ?? "Sonarr")} did not answer (${plain(e)}), so Hearth could not see whether it is downloading.`;
    }
    return undefined;
  }

  /** Browser tests start from nothing: no settings, no Kept list, no sheet. */
  async forgetForTests(): Promise<void> {
    const st = await this.state();
    if (st.sheetId) await this.deps.sheets.remove(st.sheetId).catch(() => undefined);
    await setSetting(this.db, "stale_shows", {});
    this.synced.clear();
  }
}
