import type { SeasonFollowState } from "./season-follow";

/**
 * Season following, part 3 (docs/design/SEASON_FOLLOWING.md): stale shows. Once a week, and when
 * a drive Hearth watches runs low, Hearth looks for shows nobody is watching and lays them out
 * in ONE Forge sheet for the owner: untick to keep, choose what goes, approve one plan. The rules
 * here are pure: the server gathers what Sonarr, the request app and part 1's table say, these
 * decide whether a show is stale and what the sheet suggests. No AI is involved, and nothing is
 * ever removed without the owner's approval of that plan.
 */

export const STALE_SHOWS = {
  /** A requested show nobody started this many days after it was added. */
  neverStartedDays: 90,
  /** A show somebody started, with no play by anyone for this many days. */
  droppedDays: 90,
  minDays: 30,
  maxDays: 365,
  /** A show added (or asked for again) this recently is never stale. */
  graceDays: 30,
  minGraceDays: 7,
  maxGraceDays: 180,
  /** A watched drive with less than this share free opens a review (0: never for low space). */
  lowSpacePercent: 10,
  maxLowSpacePercent: 50,
  /** The usual look, in days. */
  everyDays: 7,
  /** The most shows on one sheet (the biggest first); the rest wait for the next one. */
  maxShows: 50,
} as const;

export interface StaleSettings {
  neverStartedDays: number;
  droppedDays: number;
  graceDays: number;
  lowSpacePercent: number;
}

const whole = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n);

/** The owner's settings, each kept inside its range (anything else: the default). */
export function staleSettings(s: Partial<StaleSettings> | undefined): StaleSettings {
  const within = (v: unknown, min: number, max: number, fallback: number) =>
    whole(v) && v >= min && v <= max ? v : fallback;
  const S = STALE_SHOWS;
  return {
    neverStartedDays: within(s?.neverStartedDays, S.minDays, S.maxDays, S.neverStartedDays),
    droppedDays: within(s?.droppedDays, S.minDays, S.maxDays, S.droppedDays),
    graceDays: within(s?.graceDays, S.minGraceDays, S.maxGraceDays, S.graceDays),
    lowSpacePercent: within(s?.lowSpacePercent, 0, S.maxLowSpacePercent, S.lowSpacePercent),
  };
}

/**
 * never-started: asked for (the request app or the Request line), and nobody on any server has
 * played any of it since it was added.
 * dropped: somebody started it, nobody has played it for a long while, and nobody finished the
 * latest season the library has.
 */
export type StaleReason = "never-started" | "dropped";

/**
 * What the owner can do with a stale show:
 *
 * - whole: remove the show from Sonarr and delete its files.
 * - seasons: delete the files of the seasons nobody reached, and stop monitoring those seasons.
 * - files: delete its files and keep the show listed in Sonarr, not monitored.
 * - keep: leave it alone, and never suggest it again (until undone in the Kept list).
 */
export type StaleAction = "whole" | "seasons" | "files";
export type StaleChoice = StaleAction | "keep";

/** Why a show is not stale. */
export type NotStaleWhy =
  /** Nothing on disk: there is nothing to get back. */
  | "no-files"
  /** The owner marked it Keep. */
  | "kept"
  /** Sonarr is downloading some of it now. */
  | "downloading"
  /** A new season of it waits for the owner's OK, or was approved (part 2). */
  | "season-card"
  /** Added, or asked for again, within the grace period. */
  | "grace"
  /** Nobody can say when it was added. */
  | "unknown-age"
  /** Somebody is partway through a season (a play in the last 60 days). */
  | "watching"
  /** Somebody played some of it within the dropped period. */
  | "recent-play"
  /** Somebody finished the latest season the library has: they are waiting for the next one. */
  | "finished-latest"
  /** Nobody started it, and nobody asked for it: the owner added it by hand. */
  | "not-requested"
  /** Asked for and not started, but not for long enough yet. */
  | "too-soon";

/** One account's standing in one season, with nobody's name: the key only tells accounts apart. */
export interface StalePlay {
  account: string;
  season: number;
  state: SeasonFollowState;
  /** The account's latest play in the season (ms). */
  lastPlayedAt: number;
  /** The episodes of the season this account has watched. */
  episodes: number[];
}

