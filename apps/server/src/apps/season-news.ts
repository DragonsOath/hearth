import { and, eq, inArray, isNotNull, lte, notInArray } from "drizzle-orm";
import {
  NEW_SEASONS,
  followerNames,
  nextSeason,
  rowPlace,
  rowTiles,
  shouldAsk,
  type Job,
  type JobStepInput,
  type NewSeasonTile,
  type NewSeasonsRow,
  type NextSeason,
  type NextSeasonFacts,
  type NextSeasonPhase,
  type NextSeasonStatus,
  type SeasonCardState,
  type SeasonNewsView,
  type SeasonShowStatus,
  type SonarrSeasonFacts,
  type StepParams,
} from "@dragon-control/core";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import type { NewJob } from "../jobs/engine";
import { getSetting, setSetting } from "../store/settings";
import { friendlyDate, seasonsOut, type TitleDetails } from "../texts/service";
import type { ManagedRow } from "./home-rows";
import type { FollowServer } from "./season-follows";
import { readJellyfinShow, readPlexShow, type Get } from "./season-history";
import { publishCollectionRow, type RowCall } from "./season-row-jellyfin";

/**
 * Season following, part 2 (docs/design/SEASON_FOLLOWING.md): a follower's new season.
 *
 * Once a day, in plain code, Hearth looks at every show somebody follows: is there a season after
 * the last one followed, announced or out? It asks the request app (TMDB's dates, the same title
 * read the Request line uses) and Sonarr's own series and episodes, and core's nextSeason decides.
 * For a season that is neither monitored nor in the library, the owner gets ONE approval card: an
 * ordinary plan of Hearth's, the owner's own, so it always waits. Its steps monitor that season in
 * Sonarr (adding the show first, monitoring nothing else, when Sonarr has not got it) and search
 * when it has aired. A no is remembered for that season; a later season asks again.
 *
 * When an episode of the new season reaches a media server, the show goes in that server's New
 * seasons row (Home rows' own machinery) for four weeks. Nobody is texted or messaged.
 *
 * What is kept is the show and the season, never anyone's plays. The card names who finished the
 * season before, as the owner asked; the list of followers itself stays out of Ember's reach.
 */

type Row = typeof t.seasonNews.$inferSelect;
type RowRow = typeof t.seasonRows.$inferSelect;
type Json = Record<string, unknown>;

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** An approved season is looked for every hour; everything else once a day. */
export const SEASON_CHECK_EVERY_MS = DAY;
const AWAIT_EVERY_MS = HOUR;
/** A row that could not be put on its server is tried again after this long. */
const ROW_RETRY_MS = HOUR;

const iso = (ms: number) => new Date(ms).toISOString();
const plain = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const positive = (n: unknown) =>
  typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined;

export interface SeasonNewsDeps {
  /** The media servers Hearth reads followers from (Plex, Jellyfin, Emby). */
  servers: () => Promise<FollowServer[]>;
  /** Every service Hearth still has; what was made for one that was removed is forgotten. */
  known?: () => Promise<string[]>;
  /**
   * The Sonarrs linked. A new season is monitored in the one that has the show already; a show
   * none of them has is added to the first.
   */
  sonarrs: () => Promise<{ id: string; name: string }[]>;
  /** One read of a Sonarr; throws when it does not answer. */
  arrGet: <T>(serviceId: string, path: string) => Promise<T>;
  /** A show as the request app has it (TMDB's seasons, dates and status), when one is linked. */
  details?: (tmdb: number) => Promise<TitleDetails | undefined>;
  /** Hearth's plans: the approval card is one of them. */
  jobs: {
    create: (input: NewJob) => Promise<Job>;
    get: (id: string) => Promise<Job>;
    withdraw: (id: string, why: string) => Promise<void>;
  };
  plexGet: <T>(serviceId: string, path: string, purpose: string) => Promise<T>;
  jellyfinGet: <T>(serviceId: string, path: string, purpose: string) => Promise<T>;
  /** Plex: each show's library (rating key to library id), read fresh. */
  plexLibraries: (serviceId: string) => Promise<Map<string, string>>;
  /** Plex: Home rows' own way of keeping a row Hearth made (HomeRows.publishManaged). */
  plexPublish: (
    serviceId: string,
    want: ManagedRow[],
    drop: { libraryId: string; collectionKey: string }[],
  ) => Promise<{
    placed: Record<string, { libraryId: string; collectionKey: string; hubId: string }>;
    problems: string[];
  }>;
  /** Jellyfin and Emby: calls that change something, with the server's key. */
  jellyfinChange: <T>(
    serviceId: string,
    purpose: string,
    work: (call: RowCall) => Promise<T>,
  ) => Promise<T>;
  /** Whether Home rows is already set up on a server: the New seasons row then starts on. */
  homeRowsSetUp: (server: FollowServer) => Promise<boolean>;
  /** Hearth's own upkeep of the row goes on the record. */
  audit?: (action: string, serviceId: string, detail: Json) => Promise<void>;
  now?: () => number;
}

/** A show somebody follows, across every media server. */
interface FollowedShow {
  showKey: string;
  title: string;
  year?: number;
  tvdb?: number;
  tmdb?: number;
  lastFollowed: number;
  /** Who finished the latest followed season. */
  followers: string[];
  /** Seasons after it that a media server has an episode of (somebody started one). */
  onServer: number[];
  /** Where the show is: media server to its own id for the show, and one account that sees it. */
  places: Map<string, { showId: string; accountId: string }>;
}

/* ---------- words ---------- */

