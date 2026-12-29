import type { ShowIds } from "@dragon-control/core";

/**
 * Season following (docs/design/SEASON_FOLLOWING.md): reading which episodes each account on a
 * media server has watched, and what a show's seasons hold. Reads only, and only what is new
 * since the last read.
 *
 * - Plex: the server's own history (GET /status/sessions/history/all), which lists a play once it
 *   counts as watched, for every account: the owner (account 1), Plex Home's managed users and
 *   shared friends alike. Names come from GET /accounts.
 * - Jellyfin and Emby: each user's played episodes (GET /Users, then GET /Items with
 *   Filters=IsPlayed), newest first, administrators included. Neither keeps a server-wide history.
 *
 * Nothing here is logged: a play is somebody's viewing.
 */

export type Get = <T>(path: string) => Promise<T>;

/** Where the last read stopped (the season_follow_sync row's cursor). */
export interface SeasonCursor {
  /** Plex: the newest play's viewedAt already read (seconds). */
  plex?: number;
  /** Jellyfin and Emby: each user's newest played date already read (ms). */
  users?: Record<string, number>;
  /** Jellyfin and Emby: when every user's played episodes were last read in full (ms). */
  fullAt?: number;
}

export interface SeasonPlay {
  accountId: string;
  /** The server's own id for the show (Plex's rating key, Jellyfin's SeriesId). */
  serverShowId: string;
  /** The show's name as the play gives it, for a show that has since left the library. */
  showTitle?: string;
  season: number;
  episode: number;
  /** When it was played (ms). Missing when the server keeps no date (marked played by hand). */
  at?: number;
}

export interface HistoryRead {
  plays: SeasonPlay[];
  /** Account id to its name on the server. */
  accounts: Map<string, string>;
  cursor: SeasonCursor;
}

export interface SeasonShow {
  title: string;
  year?: number;
  ids: ShowIds;
  /** Season number to the episode numbers the server has a file for. */
  episodes: Map<number, number[]>;
}

/** A read the server answered "not there" to: the show has left the library. */
const gone = (e: unknown) => e instanceof Error && /answered 404\b/.test(e.message);

const whole = (n: unknown) => {
  const v = typeof n === "string" && n.trim() !== "" ? Number(n) : n;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;
};
const positive = (n: unknown) => {
  const v = whole(n);
  return v !== undefined && v > 0 ? v : undefined;
};

/* ---------------------------------------------------------------------- */
/* Plex                                                                    */
/* ---------------------------------------------------------------------- */

/** A row of Plex's history, as GET /status/sessions/history/all lists it. */
export interface PlexHistoryRow {
  historyKey?: string;
  /** Missing for a title that has since been deleted from the library. */
  ratingKey?: string;
  key?: string;
  parentKey?: string;
  /** "/library/metadata/<the show's rating key>". */
  grandparentKey?: string;
  /** Not in history rows on the servers checked; read when a server does send it. */
  grandparentRatingKey?: string;
  librarySectionID?: string | number;
  type?: string;
  title?: string;
  grandparentTitle?: string;
  /** The episode's number, and its season's. */
  index?: number;
  parentIndex?: number;
  originallyAvailableAt?: string;
  /** Seconds. */
  viewedAt?: number;
  accountID?: number;
  deviceID?: number;
}

/** The play an episode's history row stands for; nothing for films, clips and deleted titles. */
export function plexPlayOf(row: PlexHistoryRow): SeasonPlay | undefined {
  if (row.type !== "episode") return undefined;
  const showId =
    /^\/library\/metadata\/(\d+)$/.exec(row.grandparentKey ?? "")?.[1] ??
    (/^\d+$/.test(String(row.grandparentRatingKey ?? "")) ? String(row.grandparentRatingKey) : "");
  const season = whole(row.parentIndex);
  const episode = whole(row.index);
  const at = positive(row.viewedAt);
  // Every account counts, the owner's (1) included; only a play no account can be put to is left.
  const account = whole(row.accountID);
  if (!showId || season === undefined || episode === undefined || !at || account === undefined)
    return undefined;
  return {
    accountId: String(account),
    serverShowId: showId,
    ...(row.grandparentTitle ? { showTitle: row.grandparentTitle } : {}),
    season,
    episode,
    at: at * 1000,
  };
}