export interface StaleFacts {
  now: number;
  settings: Pick<StaleSettings, "neverStartedDays" | "droppedDays" | "graceDays">;
  /** When Sonarr got the show (ms). */
  addedAt?: number;
  /** Asked for through the request app or the Request line, and when it was last asked for. */
  requested: boolean;
  requestedAt?: number;
  /** What its files take on disk. */
  bytes: number;
  /** The seasons with a file (never the specials), and what each takes. */
  seasons: { number: number; bytes: number }[];
  kept: boolean;
  downloading: boolean;
  /** A part 2 card for a new season of it is waiting or was approved. */
  seasonCard: boolean;
  /** Every account's standing, on every media server. Empty: nobody has played any of it. */
  plays: StalePlay[];
}

export interface StaleVerdict {
  stale: boolean;
  reason?: StaleReason;
  why?: NotStaleWhy;
  /** What the sheet suggests for a stale show. */
  action?: StaleAction;
  /** How many accounts played any of it, the latest play, and the episodes anybody watched. */
  accounts: number;
  lastPlayedAt?: number;
  episodesWatched: number;
  /**
   * Seasons with files that nobody has played any of, and what they take. Empty when nobody
   * started the show at all (then it is the whole show, or its files, that go).
   */
  unreached: number[];
  unreachedBytes: number;
}

const DAY = 86_400_000;

/**
 * Whether a show is stale, and what the sheet suggests.
 *
 * Never stale: nothing on disk, marked Keep, downloading now, a new season waiting for the
 * owner's OK or approved, added or asked for again within the grace period, anybody partway
 * through it, any play within the dropped period, or somebody who finished the latest season the
 * library has (they follow the show, and are waiting for more).
 *
 * Stale otherwise when (a) it was asked for and nobody has started it since it was added, the
 * never-started days ago or longer, or (b) somebody started it and everyone stopped.
 *
 * The suggestion: the seasons nobody reached when somebody watched some of it (the whole show
 * when every season on disk was started by someone), the whole show when nobody started it.
 */
export function staleShow(f: StaleFacts): StaleVerdict {
  const plays = f.plays.filter((p) => p.season >= 1 && p.episodes.length > 0);
  const watched = new Set<string>();
  for (const p of plays) for (const e of p.episodes) watched.add(`${p.season}:${e}`);
  const reached = new Set(plays.map((p) => p.season));
  // Only when somebody started the show: with nobody watching any of it, every season is one
  // nobody reached, and "the seasons nobody reached" would just be all of it.
  const unreachedSeasons = plays.length
    ? f.seasons.filter((s) => s.number >= 1 && !reached.has(s.number))
    : [];
  const lastPlayedAt = plays.length ? Math.max(...plays.map((p) => p.lastPlayedAt)) : undefined;
  const base = {
    accounts: new Set(plays.map((p) => p.account)).size,
    ...(lastPlayedAt !== undefined ? { lastPlayedAt } : {}),
    episodesWatched: watched.size,
    unreached: unreachedSeasons.map((s) => s.number).sort((a, b) => a - b),
    unreachedBytes: unreachedSeasons.reduce((n, s) => n + s.bytes, 0),
  };
  const no = (why: NotStaleWhy): StaleVerdict => ({ ...base, stale: false, why });

  if (!(f.bytes > 0)) return no("no-files");
  if (f.kept) return no("kept");
  if (f.downloading) return no("downloading");
  if (f.seasonCard) return no("season-card");
  const grace = f.settings.graceDays * DAY;
  if (f.addedAt === undefined || !Number.isFinite(f.addedAt)) return no("unknown-age");
  if (f.now - f.addedAt < grace) return no("grace");
  if (f.requestedAt !== undefined && f.now - f.requestedAt < grace) return no("grace");

  if (!plays.length) {
    if (!f.requested) return no("not-requested");
    if (f.now - f.addedAt < f.settings.neverStartedDays * DAY) return no("too-soon");
    return { ...base, stale: true, reason: "never-started", action: "whole" };
  }
  if (plays.some((p) => p.state === "watching")) return no("watching");
  if (f.now - lastPlayedAt! < f.settings.droppedDays * DAY) return no("recent-play");
  const latest = Math.max(0, ...f.seasons.map((s) => s.number));
  if (plays.some((p) => p.state === "following" && p.season >= latest))
    return no("finished-latest");
  return {
    ...base,
    stale: true,
    reason: "dropped",
    action: base.unreached.length ? "seasons" : "whole",
  };
}