/** "Season 2 comes out March 4, 2027", "Season 2 premiered today", "No season 2 yet". */
export function seasonWords(
  s: { season: number; status: NextSeasonStatus; phase?: NextSeasonPhase; airDate?: string },
  today: string,
): string {
  if (s.status === "ended") return "Ended or cancelled, with no new season";
  if (s.status === "none" || !s.phase) return `No season ${s.season} announced yet`;
  const when = friendlyDate(s.airDate);
  if (s.phase === "announced")
    return when
      ? `Season ${s.season} comes out ${when}`
      : `Season ${s.season} is announced, with no date yet`;
  if (s.airDate === today) return `Season ${s.season} premiered today`;
  return when ? `Season ${s.season} premiered ${when}` : `Season ${s.season} is out`;
}

/** Where a season stands, in a few words (the card's status chip). */
export function seasonState(status: NextSeasonStatus, card?: SeasonCardState | null): string {
  if (status === "on-disk") return "In your library";
  if (status === "monitored") return "Monitored in Sonarr";
  if (status === "declined") return "Declined";
  if (status === "ended") return "Ended";
  if (status === "none") return "Nothing new";
  if (status === "no-sonarr") return "No Sonarr to monitor it";
  if (status === "not-listed") return "Sonarr does not list it yet";
  if (card === "waiting") return "Waiting for your OK";
  if (card === "approved") return "Approved";
  if (card === "expired") return "Not answered: Hearth asks again";
  if (card === "failed") return "The plan failed: Hearth asks again";
  return "Hearth will ask you";
}

/**
 * The approval card's words. The reason is what the owner reads first: who finished the season
 * before, when the new one comes out, where Sonarr stands, and the question.
 */
export function seasonCard(i: {
  title: string;
  followers: string[];
  lastFollowed: number;
  season: number;
  phase: NextSeasonPhase;
  airDate?: string;
  today: string;
  inSonarr: boolean;
  /** Where a show Sonarr has not got would be added: its folder and quality profile. */
  add?: { root: string; profile: string };
}): { title: string; reason: string; impact: string } {
  const out = i.phase === "premiered";
  const where = i.inSonarr ? "not monitored in Sonarr" : "not in Sonarr yet";
  const when = seasonWords(
    { season: i.season, status: "ask", phase: i.phase, airDate: i.airDate },
    i.today,
  );
  const ask = out ? "Monitor and grab it?" : "Monitor it so it downloads when it comes out?";
  const added = i.inSonarr
    ? ""
    : `${i.title} is added to Sonarr first${i.add ? ` (in ${i.add.root}, ${i.add.profile})` : ""}, monitoring nothing else. `;
  return {
    title: `${out ? "Monitor and grab" : "Monitor"} season ${i.season} of ${i.title}`.slice(0, 200),
    reason: `${followerNames(i.followers)} finished Season ${i.lastFollowed} of ${i.title}. ${when} (${where}). ${ask}`,
    impact:
      `${added}Sonarr monitors season ${i.season} of ${i.title}${out ? " and searches for it now" : ", so it downloads when it comes out"}. If you decline, nothing changes and Hearth does not ask about season ${i.season} again.`.slice(
        0,
        400,
      ),
  };
}

/* ---------- the service ---------- */

export class SeasonNews {
  private busy = false;

  constructor(
    private readonly handle: DbHandle,
    private readonly deps: SeasonNewsDeps,
  ) {}

  private get db() {
    return this.handle.db;
  }
  private now() {
    return this.deps.now?.() ?? Date.now();
  }
  /** The owner's local date (YYYY-MM-DD), for "premiered today". */
  private today(): string {
    const d = new Date(this.now());
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  }

  async settings(): Promise<{ rowWeeks: number; checkedAt?: string }> {
    const s = await getSetting(this.db, "season_following");
    const weeks = s?.rowWeeks;
    return {
      rowWeeks:
        typeof weeks === "number" &&
        Number.isInteger(weeks) &&
        weeks >= NEW_SEASONS.minWeeks &&
        weeks <= NEW_SEASONS.maxWeeks
          ? weeks
          : NEW_SEASONS.rowWeeks,
      ...(s?.checkedAt ? { checkedAt: s.checkedAt } : {}),
    };
  }

  /** The timer's work. Returns what could not be done, in words (never anyone's viewing). */
  async tick(): Promise<string[]> {
    if (this.busy) return [];
    this.busy = true;
    try {
      await this.followCards();
      const s = await this.settings();
      const last = s.checkedAt ? Date.parse(s.checkedAt) : 0;
      const failed =
        this.now() - last >= SEASON_CHECK_EVERY_MS ? await this.checkAll() : await this.checkDue();
      failed.push(...(await this.publishRows()));
      return failed;
    } finally {
      this.busy = false;
    }
  }

