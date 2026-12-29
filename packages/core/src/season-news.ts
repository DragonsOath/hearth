import type { MediaServerApp } from "./season-follow";

/**
 * Season following, part 2 (docs/design/SEASON_FOLLOWING.md): a followed show's next season.
 * Once a day Hearth looks at every show somebody follows: is there a season after the last one
 * followed, announced or already out? The rule here is pure: the server gathers what the request
 * app (TMDB's dates) and Sonarr say, this decides where the season stands and whether the owner
 * should be asked. No AI is involved.
 */

export const NEW_SEASONS = {
  /** The home row's name on every media server. */
  rowName: "New seasons",
  /** A show stays in the row this many weeks (the owner can change it). */
  rowWeeks: 4,
  minWeeks: 1,
  maxWeeks: 26,
  /** A card nobody answered is put in front of the owner again after this many days. */
  reaskDays: 7,
} as const;

/**
 * Where a followed show's next season stands:
 *
 * - none: no season after the last one followed is known.
 * - ended: the show ended or was cancelled, and there is no new season.
 * - not-listed: announced, but Sonarr does not list the season yet, so it cannot be monitored.
 * - no-sonarr: there is a new season, and no Sonarr that could monitor it.
 * - ask: the owner is asked (one approval card per season).
 * - declined: the owner said no to this season; it is not asked about again.
 * - monitored: Sonarr already monitors it.
 * - on-disk: it is already in the library.
 */
export type NextSeasonStatus =
  "none" | "ended" | "not-listed" | "no-sonarr" | "ask" | "declined" | "monitored" | "on-disk";

export type NextSeasonPhase = "announced" | "premiered";

/** A season as TMDB lists it through the request app. */
export interface ListedSeason {
  number: number;
  /** The day its first episode airs ("2027-03-04"); missing when it has no date yet. */
  airDate?: string;
  /** Out already, when there is no date to go by (TMDB left a gap before a dated season). */
  out?: boolean;
}

/** A season as Sonarr has it. */
export interface SonarrSeasonFacts {
  number: number;
  monitored: boolean;
  /** Episodes of it with a file. */
  files: number;
  /** Episodes of it whose air date has passed. */
  aired: number;
  /** The day its first episode airs, when Sonarr has one. */
  firstAir?: string;
}

export interface NextSeasonFacts {
  /** The latest season anybody finished. */
  lastFollowed: number;
  /** The owner's date today ("2026-12-29"). */
  today: string;
  /** TMDB's seasons and the show's status (Returning Series, Ended, Canceled...). */
  listed?: ListedSeason[];
  showStatus?: string;
  /**
   * Sonarr's view. `inLibrary` false: Sonarr can find the show (its seasons come from its own
   * search) but has not got it yet. Left out when there is no Sonarr, or it cannot find the show.
   */
  sonarr?: {
    inLibrary: boolean;
    seriesMonitored?: boolean;
    /** continuing, ended, upcoming or deleted. */
    status?: string;
    seasons: SonarrSeasonFacts[];
  };
  /** Seasons a media server already has an episode of. */
  onServer?: number[];
  /** Seasons the owner declined. */
  declined?: number[];
}

export interface NextSeason {
  status: NextSeasonStatus;
  /** The season in question: the lowest one after the last followed; the one after it if none. */
  season: number;
  phase?: NextSeasonPhase;
  airDate?: string;
  /** Sonarr has the show already (the card says "not monitored" rather than "not in Sonarr"). */
  inSonarr: boolean;
}

const whole = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;
const day = (d: string | undefined) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : "");
/** TMDB's and Sonarr's words for a show that will have no more seasons. */
export const showIsOver = (tmdb: string | undefined, sonarr: string | undefined) =>
  /^(ended|canceled|cancelled)$/i.test((tmdb ?? "").trim()) || (!tmdb && sonarr === "ended");

/**
 * Where a followed show's next season stands, and whether to ask the owner about it.
 *
 * The season is the lowest one after the last followed that TMDB or Sonarr lists. It has
 * premiered when its date has passed, when Sonarr has an aired episode of it, or when TMDB lists
 * it without a date before a dated one. A season of a show that is over, with no date and
 * nothing aired, is not a new season: nobody is asked about a cancelled show.
 *
 * In the library already, or monitored already (series and season both), means no card. So does
 * a season the owner declined. Otherwise the owner is asked, when Sonarr can monitor it.
 */
export function nextSeason(f: NextSeasonFacts): NextSeason {
  const after = (n: number) => whole(n) && n > f.lastFollowed;
  const numbers = [
    ...(f.listed ?? []).map((s) => s.number),
    ...(f.sonarr?.seasons ?? []).map((s) => s.number),
    // A season a media server has an episode of exists, whoever else lists it.
    ...(f.onServer ?? []),
  ].filter(after);
  const inSonarr = Boolean(f.sonarr?.inLibrary);
  const over = showIsOver(f.showStatus, f.sonarr?.status);
  if (!numbers.length)
    return { status: over ? "ended" : "none", season: f.lastFollowed + 1, inSonarr };

  const season = Math.min(...numbers);
  const listed = f.listed?.find((s) => s.number === season);
  const inArr = f.sonarr?.seasons.find((s) => s.number === season);
  const airDate = day(listed?.airDate) || day(inArr?.firstAir) || undefined;
  const premiered = airDate
    ? airDate <= f.today
    : Boolean((inArr?.aired ?? 0) > 0 || listed?.out === true);
  const base = {
    season,
    phase: premiered ? ("premiered" as const) : ("announced" as const),
    ...(airDate ? { airDate } : {}),
    inSonarr,
  };
  const onDisk = (inArr?.files ?? 0) > 0 || (f.onServer ?? []).includes(season);
  if (onDisk) return { ...base, status: "on-disk", phase: "premiered" };
  // A phantom season of a show that is over: no date, nothing aired.
  if (over && !premiered && !airDate) return { status: "ended", season, inSonarr };
  if (inSonarr && f.sonarr!.seriesMonitored && inArr?.monitored)
    return { ...base, status: "monitored" };
  if ((f.declined ?? []).includes(season)) return { ...base, status: "declined" };
  if (!f.sonarr) return { ...base, status: "no-sonarr" };
  // Sonarr monitors a season only once it lists it (its own data comes a little after TMDB's).
  if (!inArr) return { ...base, status: "not-listed" };
  return { ...base, status: "ask" };
}