/** What an action gets back, as the sheet counts it. */
export function staleReclaim(
  action: StaleChoice | undefined,
  show: { bytes: number; unreachedBytes: number },
): number {
  if (action === "whole" || action === "files") return show.bytes;
  if (action === "seasons") return show.unreachedBytes;
  return 0;
}

/** The choices on the sheet, in the owner's words. */
export const STALE_ACTION_WORDS: Record<StaleChoice, string> = {
  whole: "Remove the whole show",
  seasons: "Remove the seasons nobody reached",
  files: "Remove the files, keep it in Sonarr",
  keep: "Keep",
};

/** What each choice does, said once under the row. */
export function staleActionDetail(action: StaleChoice, unreached: number[]): string {
  if (action === "whole") return "Sonarr removes the show and deletes its files.";
  if (action === "files")
    return "Its files are deleted. The show stays listed in Sonarr, not monitored.";
  if (action === "seasons")
    return `${seasonList(unreached)} ${unreached.length === 1 ? "is" : "are"} deleted and no longer monitored. The rest stays.`;
  return "Kept. Hearth will not suggest it again.";
}

/** "Season 2", "Seasons 2 and 3", "Seasons 2, 3 and 4". */
export function seasonList(numbers: number[]): string {
  const n = [...numbers].sort((a, b) => a - b);
  if (!n.length) return "No season";
  if (n.length === 1) return `Season ${n[0]}`;
  return `Seasons ${n.slice(0, -1).join(", ")} and ${n.at(-1)}`;
}

/** "Requested, never started" or "Nobody is watching it any more". */
export const STALE_REASON_WORDS: Record<StaleReason, string> = {
  "never-started": "Requested, never started",
  dropped: "Everyone stopped watching",
};

/* ---------- the low-space trigger ---------- */

export interface WatchedDrive {
  label: string;
  mount: string;
  totalTb: number;
  usedTb: number;
}

export interface LowDrive {
  label: string;
  mount: string;
  /** Free space as a whole percent of the drive. */
  freePercent: number;
}

/** The watched drives with less than `percent` free (none when the threshold is 0). */
export function lowDrives(drives: WatchedDrive[], percent: number): LowDrive[] {
  if (!(percent > 0)) return [];
  const out: LowDrive[] = [];
  for (const d of drives) {
    if (!(d.totalTb > 0) || !Number.isFinite(d.usedTb)) continue;
    const free = Math.max(0, ((d.totalTb - d.usedTb) / d.totalTb) * 100);
    if (free < percent) out.push({ label: d.label, mount: d.mount, freePercent: Math.floor(free) });
  }
  return out;
}

/** What Hearth remembers about each low drive: how many looks in a row, and whether it fired. */
export type LowSpaceMemory = Record<string, { looks: number; fired: boolean }>;

/**
 * Whether low space opens a review now. A drive must read low on two looks in a row (one bad
 * reading never does it), and opens one review each time it drops below the line: not again
 * until it has been back above it.
 */
export function lowSpaceTrigger(
  memory: LowSpaceMemory | undefined,
  low: LowDrive[],
): { fire: LowDrive[]; memory: LowSpaceMemory } {
  const next: LowSpaceMemory = {};
  const fire: LowDrive[] = [];
  for (const d of low) {
    const was = memory?.[d.mount];
    const looks = (was?.looks ?? 0) + 1;
    const due = looks >= 2 && !was?.fired;
    if (due) fire.push(d);
    next[d.mount] = { looks: Math.min(looks, 2), fired: Boolean(was?.fired) || due };
  }
  return { fire, memory: next };
}

/* ---------- what the owner sees ---------- */

/** A show the owner marked Keep. */
export interface StaleKept {
  showKey: string;
  title: string;
  year?: number;
  at: string;
}

/** The Stale shows part of the Season followers card. */
export interface StaleShowsView {
  settings: StaleSettings;
  kept: StaleKept[];
  /** When Hearth last looked, and what it found, in words. */
  lastLookAt?: string;
  lastResult?: string;
  /** The review waiting in the Forge, when there is one. */
  sheet?: { workspaceId: string; shows: number; bytes: number };
  /** Whether a Sonarr is linked (without one there is nothing to look at). */
  sonarr: boolean;
  /** Watched drives below the low-space line now. */
  low: LowDrive[];
}

/** What the sheet's Approve made: the plan, and what was left out and why. */
export interface StaleApproveResult {
  jobId?: string;
  /** What the plan does, a line per show. */
  summary: string[];
  /** Shows left out of the plan (watched since, downloading now), in words. */
  left: string[];
}