  /** Check now: every followed show, due or not, then the rows. */
  async checkNow(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.followCards();
      await this.checkAll();
      await this.publishRows();
    } finally {
      this.busy = false;
    }
  }

  /** A plan changed somewhere (approved, declined, finished): the cards catch up. */
  async jobsChanged(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.followCards();
    } finally {
      this.busy = false;
    }
  }

  /** Browser tests start from nothing: one test's seasons and rows never reach the next. */
  async forgetForTests(): Promise<void> {
    await this.db.delete(t.seasonNews);
    await this.db.delete(t.seasonRows);
    await setSetting(this.db, "season_following", {});
  }

  /* ---------- who follows what ---------- */

  private async shows(): Promise<FollowedShow[]> {
    const ids = (await this.deps.servers()).map((s) => s.id);
    if (!ids.length) return [];
    const rows = await this.db
      .select()
      .from(t.seasonFollows)
      .where(inArray(t.seasonFollows.serviceId, ids));
    const groups = new Map<string, (typeof rows)[number][]>();
    for (const r of rows) {
      // A show the server matched to nothing cannot be looked up anywhere.
      if (r.showKey.startsWith("server:")) continue;
      const list = groups.get(r.showKey);
      if (list) list.push(r);
      else groups.set(r.showKey, [r]);
    }
    const out: FollowedShow[] = [];
    for (const [showKey, list] of groups) {
      const finished = list.filter((r) => r.state === "following");
      if (!finished.length) continue;
      const lastFollowed = Math.max(...finished.map((r) => r.season));
      const newest = [...list].sort((a, b) => b.lastPlayedAt.localeCompare(a.lastPlayedAt))[0]!;
      const tvdb = list.map((r) => r.tvdb).find(positive) ?? undefined;
      const tmdb = list.map((r) => r.tmdb).find(positive) ?? undefined;
      if (!tvdb && !tmdb) continue;
      // Who finished it, the first to finish named first.
      const names = new Map<string, string>();
      const byFinish = finished
        .filter((r) => r.season === lastFollowed)
        .sort(
          (a, b) =>
            (a.finishedAt ?? a.lastPlayedAt).localeCompare(b.finishedAt ?? b.lastPlayedAt) ||
            a.accountName.localeCompare(b.accountName),
        );
      for (const r of byFinish) names.set(`${r.serviceId}\u0000${r.accountId}`, r.accountName);
      const places = new Map<string, { showId: string; accountId: string }>();
      for (const r of [...list].sort((a, b) => a.lastPlayedAt.localeCompare(b.lastPlayedAt)))
        places.set(r.serviceId, { showId: r.serverShowId, accountId: r.accountId });
      out.push({
        showKey,
        title: newest.title,
        ...(newest.year ? { year: newest.year } : {}),
        ...(tvdb ? { tvdb } : {}),
        ...(tmdb ? { tmdb } : {}),
        lastFollowed,
        followers: [...new Set(names.values())],
        onServer: [...new Set(list.filter((r) => r.season > lastFollowed).map((r) => r.season))],
        places,
      });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }

  /* ---------- what Sonarr and the request app say ---------- */

  /**
   * Sonarr's view of a show by its TVDB id: the series and its episodes when it has it
   * (GET /api/v3/series?tvdbId=, GET /api/v3/episode?seriesId=), its own search when it has not
   * (GET /api/v3/series/lookup?term=tvdb:). Nothing when Sonarr cannot find the show at all.
   */
  private async sonarrFacts(
    serviceId: string,
    tvdb: number,
  ): Promise<{ facts: NonNullable<NextSeasonFacts["sonarr"]>; tmdb?: number } | undefined> {
    type Series = {
      id?: number;
      title?: string;
      status?: string;
      monitored?: boolean;
      tmdbId?: number;
      seasons?: { seasonNumber?: number; monitored?: boolean }[];
    };
    type Episode = {
      seasonNumber?: number;
      airDate?: string;
      airDateUtc?: string;
      hasFile?: boolean;
      episodeFileId?: number;
    };
    const have = await this.deps.arrGet<Series[]>(serviceId, `/api/v3/series?tvdbId=${tvdb}`);
    const show = Array.isArray(have) ? have[0] : undefined;
    const tmdbOf = (s: Series | undefined) => positive(s?.tmdbId);
    if (show?.id) {
      const eps = await this.deps.arrGet<Episode[]>(
        serviceId,
        `/api/v3/episode?seriesId=${show.id}`,
      );
      const now = this.now();
      const seasons: SonarrSeasonFacts[] = (show.seasons ?? [])
        .filter((s) => positive(s.seasonNumber))
        .map((s) => {
          const mine = (Array.isArray(eps) ? eps : []).filter(
            (e) => e.seasonNumber === s.seasonNumber,
          );
          const dated = mine
            .filter((e) => e.airDateUtc && Number.isFinite(Date.parse(e.airDateUtc)))
            .sort((a, b) => a.airDateUtc!.localeCompare(b.airDateUtc!));
          const first = dated[0];
          return {
            number: s.seasonNumber!,
            monitored: s.monitored === true,
            files: mine.filter((e) => e.hasFile || e.episodeFileId).length,
            aired: dated.filter((e) => Date.parse(e.airDateUtc!) <= now).length,
            ...(first ? { firstAir: first.airDate ?? first.airDateUtc!.slice(0, 10) } : {}),
          };
        });
      return {
        facts: {
          inLibrary: true,
          seriesMonitored: show.monitored === true,
          ...(show.status ? { status: show.status } : {}),
          seasons,
        },
        ...(tmdbOf(show) ? { tmdb: tmdbOf(show)! } : {}),
      };
    }
    const found = await this.deps.arrGet<Series[]>(
      serviceId,
      `/api/v3/series/lookup?term=tvdb:${tvdb}`,
    );
    const hit = Array.isArray(found) ? found[0] : undefined;
    if (!hit?.title) return undefined;
    return {
      facts: {
        inLibrary: false,
        ...(hit.status ? { status: hit.status } : {}),
        seasons: (hit.seasons ?? [])
          .filter((s) => positive(s.seasonNumber))
          .map((s) => ({ number: s.seasonNumber!, monitored: false, files: 0, aired: 0 })),
      },
      ...(tmdbOf(hit) ? { tmdb: tmdbOf(hit)! } : {}),
    };
  }

  /** TMDB's seasons through the request app, said the way the Request line reads them. */
  private async listed(tmdb: number, today: string) {
    const d = await this.deps.details?.(tmdb);
    if (!d) return undefined;
    const out = seasonsOut(d, today);
    // With no date anywhere nobody can say a season is out: it is only announced.
    const dated = out.some((s) => s.airDate);
    return {
      listed: out.map((s) => ({
        number: s.number,
        ...(s.airDate ? { airDate: s.airDate } : { out: dated && s.out }),
      })),
      ...(d.showStatus ? { showStatus: d.showStatus } : {}),
    };
  }

  /** Whether a media server has an episode of a season (its own list of the show's episodes). */
  private async onServer(
    server: FollowServer,
    place: { showId: string; accountId: string },
    season: number,
  ): Promise<boolean> {
    const purpose = "see whether a new season has arrived (season following)";
    const get: Get =
      server.app === "plex"
        ? (path) => this.deps.plexGet(server.id, path, purpose)
        : (path) => this.deps.jellyfinGet(server.id, path, purpose);
    const show =
      server.app === "plex"
        ? await readPlexShow(get, place.showId, this.now())
        : await readJellyfinShow(get, place.showId, place.accountId, this.now());
    return Boolean(show?.episodes.get(season)?.length);
  }

  /* ---------- the daily check ---------- */

  /** Every followed show. Returns what could not be read. */
  async checkAll(): Promise<string[]> {
    const shows = await this.shows();
    const failed: string[] = [];
    for (const show of shows)
      await this.checkShow(show).catch((e: unknown) => failed.push(`${show.title}: ${plain(e)}`));
    // A card for a show nobody follows any more (its server was removed) is taken back.
    const keys = new Set(shows.map((s) => s.showKey));
    const waiting = await this.db
      .select()
      .from(t.seasonNews)
      .where(eq(t.seasonNews.card, "waiting"));
    for (const r of waiting)
      if (!keys.has(r.showKey)) await this.takeBack(r, "Nobody follows this show any more.");
    const s = await getSetting(this.db, "season_following");
    await setSetting(this.db, "season_following", { ...s, checkedAt: iso(this.now()) });
    return failed;
  }

  /** The seasons being waited for (approved, or monitored already): looked at every hour. */
  private async checkDue(): Promise<string[]> {
    const due = await this.db
      .select({ showKey: t.seasonNews.showKey })
      .from(t.seasonNews)
      .where(
        and(isNotNull(t.seasonNews.nextCheckAt), lte(t.seasonNews.nextCheckAt, iso(this.now()))),
      );
    if (!due.length) return [];
    const keys = new Set(due.map((r) => r.showKey));
    const failed: string[] = [];
    const followed = await this.shows();
    for (const show of followed.filter((s) => keys.has(s.showKey)))
      await this.checkShow(show).catch((e: unknown) => failed.push(`${show.title}: ${plain(e)}`));
    // A season whose show nobody follows any more is not waited for.
    const gone = [...keys].filter((k) => !followed.some((s) => s.showKey === k));
    if (gone.length)
      await this.db
        .update(t.seasonNews)
        .set({ nextCheckAt: null })
        .where(inArray(t.seasonNews.showKey, gone));
    return failed;
  }

  private async takeBack(r: Row, why: string) {
    // Marked first: a plan Hearth took back is not the owner's no.
    await this.db
      .update(t.seasonNews)
      .set({ card: "withdrawn", decidedAt: iso(this.now()), updatedAt: iso(this.now()) })
      .where(and(eq(t.seasonNews.showKey, r.showKey), eq(t.seasonNews.season, r.season)));
    if (r.jobId) await this.deps.jobs.withdraw(r.jobId, why).catch(() => undefined);
  }

  /** One show: where its next season stands now, the card if one is due, the row if it arrived. */
  async checkShow(show: FollowedShow): Promise<NextSeason> {
    const now = this.now();
    const today = this.today();
    const at = iso(now);
    const sonarrs = await this.deps.sonarrs();
    const kept = await this.db
      .select()
      .from(t.seasonNews)
      .where(eq(t.seasonNews.showKey, show.showKey));

    // Sonarr first: the one that has the show, else the first that can find it. When one does
    // not answer and none is known to have the show, nothing is decided today (the silent one
    // may well be monitoring it).
    let sonarr = sonarrs[0];
    let arr: Awaited<ReturnType<SeasonNews["sonarrFacts"]>>;
    let silent: { name: string; why: string } | undefined;
    if (show.tvdb)
      for (const x of sonarrs) {
        try {
          const got = await this.sonarrFacts(x.id, show.tvdb);
          if (got && (!arr || got.facts.inLibrary)) {
            arr = got;
            sonarr = x;
          }
          if (got?.facts.inLibrary) break;
        } catch (e) {
          silent ??= { name: x.name, why: plain(e) };
        }
      }
    if (silent && !arr?.facts.inLibrary) {
      await this.db
        .update(t.seasonNews)
        .set({ note: `${silent.name} did not answer: ${silent.why}` })
        .where(eq(t.seasonNews.showKey, show.showKey));
      throw new Error(`${silent.name} did not answer.`);
    }
    const tmdb = show.tmdb ?? arr?.tmdb;
    let tm: Awaited<ReturnType<SeasonNews["listed"]>>;
    let note: string | undefined;
    if (tmdb)
      tm = await this.listed(tmdb, today).catch(() => {
        note = "The request app did not answer, so only Sonarr's dates were used.";
        return undefined;
      });

    const facts: NextSeasonFacts = {
      lastFollowed: show.lastFollowed,
      today,
      ...(tm ? { listed: tm.listed, ...(tm.showStatus ? { showStatus: tm.showStatus } : {}) } : {}),
      ...(arr ? { sonarr: arr.facts } : {}),
      onServer: show.onServer,
      declined: kept.filter((r) => r.card === "declined").map((r) => r.season),
    };
    let decision = nextSeason(facts);
    const exists = decision.status !== "none" && decision.status !== "ended";
    const servers = await this.deps.servers();

    // Without Sonarr's count of files, a season that is out is looked for on the media servers.
    if (
      exists &&
      decision.status !== "on-disk" &&
      decision.phase === "premiered" &&
      !arr?.facts.inLibrary
    )
      for (const server of servers) {
        const place = show.places.get(server.id);
        if (!place) continue;
        if (await this.onServer(server, place, decision.season).catch(() => false)) {
          decision = { ...decision, status: "on-disk" };
          break;
        }
      }

    const had = kept.find((r) => r.season === decision.season);
    const onDisk = decision.status === "on-disk";
    const missingAt = had?.missingAt ?? (exists && !onDisk ? at : null);
    const arrivedAt = had?.arrivedAt ?? (onDisk ? at : null);
    let card = had?.card ?? null;
    let jobId = had?.jobId ?? null;
    let askedAt = had?.askedAt ?? null;
    let askedPhase = had?.askedPhase ?? null;
    let decidedAt = had?.decidedAt ?? null;
    if (decision.status === "no-sonarr" && !note)
      note = sonarr
        ? show.tvdb
          ? `${sonarr.name} cannot find this show, so it cannot be monitored there.`
          : "The media server has no TVDB id for this show, so Sonarr cannot be asked about it."
        : "No Sonarr is linked, so there is nothing to monitor it with.";

    // Older cards of this show that are still waiting (somebody finished another season since).
    for (const r of kept)
      if (r.card === "waiting" && r.season !== decision.season)
        await this.takeBack(r, "A later season of this show is the question now.");

    if (card === "waiting" && decision.status !== "ask" && had) {
      await this.takeBack(
        had,
        onDisk
          ? `Season ${decision.season} of ${show.title} is in the library already.`
          : decision.status === "monitored"
            ? `Season ${decision.season} of ${show.title} is monitored in Sonarr already.`
            : `Season ${decision.season} of ${show.title} is no longer a question.`,
      );
      card = "withdrawn";
      decidedAt = at;
    }
    if (
      sonarr &&
      show.tvdb &&
      arr &&
      decision.phase &&
      shouldAsk({
        status: decision.status,
        ...(card ? { card } : {}),
        ...(askedAt ? { askedAt: Date.parse(askedAt) } : {}),
        ...(askedPhase ? { askedPhase } : {}),
        phase: decision.phase,
        followers: show.followers.length,
        now,
      })
    ) {
      try {
        const job = await this.propose(show, decision, sonarr, today);
        jobId = job.id;
        askedAt = at;
        askedPhase = decision.phase;
        decidedAt = null;
        if (job.status === "awaiting-approval") card = "waiting";
        else {
          // Refused (Sonarr is paused, say): said on the list, asked again tomorrow.
          card = "failed";
          note = job.summary ?? "The plan was not allowed.";
        }
      } catch (e) {
        note = `The plan could not be made: ${plain(e)}`;
      }
    }

    // An approved or already monitored season that is out, or about to be, is looked for hourly.
    const tomorrow = iso(now + DAY).slice(0, 10);
    const near = decision.phase === "premiered" || (decision.airDate ?? "9999") <= tomorrow;
    const awaited = !arrivedAt && near && (decision.status === "monitored" || card === "approved");
    // In the library, but a media server has not listed it yet (its scan comes a little later).
    const settling = Boolean(
      arrivedAt && missingAt && now - Date.parse(arrivedAt) < 2 * DAY && onDisk,
    );

    const values: typeof t.seasonNews.$inferInsert = {
      showKey: show.showKey,
      season: decision.season,
      title: show.title,
      year: show.year ?? null,
      tvdb: show.tvdb ?? null,
      tmdb: tmdb ?? null,
      lastFollowed: show.lastFollowed,
      status: decision.status,
      phase: decision.phase ?? null,
      airDate: decision.airDate ?? null,
      inSonarr: decision.inSonarr,
      jobId,
      askedAt,
      askedPhase,
      card,
      decidedAt,
      missingAt,
      arrivedAt,
      note: note ?? null,
      checkedAt: at,
      nextCheckAt: awaited || settling ? iso(now + AWAIT_EVERY_MS) : null,
      updatedAt: at,
    };
    await this.db
      .insert(t.seasonNews)
      .values(values)
      .onConflictDoUpdate({ target: [t.seasonNews.showKey, t.seasonNews.season], set: values });

    // It arrived after Hearth had seen it missing: a tile on each server that has it now.
    if (
      onDisk &&
      missingAt &&
      arrivedAt &&
      now - Date.parse(arrivedAt) < (await this.settings()).rowWeeks * 7 * DAY
    )
      for (const server of servers) {
        const place = show.places.get(server.id);
        if (!place) continue;
        if (await this.hasTile(server.id, show.showKey, decision.season)) continue;
        if (!(await this.onServer(server, place, decision.season).catch(() => false))) continue;
        await this.addTile(server.id, {
          showId: place.showId,
          showKey: show.showKey,
          title: show.title,
          season: decision.season,
          at,
        });
      }
    return decision;
  }

  /** How a show is added: the library folder and quality profile the owner's series use most. */
  private async addDefaults(serviceId: string) {
    const roots = await this.deps.arrGet<{ path?: string }[]>(serviceId, "/api/v3/rootfolder");
    const profiles = await this.deps.arrGet<{ id?: number; name?: string }[]>(
      serviceId,
      "/api/v3/qualityprofile",
    );
    const series = await this.deps.arrGet<{ qualityProfileId?: number; path?: string }[]>(
      serviceId,
      "/api/v3/series",
    );
    const most = <K>(xs: (K | undefined)[]) => {
      const m = new Map<K, number>();
      for (const x of xs) if (x !== undefined) m.set(x, (m.get(x) ?? 0) + 1);
      return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    };
    const paths = (Array.isArray(roots) ? roots : [])
      .map((r) => r.path)
      .filter(Boolean) as string[];
    const list = Array.isArray(series) ? series : [];
    const root = most(list.map((s) => paths.find((p) => (s.path ?? "").startsWith(p)))) ?? paths[0];
    const ids = (Array.isArray(profiles) ? profiles : []).filter((p) => positive(p.id));
    const profileId =
      most(
        list.map((s) => positive(s.qualityProfileId)).filter((id) => ids.some((p) => p.id === id)),
      ) ?? ids[0]?.id;
    if (!root || !profileId) return undefined;
    return {
      root,
      profileId,
      profile: ids.find((p) => p.id === profileId)?.name ?? "its usual quality",
    };
  }

  /**
   * The approval card: the owner's own plan, so it always waits for them. Monitor the season in
   * Sonarr (the show is added first, monitoring nothing, when Sonarr has not got it), then search
   * for it when it has aired.
   */
  private async propose(
    show: FollowedShow,
    d: NextSeason,
    sonarr: { id: string; name: string },
    today: string,
  ): Promise<Job> {
    const tvdbId = show.tvdb!;
    const steps: JobStepInput[] = [];
    let add: { root: string; profile: string } | undefined;
    if (!d.inSonarr) {
      const how = await this.addDefaults(sonarr.id);
      if (!how)
        throw new Error(
          `${sonarr.name} has no library folder or quality profile to add a show with.`,
        );
      add = { root: how.root, profile: how.profile };
      steps.push({
        kind: "app-arr-create",
        serviceId: sonarr.id,
        params: {
          resource: "series",
          body: JSON.stringify({
            tvdbId,
            qualityProfileId: how.profileId,
            rootFolderPath: how.root,
            monitor: "none",
            searchForMissingEpisodes: false,
          }),
        },
      });
    }
    const pending: StepParams = d.inSonarr ? {} : { afterAdd: true };
    steps.push({
      kind: "app-sonarr-set-monitored",
      serviceId: sonarr.id,
      params: { tvdbId, seasonNumber: d.season, monitored: true, ...pending },
    });
    if (d.phase === "premiered")
      steps.push({
        kind: "app-arr-command",
        serviceId: sonarr.id,
        params: { command: "SeasonSearch", tvdbId, seasonNumber: d.season, ...pending },
      });
    const words = seasonCard({
      title: show.title,
      followers: show.followers,
      lastFollowed: show.lastFollowed,
      season: d.season,
      phase: d.phase ?? "announced",
      ...(d.airDate ? { airDate: d.airDate } : {}),
      today,
      inSonarr: d.inSonarr,
      ...(add ? { add } : {}),
    });
    return this.deps.jobs.create({ ...words, steps, requestedBy: "you" });
  }

  /* ---------- the card follows its plan ---------- */

  private async followCards(): Promise<void> {
    const waiting = await this.db
      .select()
      .from(t.seasonNews)
      .where(eq(t.seasonNews.card, "waiting"));
    const again = new Set<string>();
    for (const r of waiting) {
      const job = r.jobId ? await this.deps.jobs.get(r.jobId).catch(() => undefined) : undefined;
      const at = iso(this.now());
      let set: Partial<typeof t.seasonNews.$inferInsert> | undefined;
      if (!job) set = { card: "failed", note: "Its plan is gone.", decidedAt: at };
      else if (job.status === "awaiting-approval" || job.status === "running") continue;
      else if (job.status === "succeeded") {
        set = { card: "approved", decidedAt: at, note: null };
        again.add(r.showKey);
      }
      // The owner's no: remembered for this season. A plan taken back some other way is not a
      // no (one Hearth took back itself is marked before it is withdrawn).
      else if (job.status === "cancelled")
        set = /^You declined/.test(job.summary ?? "")
          ? { card: "declined", status: "declined", decidedAt: at }
          : { card: "withdrawn", decidedAt: at };
      else if (job.status === "expired") set = { card: "expired", decidedAt: at };
      else
        set = {
          card: "failed",
          decidedAt: at,
          note: (job.summary ?? "The plan did not finish.").slice(0, 300),
        };
      await this.db
        .update(t.seasonNews)
        .set({ ...set, updatedAt: at })
        .where(and(eq(t.seasonNews.showKey, r.showKey), eq(t.seasonNews.season, r.season)));
    }
    // An approved season: read Sonarr again now, and start looking for it.
    if (again.size)
      for (const show of (await this.shows()).filter((s) => again.has(s.showKey)))
        await this.checkShow(show).catch(() => undefined);
  }

  /* ---------- the New seasons row ---------- */

  private async rowOf(serviceId: string): Promise<RowRow | undefined> {
    return this.db.select().from(t.seasonRows).where(eq(t.seasonRows.serviceId, serviceId)).get();
  }

  private async writeRow(serviceId: string, set: Partial<typeof t.seasonRows.$inferInsert>) {
    const at = iso(this.now());
    await this.db
      .insert(t.seasonRows)
      .values({ serviceId, tiles: [], ...set, updatedAt: at })
      .onConflictDoUpdate({ target: t.seasonRows.serviceId, set: { ...set, updatedAt: at } });
  }

  private async hasTile(serviceId: string, showKey: string, season: number) {
    const r = await this.rowOf(serviceId);
    return Boolean(r?.tiles.some((x) => x.showKey === showKey && x.season === season));
  }

  private async addTile(serviceId: string, tile: NewSeasonTile) {
    const r = await this.rowOf(serviceId);
    await this.writeRow(serviceId, { tiles: [...(r?.tiles ?? []), tile] });
  }

  private async enabled(server: FollowServer, row: RowRow | undefined) {
    if (row?.enabled !== null && row?.enabled !== undefined) return row.enabled;
    return this.deps.homeRowsSetUp(server).catch(() => false);
  }

  /** The owner's switch for one server. Off takes Hearth's row and collection away again. */
  async setRow(serviceId: string, enabled: boolean): Promise<void> {
    const server = (await this.deps.servers()).find((s) => s.id === serviceId);
    if (!server) throw new Error("That media server is not one Hearth reads followers from.");
    await this.writeRow(serviceId, { enabled });
    await this.publishRow(server, true);
  }

  /** How many weeks a show stays in the row. */
  async setWeeks(weeks: number): Promise<void> {
    if (!Number.isInteger(weeks) || weeks < NEW_SEASONS.minWeeks || weeks > NEW_SEASONS.maxWeeks)
      throw new Error(
        `A show stays in the row for ${NEW_SEASONS.minWeeks} to ${NEW_SEASONS.maxWeeks} weeks.`,
      );
    const s = await getSetting(this.db, "season_following");
    await setSetting(this.db, "season_following", { ...s, rowWeeks: weeks });
    await this.publishRows();
  }

  /** Every server's row as it should be now. Returns what could not be done. */
  async publishRows(): Promise<string[]> {
    const failed: string[] = [];
    const known = await this.deps.known?.();
    if (known)
      await (known.length
        ? this.db.delete(t.seasonRows).where(notInArray(t.seasonRows.serviceId, known))
        : this.db.delete(t.seasonRows));
    for (const server of await this.deps.servers()) {
      const out = await this.publishRow(server, false).catch((e: unknown) => plain(e));
      if (typeof out === "string") failed.push(`${server.name}: ${out}`);
    }
    return failed;
  }

  /**
   * One server's row: the shows whose new season arrived in the last weeks, newest first. Left
   * alone when nothing changed. A show that has been there long enough leaves; with none left,
   * what Hearth made for the row is removed.
   */
  private async publishRow(server: FollowServer, force: boolean): Promise<void> {
    const now = this.now();
    const row = await this.rowOf(server.id);
    const weeks = (await this.settings()).rowWeeks;
    const on = await this.enabled(server, row);
    const live = rowTiles(row?.tiles ?? [], now, weeks);
    // Old tiles are forgotten once they have left the row.
    const kept = (row?.tiles ?? []).filter((x) => Date.parse(x.at) > now - weeks * 7 * DAY);
    if (row && kept.length !== row.tiles.length) await this.writeRow(server.id, { tiles: kept });
    const want = on ? live.map((x) => x.showId) : [];
    const placed = row?.placed ?? {};
    const have = placed.titles ?? [];
    const made = Boolean(placed.collectionId || Object.keys(placed.plex ?? {}).length);
    if (!want.length && !made) return;
    const same = want.join("|") === have.join("|");
    if (same && row?.ok !== false && !force) return;
    // A row that would not go on is tried again after an hour, not every few minutes.
    if (
      !force &&
      row?.ok === false &&
      row.lastRunAt &&
      now - Date.parse(row.lastRunAt) < ROW_RETRY_MS
    )
      return;

    const at = iso(now);
    try {
      let problems: string[];
      let next: NonNullable<RowRow["placed"]>;
      let titles = want;
      if (server.app === "plex") {
        const libs = want.length
          ? await this.deps.plexLibraries(server.id)
          : new Map<string, string>();
        // A show that left the library has no place in the row.
        titles = want.filter((id) => libs.has(id));
        const byLib = new Map<string, string[]>();
        for (const id of titles)
          byLib.set(libs.get(id)!, [...(byLib.get(libs.get(id)!) ?? []), id]);
        const rows: ManagedRow[] = [...byLib].map(([libraryId, ids]) => ({
          key: `new-seasons|${libraryId}`,
          libraryId,
          kind: "show",
          name: NEW_SEASONS.rowName,
          titles: ids,
          ...(placed.plex?.[libraryId]
            ? { collectionKey: placed.plex[libraryId].collectionKey }
            : {}),
          shared: true,
          ordered: true,
          keepPlace: true,
        }));
        const drop = Object.entries(placed.plex ?? {})
          .filter(([lib]) => !byLib.has(lib))
          .map(([libraryId, v]) => ({ libraryId, collectionKey: v.collectionKey }));
        const res = await this.deps.plexPublish(server.id, rows, drop);
        problems = res.problems;
        const plex: Record<string, { collectionKey: string; hubId: string }> = {};
        for (const r of rows) {
          const p = res.placed[r.key] ?? placed.plex?.[r.libraryId];
          if (p) plex[r.libraryId] = { collectionKey: p.collectionKey, hubId: p.hubId };
        }
        // One that could not be removed stays known, so the next run tries again.
        if (problems.length) for (const d of drop) plex[d.libraryId] = placed.plex![d.libraryId]!;
        next = { ...(Object.keys(plex).length ? { plex } : {}) };
      } else {
        const res = await this.deps.jellyfinChange(
          server.id,
          "keep the New seasons row (season following)",
          (call) =>
            publishCollectionRow(call, {
              name: NEW_SEASONS.rowName,
              titles: want,
              placed,
              emby: server.app === "emby",
            }),
        );
        problems = res.problems;
        next = res.placed;
      }
      const ok = problems.length === 0;
      const n = titles.length;
      const result = ok
        ? n
          ? `${n} show${n === 1 ? "" : "s"} in the row (read back).`
          : "Nothing new now, so the row is off the server."
        : problems.slice(0, 3).join(" ");
      await this.writeRow(server.id, {
        placed: { ...next, ...(ok ? { titles: want } : { titles: have }) },
        lastRunAt: at,
        lastResult: result,
        ok,
      });
      await this.deps
        .audit?.(
          n ? "New seasons row: kept up to date" : "New seasons row: taken off (nothing new)",
          server.id,
          { shows: live.filter((x) => titles.includes(x.showId)).map((x) => x.title), ok, result },
        )
        .catch(() => undefined);
      if (!ok) throw new Error(result);
    } catch (e) {
      const cur = await this.rowOf(server.id);
      if (cur?.lastRunAt !== at)
        await this.writeRow(server.id, {
          lastRunAt: at,
          lastResult: `The row could not be updated: ${plain(e)}`,
          ok: false,
        });
      throw e;
    }
  }

  /* ---------- what the owner sees ---------- */

  /**
   * Each followed show's next season and each server's row. `names`: who finished the season
   * before, for the owner's own list; left out of the view Ember may read.
   */
  async view(names: boolean): Promise<SeasonNewsView> {
    const today = this.today();
    const shows = await this.shows();
    const rows = shows.length
      ? await this.db
          .select()
          .from(t.seasonNews)
          .where(
            inArray(
              t.seasonNews.showKey,
              shows.map((s) => s.showKey),
            ),
          )
      : [];
    const out: SeasonShowStatus[] = [];
    for (const show of shows) {
      // The season after the last one followed, as last checked; an older row is about a season
      // since finished, or one that turned out not to be the next.
      const r = rows
        .filter((x) => x.showKey === show.showKey && x.season > show.lastFollowed)
        .sort((a, b) => b.checkedAt.localeCompare(a.checkedAt) || a.season - b.season)[0];
      const base = {
        showKey: show.showKey,
        title: show.title,
        ...(show.year ? { year: show.year } : {}),
        lastFollowed: show.lastFollowed,
        ...(names ? { followers: show.followers } : {}),
      };
      if (!r) {
        out.push({
          ...base,
          season: show.lastFollowed + 1,
          status: "none",
          words: "Not checked yet",
          state: "Hearth looks once a day",
          checkedAt: "",
        });
        continue;
      }
      const card = r.card && r.card !== "withdrawn" ? r.card : undefined;
      out.push({
        ...base,
        season: r.season,
        status: r.status,
        ...(r.phase ? { phase: r.phase } : {}),
        ...(r.airDate ? { airDate: r.airDate } : {}),
        words: seasonWords(
          {
            season: r.season,
            status: r.status,
            ...(r.phase ? { phase: r.phase } : {}),
            ...(r.airDate ? { airDate: r.airDate } : {}),
          },
          today,
        ),
        state: seasonState(r.status, card),
        ...(card ? { card } : {}),
        ...(card === "waiting" && r.jobId ? { jobId: r.jobId } : {}),
        ...(r.note ? { note: r.note } : {}),
        checkedAt: r.checkedAt,
      });
    }
    // What needs the owner first, then what is coming, then the rest.
    const rank = (s: SeasonShowStatus) =>
      s.card === "waiting"
        ? 0
        : s.status === "ask"
          ? 1
          : s.status === "monitored"
            ? 2
            : s.status === "on-disk"
              ? 3
              : s.status === "none" || s.status === "ended"
                ? 5
                : 4;
    out.sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title));

    const settings = await this.settings();
    const servers = await this.deps.servers();
    const stored = servers.length
      ? await this.db
          .select()
          .from(t.seasonRows)
          .where(
            inArray(
              t.seasonRows.serviceId,
              servers.map((s) => s.id),
            ),
          )
      : [];
    const now = this.now();
    const serverRows: NewSeasonsRow[] = [];
    for (const server of servers) {
      const r = stored.find((x) => x.serviceId === server.id);
      const chosen = r?.enabled !== null && r?.enabled !== undefined;
      serverRows.push({
        serviceId: server.id,
        name: server.name,
        app: server.app,
        enabled: await this.enabled(server, r),
        chosen,
        // An Emby too old for home rows of its own says so once Hearth has tried.
        where: rowPlace(
          server.app,
          !(server.app === "emby" && r?.placed?.collectionId && !r.placed.sections),
        ),
        tiles: rowTiles(r?.tiles ?? [], now, settings.rowWeeks).map((x) => ({
          ...x,
          until: iso(Date.parse(x.at) + settings.rowWeeks * 7 * DAY),
        })),
        ...(r?.lastRunAt ? { lastRunAt: r.lastRunAt } : {}),
        ...(r?.lastResult ? { lastResult: r.lastResult } : {}),
        ...(r?.ok !== null && r?.ok !== undefined ? { ok: r.ok } : {}),
      });
    }
    return {
      shows: out,
      rows: serverRows,
      rowWeeks: settings.rowWeeks,
      sonarr: (await this.deps.sonarrs().catch(() => [])).length > 0,
      ...(settings.checkedAt ? { checkedAt: settings.checkedAt } : {}),
    };
  }
}
