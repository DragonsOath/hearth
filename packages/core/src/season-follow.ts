/**
 * Season following (docs/design/SEASON_FOLLOWING.md). Hearth reads what each account on a media
 * server has watched, and an account that finishes a season of a show becomes a follower of that
 * show. The rules here are pure: the server gathers the plays and the season's episodes, these
 * decide whether the season is finished, still being watched, or stopped partway.
 *
 * Every account counts the same way: the server owner's own account, Plex Home's managed users,
 * shared friends, and every Jellyfin or Emby user, administrators included.
 */

export const SEASON_FOLLOW = {
  /** The share of a season's episodes that counts as finishing it. */
  finishedShare: 0.9,
  /** A partly watched season counts as being watched while its last play is this recent (days). */
  watchingDays: 60,
} as const;

/**
 * following: the account finished this season, so it follows the show.
 * watching: partly watched, with a play in the last 60 days.
 * stopped: partly watched, and nothing played for more than 60 days.
 */
export type SeasonFollowState = "following" | "watching" | "stopped";

/** How a finished season was detected. */
export type SeasonFinishedBy = "last-episode" | "most-episodes";

export type MediaServerApp = "plex" | "jellyfin" | "emby";

export interface SeasonProgressInput {
  season: number;
  /**
   * The season's episodes that have aired: the ones on the media server (each has a file) and,
   * when Sonarr knows the show, the ones Sonarr lists with an air date that has passed. Left out
   * or empty when nobody can say (the season is gone from the server and Sonarr): a season nobody
   * can count is never newly finished.
   */
  episodes?: number[];
  /** Episode number to when this account last played it to the end (ms). */
  plays: Record<string, number>;
  now: number;
  /** What Hearth already decided for this season: a finished season stays finished. */
  was?: { state: SeasonFollowState; finishedBy?: SeasonFinishedBy; finishedAt?: number };
}

export interface SeasonProgress {
  state: SeasonFollowState;
  finishedBy?: SeasonFinishedBy;
  /** When the season counted as finished (ms): the play that completed it. */
  finishedAt?: number;
  /** Episodes of the season this account has watched, and how many the season has. */
  watched: number;
  total: number;
  lastPlayedAt: number;
}

const DAY = 86_400_000;

/** Whether a partly watched season has gone quiet: no play for more than 60 days. */
export const seasonWentQuiet = (lastPlayedAt: number, now: number) =>
  now - lastPlayedAt > SEASON_FOLLOW.watchingDays * DAY;
const episodeNumber = (n: unknown) =>
  typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : undefined;

/**
 * One account's standing in one season of a show. Nothing when there is nothing to say: no plays,
 * or a season of specials (season 0 never counts).
 *
 * Finished: the season's last episode was watched, or at least 90% of its episodes were. The
 * season's episodes are the ones on the server plus any the account played that have since been
 * removed (watched, then deleted to save space), so removing files never undoes a finished season.
 */
export function seasonProgress(input: SeasonProgressInput): SeasonProgress | undefined {
  if (!Number.isInteger(input.season) || input.season < 1) return undefined;
  const plays = new Map<number, number>();
  for (const [k, at] of Object.entries(input.plays)) {
    const n = episodeNumber(Number(k));
    if (n !== undefined && Number.isFinite(at) && at > 0) plays.set(n, at);
  }
  if (!plays.size) return undefined;
  const aired = (input.episodes ?? []).map(episodeNumber).filter((n) => n !== undefined);
  const known = new Set<number>([...plays.keys(), ...aired]);
  const total = known.size;
  const watched = plays.size;
  const lastPlayedAt = Math.max(...plays.values());
  const base = { watched, total, lastPlayedAt };

  // A finished season stays finished: a new episode arriving must not un-follow anyone.
  if (input.was?.state === "following")
    return {
      ...base,
      state: "following",
      ...(input.was.finishedBy ? { finishedBy: input.was.finishedBy } : {}),
      finishedAt: input.was.finishedAt ?? lastPlayedAt,
    };

  const quiet: SeasonProgress = {
    ...base,
    state: seasonWentQuiet(lastPlayedAt, input.now) ? "stopped" : "watching",
  };
  // Nobody can say what the season holds: the plays alone never finish it.
  if (!aired.length) return quiet;
  const last = Math.max(...known);
  const lastAt = plays.get(last);
  if (lastAt !== undefined)
    return { ...base, state: "following", finishedBy: "last-episode", finishedAt: lastAt };
  if (watched / total >= SEASON_FOLLOW.finishedShare) {
    // The play that brought the count to 90%.
    const need = Math.ceil(total * SEASON_FOLLOW.finishedShare);
    const dates = [...plays.values()].sort((a, b) => a - b);
    return {
      ...base,
      state: "following",
      finishedBy: "most-episodes",
      finishedAt: dates[Math.min(need, dates.length) - 1]!,
    };
  }
  return quiet;
}

export interface ShowIds {
  tvdb?: number;
  tmdb?: number;
  imdb?: string;
}