/** How the owner's card for a season ended, or that it still waits. */
export type SeasonCardState =
  "waiting" | "approved" | "declined" | "expired" | "failed" | "withdrawn";

/**
 * Whether to put a card in front of the owner now. Never while one waits, never after a yes or
 * a no. A card nobody answered comes back after a week, or the day the season premieres if that
 * is sooner; one whose plan failed comes back at the next daily check.
 */
export function shouldAsk(input: {
  status: NextSeasonStatus;
  card?: SeasonCardState;
  /** When the last card was made (ms), and the phase the season was in then. */
  askedAt?: number;
  askedPhase?: NextSeasonPhase;
  phase?: NextSeasonPhase;
  followers: number;
  now: number;
}): boolean {
  if (input.status !== "ask" || input.followers < 1) return false;
  if (!input.card || input.card === "withdrawn" || input.card === "failed") return true;
  if (input.card !== "expired") return false;
  if (input.phase === "premiered" && input.askedPhase === "announced") return true;
  return input.now - (input.askedAt ?? 0) >= NEW_SEASONS.reaskDays * 86_400_000;
}

/** "Alex", "Alex and sam", "Alex, sam and Kim", "Alex, sam and 2 others". */
export function followerNames(names: string[]): string {
  const list = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  if (!list.length) return "Someone";
  if (list.length === 1) return list[0]!;
  if (list.length <= 3) return `${list.slice(0, -1).join(", ")} and ${list.at(-1)!}`;
  return `${list[0]!}, ${list[1]!} and ${list.length - 2} others`;
}

/** One show somebody follows, and where its next season stands (the Season followers card). */
export interface SeasonShowStatus {
  showKey: string;
  title: string;
  year?: number;
  /** The latest season anybody finished, and who finished it. Names are the owner's alone. */
  lastFollowed: number;
  followers?: string[];
  season: number;
  status: NextSeasonStatus;
  phase?: NextSeasonPhase;
  airDate?: string;
  /** The season in words: "Season 2 comes out March 4, 2027". */
  words: string;
  /** Where it stands in words: "Waiting for your OK", "Monitored in Sonarr", "Declined". */
  state: string;
  card?: SeasonCardState;
  /** The approval card's plan, while there is one. */
  jobId?: string;
  /** Why nothing can be done, or what went wrong. */
  note?: string;
  checkedAt: string;
}

/** One title in a server's New seasons row. */
export interface NewSeasonTile {
  /** The media server's own id for the show. */
  showId: string;
  showKey: string;
  title: string;
  season: number;
  /** When it went in the row; it leaves `weeks` weeks later. */
  at: string;
}

/** The New seasons row on one media server. */
export interface NewSeasonsRow {
  serviceId: string;
  name: string;
  app: MediaServerApp;
  /** Whether Hearth keeps the row on this server. */
  enabled: boolean;
  /** The owner chose (otherwise it is on only where Home rows is already set up). */
  chosen: boolean;
  /** Where the row shows on this kind of server, in words. */
  where: string;
  tiles: (NewSeasonTile & { until: string })[];
  lastRunAt?: string;
  lastResult?: string;
  ok?: boolean;
}

export interface SeasonNewsView {
  shows: SeasonShowStatus[];
  rows: NewSeasonsRow[];
  /** How many weeks a show stays in the row. */
  rowWeeks: number;
  /** Whether a Sonarr is linked (without one nothing can be monitored). */
  sonarr: boolean;
  /** When every followed show was last checked. */
  checkedAt?: string;
}

/**
 * The titles a New seasons row holds now: one per show (its newest season), newest first,
 * without the ones that have been there `weeks` weeks.
 */
export function rowTiles(tiles: NewSeasonTile[], now: number, weeks: number): NewSeasonTile[] {
  const cut = now - weeks * 7 * 86_400_000;
  const newest = new Map<string, NewSeasonTile>();
  for (const t of tiles) {
    const at = Date.parse(t.at);
    if (!Number.isFinite(at) || at <= cut) continue;
    const have = newest.get(t.showId);
    if (!have || t.at > have.at || (t.at === have.at && t.season > have.season))
      newest.set(t.showId, t);
  }
  return [...newest.values()].sort(
    (a, b) => b.at.localeCompare(a.at) || a.title.localeCompare(b.title),
  );
}

/** Where the New seasons row shows on each kind of server. */
export function rowPlace(app: MediaServerApp, embyRows = true): string {
  if (app === "plex") return "A row on Plex's Home, for you and everyone you share with";
  if (app === "emby" && embyRows) return "A row on everyone's Emby home screen";
  return `A collection called ${NEW_SEASONS.rowName} (this server has no home rows of its own for collections)`;
}
