import { eq } from "drizzle-orm";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";

/**
 * "Titles grabbed" (owner 12-28: "notifications when titles are grabbed or notified when they
 * are in the library"): when a movie or show someone asked for starts downloading, the owner
 * hears "Downloading: Harbor Lights (2019) for Mary". Arrivals have their own notice already.
 *
 * It reads what Radarr and Sonarr are downloading right now (their queues) and tells the owner
 * about a download it has not seen before, when the title is one someone asked for (a Request
 * line text, or a request in Seerr) that has not arrived yet. Reads only; nothing is changed.
 *
 * No false alarms, and no repeats:
 * - What was already downloading when the watch first saw an app is never announced.
 * - A download is announced once, by the download's own id, however often it is seen.
 * - Many downloads of one title at once (a season, episode by episode) are one notice, and the
 *   same title is not announced again for a while (a retry of a failed download, the next
 *   episode of the same season).
 * - A title nobody asked for, and an app that did not answer, say nothing.
 * - While nobody gets these notices, the apps are not read at all; when someone turns them on,
 *   the watch starts over, so what is downloading at that moment is not announced either.
 */

/** One download in a Radarr's or Sonarr's queue. */
export interface QueuedDownload {
  /** The download's own id in the download client: one per grab, shared by a season pack. */
  downloadId: string;
  mediaType: "movie" | "tv";
  tmdbId?: number;
  tvdbId?: number;
  title: string;
  year?: number;
  season?: number;
}

/** What one Radarr or Sonarr is downloading now. Apps that did not answer are left out. */
export interface AppQueue {
  serviceId: string;
  downloads: QueuedDownload[];
}

/** A title someone asked for that has not arrived yet. */
export interface OpenRequest {
  mediaType: "movie" | "tv";
  tmdbId?: number;
  tvdbId?: number;
  title?: string;
  year?: number;
  /** Who asked, as the owner knows them. */
  who?: string;
}

export interface GrabWatchDeps {
  handle: DbHandle;
  /** Whether anyone gets these notices now. Not given: always. */
  wanted?: () => Promise<boolean>;
  queues: () => Promise<AppQueue[]>;
  /** In order of preference: the first request that matches a title names who asked. */
  requests: () => Promise<OpenRequest[]>;
  /** Tells the owner (notify/notifier.ts announceGrab); true when anyone was told. */
  announce: (grab: { key: string; title: string; who?: string }) => Promise<boolean>;
  now?: () => Date;
}

/** A movie is not announced again within this long (a retry after a failed download). */
export const MOVIE_REPEAT_MS = 12 * 60 * 60_000;
/** A season of a show is announced once in this long, not once per episode. */
export const SEASON_REPEAT_MS = 30 * 24 * 60 * 60_000;
/** A download no longer in any queue is forgotten after this long. */
const SEEN_KEEP_MS = 7 * 24 * 60 * 60_000;

interface State {
  /** Apps whose queue has been seen once (what was in it then is never announced). */
  apps: string[];
  /** Downloads seen: "service:downloadId" to when it was last in the queue. */
  seen: Record<string, string>;
  /** Titles announced: a title's key to when. */
  told: Record<string, string>;
}

const KEY = "grab_watch";

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Whether a request is for this download's title: by its ids, else by name and year. */
export function sameTitle(r: OpenRequest, d: QueuedDownload): boolean {
  if (r.mediaType !== d.mediaType) return false;
  if (r.tmdbId && d.tmdbId) return r.tmdbId === d.tmdbId;
  if (r.tvdbId && d.tvdbId) return r.tvdbId === d.tvdbId;
  if (!r.title || words(r.title) !== words(d.title)) return false;
  // A name alone is not enough: two different titles share one often.
  return Boolean(r.year && d.year && Math.abs(r.year - d.year) <= 1);
}

export class GrabWatch {
  private readonly now: () => Date;
  private running: Promise<number> | undefined;