/**
 * A show's identity across servers: TVDB first (Sonarr's own id), then TMDB, then IMDb. A show
 * the server could not match to any of them is known only on that server, by the server's own id.
 */
export function showKeyOf(ids: ShowIds, serviceId: string, serverShowId: string): string {
  if (ids.tvdb) return `tvdb:${ids.tvdb}`;
  if (ids.tmdb) return `tmdb:${ids.tmdb}`;
  if (ids.imdb) return `imdb:${ids.imdb}`;
  return `server:${serviceId}:${serverShowId}`;
}

/** One account's standing in one season, as Hearth keeps it. */
export interface SeasonFollowRecord {
  serviceId: string;
  app: MediaServerApp;
  accountId: string;
  accountName: string;
  showKey: string;
  title: string;
  year?: number;
  tvdb?: number;
  tmdb?: number;
  season: number;
  state: SeasonFollowState;
  finishedBy?: SeasonFinishedBy;
  finishedAt?: string;
  lastPlayedAt: string;
  watched: number;
  total: number;
}

/** One line of the list: an account and a show. */
export interface SeasonFollowEntry {
  serviceId: string;
  /** The media server's name in Hearth. */
  server: string;
  app: MediaServerApp;
  accountId: string;
  account: string;
  showKey: string;
  title: string;
  year?: number;
  tvdb?: number;
  tmdb?: number;
  state: SeasonFollowState;
  /** following: the latest season finished. watching or stopped: the season they are in. */
  season: number;
  finishedBy?: SeasonFinishedBy;
  finishedAt?: string;
  lastPlayedAt: string;
  watched: number;
  total: number;
  /** A follower who has started a later season. */
  later?: { season: number; watched: number; total: number; state: "watching" | "stopped" };
}

export interface SeasonFollowServer {
  serviceId: string;
  name: string;
  app: MediaServerApp;
  /** When Hearth last read this server's watch history, and what went wrong if it could not. */
  lastSyncAt?: string;
  error?: string;
}

export interface SeasonFollowsView {
  servers: SeasonFollowServer[];
  entries: SeasonFollowEntry[];
}

/**
 * The list the owner sees: one line per account and show. An account that finished any season
 * follows the show, and the line names the latest season it finished; otherwise the line is the
 * season it is partway through. Followers first, then watching, then stopped, newest first.
 */
export function seasonFollowEntries(
  records: SeasonFollowRecord[],
  serverName: (serviceId: string) => string,
): SeasonFollowEntry[] {
  const groups = new Map<string, SeasonFollowRecord[]>();
  for (const r of records) {
    const key = `${r.serviceId}\u0000${r.accountId}\u0000${r.showKey}`;
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  const out: SeasonFollowEntry[] = [];
  for (const list of groups.values()) {
    const bySeason = [...list].sort((a, b) => b.season - a.season);
    const finished = bySeason.find((r) => r.state === "following");
    const newest = [...list].sort((a, b) => b.lastPlayedAt.localeCompare(a.lastPlayedAt))[0]!;
    const main = finished ?? bySeason.find((r) => r.state === "watching") ?? bySeason[0]!;
    const later = finished
      ? bySeason.find((r) => r.season > finished.season && r.state !== "following")
      : undefined;
    out.push({
      serviceId: main.serviceId,
      server: serverName(main.serviceId),
      app: main.app,
      accountId: main.accountId,
      // The newest record carries the account's and the show's current names.
      account: newest.accountName,
      showKey: main.showKey,
      title: newest.title,
      ...(newest.year !== undefined ? { year: newest.year } : {}),
      ...(newest.tvdb !== undefined ? { tvdb: newest.tvdb } : {}),
      ...(newest.tmdb !== undefined ? { tmdb: newest.tmdb } : {}),
      state: main.state,
      season: main.season,
      ...(main.finishedBy ? { finishedBy: main.finishedBy } : {}),
      ...(main.finishedAt ? { finishedAt: main.finishedAt } : {}),
      lastPlayedAt: newest.lastPlayedAt,
      watched: main.watched,
      total: main.total,
      ...(later
        ? {
            later: {
              season: later.season,
              watched: later.watched,
              total: later.total,
              state: later.state as "watching" | "stopped",
            },
          }
        : {}),
    });
  }
  const rank: Record<SeasonFollowState, number> = { following: 0, watching: 1, stopped: 2 };
  return out.sort(
    (a, b) =>
      rank[a.state] - rank[b.state] ||
      (b.finishedAt ?? b.lastPlayedAt).localeCompare(a.finishedAt ?? a.lastPlayedAt) ||
      a.title.localeCompare(b.title) ||
      a.account.localeCompare(b.account),
  );
}

/** "Finished season 2", "Watching season 3 (4 of 10)", "Stopped in season 1 (2 of 8)". */
export function seasonFollowWords(
  e: Pick<SeasonFollowEntry, "state" | "season" | "watched" | "total">,
) {
  if (e.state === "following") return `Finished season ${e.season}`;
  const part = `season ${e.season} (${e.watched} of ${e.total})`;
  return e.state === "watching" ? `Watching ${part}` : `Stopped in ${part}`;
}