/**
 * A show's ids from Plex: its Guid list (tmdb://1399, tvdb://121361, imdb://tt0944947) or, for a
 * library still on the old agents, its guid (com.plexapp.agents.thetvdb://121361?lang=en).
 */
export function plexShowIds(m: { guid?: string; Guid?: { id?: string }[] }): ShowIds {
  const ids: ShowIds = {};
  for (const g of [...(m.Guid ?? []).map((x) => x.id ?? ""), m.guid ?? ""]) {
    const hit = /^(?:com\.plexapp\.agents\.)?(tmdb|themoviedb|tvdb|thetvdb|imdb):\/\/([\w]+)/.exec(
      g,
    );
    if (!hit) continue;
    const [, kind, value] = hit;
    if ((kind === "tvdb" || kind === "thetvdb") && !ids.tvdb && positive(value))
      ids.tvdb = positive(value)!;
    else if ((kind === "tmdb" || kind === "themoviedb") && !ids.tmdb && positive(value))
      ids.tmdb = positive(value)!;
    else if (kind === "imdb" && !ids.imdb && /^tt\d+$/.test(value!)) ids.imdb = value!;
  }
  return ids;
}

/** History is read a page at a time; a first read of a long history takes several. */
export const PLEX_PAGE = 1000;
/** The most pages one read takes (300,000 plays); a longer history carries on at the next read. */
export const PLEX_MAX_PAGES = 300;

interface MC<T> {
  MediaContainer?: T;
}

/**
 * Plex's plays since the cursor, oldest first. The first read takes the whole history, a page at
 * a time; later reads ask only for plays at or after the newest one already read (the same
 * second is asked for again on purpose: taking a play in twice changes nothing).
 */
export async function readPlexPlays(get: Get, cursor: SeasonCursor): Promise<HistoryRead> {
  const since = cursor.plex;
  const plays: SeasonPlay[] = [];
  let newest = since ?? 0;
  for (let page = 0; page < PLEX_MAX_PAGES; page++) {
    const start = page * PLEX_PAGE;
    const r = await get<MC<{ totalSize?: number; Metadata?: PlexHistoryRow[] }>>(
      `/status/sessions/history/all?sort=viewedAt:asc${since ? `&viewedAt%3E=${since}` : ""}&X-Plex-Container-Start=${start}&X-Plex-Container-Size=${PLEX_PAGE}`,
    );
    const rows = r.MediaContainer?.Metadata ?? [];
    for (const row of rows) {
      const at = positive(row.viewedAt) ?? 0;
      // Plex's own filter, checked again: a server that ignores it sends everything.
      if (since && at < since) continue;
      if (at > newest) newest = at;
      const play = plexPlayOf(row);
      if (play) plays.push(play);
    }
    const total = r.MediaContainer?.totalSize;
    if (rows.length !== PLEX_PAGE || (total !== undefined && start + rows.length >= total)) break;
  }
  const a = await get<MC<{ Account?: { id?: number; name?: string }[] }>>("/accounts").catch(
    () => undefined,
  );
  const accounts = new Map<string, string>();
  for (const x of a?.MediaContainer?.Account ?? [])
    if (x.id !== undefined && x.name) accounts.set(String(x.id), x.name);
  return { plays, accounts, cursor: { plex: newest || undefined } };
}

const notYetOut = (date: string | undefined, now: number) => {
  const at = date ? Date.parse(date) : NaN;
  return Number.isFinite(at) && at > now;
};

/** A show on Plex: its name, ids and each season's episodes. Nothing when it left the library. */
export async function readPlexShow(
  get: Get,
  showId: string,
  now: number,
): Promise<SeasonShow | undefined> {
  if (!/^\d+$/.test(showId)) return undefined;
  type Meta = {
    type?: string;
    title?: string;
    year?: number;
    guid?: string;
    Guid?: { id?: string }[];
  };
  type Leaf = { index?: number; parentIndex?: number; originallyAvailableAt?: string };
  try {
    const m = (await get<MC<{ Metadata?: Meta[] }>>(`/library/metadata/${showId}?includeGuids=1`))
      .MediaContainer?.Metadata?.[0];
    if (!m || (m.type && m.type !== "show")) return undefined;
    const leaves =
      (await get<MC<{ Metadata?: Leaf[] }>>(`/library/metadata/${showId}/allLeaves`)).MediaContainer
        ?.Metadata ?? [];
    const episodes = new Map<number, number[]>();
    for (const e of leaves) {
      const season = whole(e.parentIndex);
      const episode = whole(e.index);
      if (season === undefined || episode === undefined) continue;
      if (notYetOut(e.originallyAvailableAt, now)) continue;
      episodes.set(season, [...(episodes.get(season) ?? []), episode]);
    }
    return {
      title: m.title ?? "A show",
      ...(positive(m.year) ? { year: positive(m.year)! } : {}),
      ids: plexShowIds(m),
      episodes,
    };
  } catch (e) {
    if (gone(e)) return undefined;
    throw e;
  }
}