  constructor(private readonly deps: GrabWatchDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private get db() {
    return this.deps.handle.db;
  }

  private async load(): Promise<State> {
    const row = await this.db.select().from(t.settings).where(eq(t.settings.key, KEY)).get();
    const v = (row?.value ?? {}) as Partial<State>;
    return { apps: v.apps ?? [], seen: v.seen ?? {}, told: v.told ?? {} };
  }

  private async save(value: State) {
    await this.db
      .insert(t.settings)
      .values({ key: KEY, value })
      .onConflictDoUpdate({ target: t.settings.key, set: { value } });
  }

  /** One look at the queues; looks never overlap. Returns how many titles were announced. */
  tick(): Promise<number> {
    this.running ??= this.look().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async look(): Promise<number> {
    if (this.deps.wanted && !(await this.deps.wanted())) {
      const was = await this.load();
      if (was.apps.length) await this.save({ apps: [], seen: {}, told: was.told });
      return 0;
    }
    const queues = await this.deps.queues();
    if (!queues.length) return 0;
    const state = await this.load();
    const at = this.now().toISOString();
    const nowMs = this.now().getTime();

    const fresh: { key: string; d: QueuedDownload }[] = [];
    for (const q of queues) {
      const known = state.apps.includes(q.serviceId);
      for (const d of q.downloads) {
        if (!d.downloadId) continue;
        const key = `${q.serviceId}:${d.downloadId}`;
        // The first look at an app: what it was already downloading is not news.
        if (known && !state.seen[key]) fresh.push({ key, d });
        state.seen[key] = at;
      }
      if (!known) state.apps.push(q.serviceId);
    }

    let announced = 0;
    if (fresh.length) {
      // Who asked. When that cannot be read, nothing is announced now and nothing is marked
      // seen, so the next look tries again.
      let requests: OpenRequest[];
      try {
        requests = await this.deps.requests();
      } catch {
        return 0;
      }
      // One notice per title, however many of its downloads started at once.
      const titles = new Map<string, { d: QueuedDownload; seasons: Set<number>; keys: string[] }>();
      for (const f of fresh) {
        const id = f.d.tmdbId ?? f.d.tvdbId ?? `${words(f.d.title)}:${f.d.year ?? ""}`;
        const titleKey = `${f.d.mediaType}:${id}`;
        const g = titles.get(titleKey) ?? { d: f.d, seasons: new Set<number>(), keys: [] };
        if (f.d.season !== undefined) g.seasons.add(f.d.season);
        g.keys.push(f.key);
        titles.set(titleKey, g);
      }
      for (const [titleKey, g] of titles) {
        const request = requests.find((r) => sameTitle(r, g.d));
        if (!request) continue;
        const season = g.seasons.size === 1 ? [...g.seasons][0] : undefined;
        const toldKey =
          g.d.mediaType === "tv" ? `${titleKey}:s${[...g.seasons].sort().join("+")}` : titleKey;
        const last = state.told[toldKey];
        const repeat = g.d.mediaType === "tv" ? SEASON_REPEAT_MS : MOVIE_REPEAT_MS;
        if (last && nowMs - Date.parse(last) < repeat) continue;
        state.told[toldKey] = at;
        const name = `${g.d.title}${g.d.year ? ` (${g.d.year})` : ""}${
          season !== undefined && season > 0 ? `, season ${season}` : ""
        }`;
        await this.deps.announce({
          key: `${toldKey}:${g.keys[0]}`,
          title: name,
          ...(request.who ? { who: request.who } : {}),
        });
        announced += 1;
      }
    }

    for (const [key, when] of Object.entries(state.seen))
      if (nowMs - Date.parse(when) > SEEN_KEEP_MS) delete state.seen[key];
    for (const [key, when] of Object.entries(state.told))
      if (nowMs - Date.parse(when) > SEASON_REPEAT_MS) delete state.told[key];
    await this.save(state);
    return announced;
  }
}