/* ---------------------------------------------------------------------- */
/* Jellyfin and Emby                                                       */
/* ---------------------------------------------------------------------- */

/** An episode as GET /Items lists it for one user. */
export interface JellyfinEpisode {
  Id?: string;
  Type?: string;
  SeriesId?: string;
  SeriesName?: string;
  /** The season's number, the episode's, and the last one of a file holding several. */
  ParentIndexNumber?: number;
  IndexNumber?: number;
  IndexNumberEnd?: number;
  PremiereDate?: string;
  /** "Virtual" for an episode the server lists without a file. */
  LocationType?: string;
  UserData?: { Played?: boolean; LastPlayedDate?: string; PlayCount?: number };
}

/** The episode numbers one item stands for (a double episode is one file, two numbers). */
function numbersOf(it: JellyfinEpisode): number[] {
  const first = whole(it.IndexNumber);
  if (first === undefined) return [];
  const last = whole(it.IndexNumberEnd);
  if (last === undefined || last <= first || last - first > 10) return [first];
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

/** The plays a played episode stands for, for one user. */
export function jellyfinPlaysOf(it: JellyfinEpisode, userId: string): SeasonPlay[] {
  // The server's own filter, checked again: only what it says this user played.
  if (it.UserData?.Played !== true || !it.SeriesId) return [];
  const season = whole(it.ParentIndexNumber);
  if (season === undefined) return [];
  const at = it.UserData.LastPlayedDate ? Date.parse(it.UserData.LastPlayedDate) : NaN;
  return numbersOf(it).map((episode) => ({
    accountId: userId,
    serverShowId: it.SeriesId!,
    ...(it.SeriesName ? { showTitle: it.SeriesName } : {}),
    season,
    episode,
    ...(Number.isFinite(at) && at > 0 ? { at } : {}),
  }));
}

export function jellyfinShowIds(ids: Record<string, string> | undefined): ShowIds {
  const of = (name: string) => {
    const key = Object.keys(ids ?? {}).find((k) => k.toLowerCase() === name);
    return key ? ids![key] : undefined;
  };
  const imdb = of("imdb");
  return {
    ...(positive(of("tvdb")) ? { tvdb: positive(of("tvdb"))! } : {}),
    ...(positive(of("tmdb")) ? { tmdb: positive(of("tmdb"))! } : {}),
    ...(imdb && /^tt\d+$/.test(imdb) ? { imdb } : {}),
  };
}

export const JELLYFIN_PAGE = 200;
/** The most pages read for one user (50,000 played episodes). */
export const JELLYFIN_MAX_PAGES = 250;
/** How often every user's played episodes are read in full, to catch what a short read misses. */
export const JELLYFIN_FULL_EVERY_MS = 24 * 3_600_000;

const enc = encodeURIComponent;

/**
 * Each user's played episodes, newest play first. A user never read before, and everyone once a
 * day, is read in full; otherwise reading stops at the first page that reaches back to the last
 * read, which is usually the first page.
 */
export async function readJellyfinPlays(
  get: Get,
  cursor: SeasonCursor,
  now: number,
): Promise<HistoryRead> {
  const users = await get<{ Id?: string; Name?: string }[]>("/Users");
  const full = !cursor.fullAt || now - cursor.fullAt >= JELLYFIN_FULL_EVERY_MS;
  const plays: SeasonPlay[] = [];
  const accounts = new Map<string, string>();
  const next: Record<string, number> = {};
  // Every user, administrators and the server's owner included.
  for (const u of Array.isArray(users) ? users : []) {
    if (!u.Id) continue;
    accounts.set(u.Id, u.Name || "A user");
    const before = cursor.users?.[u.Id];
    const seen = full ? undefined : before;
    let newest = before ?? 0;
    for (let page = 0; page < JELLYFIN_MAX_PAGES; page++) {
      const r = await get<{ Items?: JellyfinEpisode[] }>(
        `/Items?UserId=${enc(u.Id)}&Recursive=true&IncludeItemTypes=Episode&Filters=IsPlayed&SortBy=DatePlayed&SortOrder=Descending&EnableUserData=true&EnableImages=false&StartIndex=${page * JELLYFIN_PAGE}&Limit=${JELLYFIN_PAGE}`,
      );
      const items = r?.Items ?? [];
      // A full read takes every page. A short one goes on only while even the oldest play on
      // the page is newer than the last read (newest first: the rest can only be older).
      let oldest = Infinity;
      for (const it of items) {
        for (const play of jellyfinPlaysOf(it, u.Id)) {
          plays.push(play);
          if (play.at === undefined) continue;
          if (play.at > newest) newest = play.at;
          if (play.at < oldest) oldest = play.at;
        }
      }
      if (items.length < JELLYFIN_PAGE) break;
      if (seen !== undefined && !(oldest !== Infinity && oldest > seen)) break;
    }
    next[u.Id] = newest;
  }
  return {
    plays,
    accounts,
    cursor: { users: next, ...(full ? { fullAt: now } : { fullAt: cursor.fullAt }) },
  };
}

/** A show on Jellyfin or Emby, as one of its viewers sees it. Nothing when it left the library. */
export async function readJellyfinShow(
  get: Get,
  seriesId: string,
  userId: string,
  now: number,
): Promise<SeasonShow | undefined> {
  try {
    const s = await get<{
      Items?: { Name?: string; ProductionYear?: number; ProviderIds?: Record<string, string> }[];
    }>(`/Items?Ids=${enc(seriesId)}&UserId=${enc(userId)}&Fields=ProviderIds,ProductionYear`);
    const show = s?.Items?.[0];
    if (!show) return undefined;
    // IsMissing=false: only episodes with a file, never the ones a server lists as still to come.
    const e = await get<{ Items?: JellyfinEpisode[] }>(
      `/Shows/${enc(seriesId)}/Episodes?UserId=${enc(userId)}&IsMissing=false&EnableUserData=false&EnableImages=false`,
    );
    const episodes = new Map<number, number[]>();
    for (const it of e?.Items ?? []) {
      const season = whole(it.ParentIndexNumber);
      if (season === undefined || it.LocationType === "Virtual") continue;
      if (notYetOut(it.PremiereDate, now)) continue;
      episodes.set(season, [...(episodes.get(season) ?? []), ...numbersOf(it)]);
    }
    return {
      title: show.Name ?? "A show",
      ...(positive(show.ProductionYear) ? { year: positive(show.ProductionYear)! } : {}),
      ids: jellyfinShowIds(show.ProviderIds),
      episodes,
    };
  } catch (e) {
    if (gone(e)) return undefined;
    throw e;
  }
}

/* ---------------------------------------------------------------------- */
/* Sonarr: which episodes of a season have aired                           */
/* ---------------------------------------------------------------------- */

/**
 * A show's aired episodes by season, from a Sonarr that has it: GET /api/v3/series?tvdbId= and
 * GET /api/v3/episode?seriesId=. Sonarr knows episodes whether or not their files are still on
 * disk, which a media server cannot: shows are often kept unmonitored and watched seasons
 * deleted to save space. Nothing when Sonarr does not have the show.
 */
export async function sonarrAired(
  get: Get,
  tvdb: number,
  now: number,
): Promise<Map<number, number[]> | undefined> {
  const series = await get<{ id?: number }[]>(`/api/v3/series?tvdbId=${tvdb}`);
  const id = Array.isArray(series) ? positive(series[0]?.id) : undefined;
  if (!id) return undefined;
  const list = await get<{ seasonNumber?: number; episodeNumber?: number; airDateUtc?: string }[]>(
    `/api/v3/episode?seriesId=${id}`,
  );
  const out = new Map<number, number[]>();
  for (const e of Array.isArray(list) ? list : []) {
    const season = whole(e.seasonNumber);
    const episode = whole(e.episodeNumber);
    const at = e.airDateUtc ? Date.parse(e.airDateUtc) : NaN;
    // No air date means not announced or not aired: it is not part of the season yet.
    if (season === undefined || episode === undefined || !Number.isFinite(at) || at > now) continue;
    out.set(season, [...(out.get(season) ?? []), episode]);
  }
  return out;
}
