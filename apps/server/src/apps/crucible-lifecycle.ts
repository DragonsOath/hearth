import {
  CRUCIBLE_QUALITIES,
  DEFAULT_LIFECYCLE,
  DEFAULT_LIFECYCLE_SETTINGS,
  PROTECT_TAG,
  QUALITY_WORDS,
  arrTitle,
  qualityOfResolution,
  rowProfileName,
  watchedStepOf,
  type CrucibleLifecycle,
  type CrucibleQuality,
  type CrucibleRow,
  type CrucibleSetup,
  type CrucibleStep,
  type LifecycleEvent,
  type LifecycleReport,
  type LifecycleSettings,
  type LifecycleTitle,
  type LifecycleTotals,
  type ShrinkItem,
} from "@dragon-control/core";
import type { DbHandle } from "../db/client";
import { recordAudit } from "../store/audit";
import { getSetting, setSetting } from "../store/settings";
import type { Arr } from "./crucible-apply";
import type { Watched } from "./crucible-watched";

/**
 * First-Watch Quality (owner, 12-02): keep premium storage for movies nobody has experienced yet.
 * One lifecycle per Crucible rule:
 * - Unwatched, a movie aims for the rule's first step: Radarr upgrades it, and Hearth searches
 *   once in a while in case Radarr missed a copy.
 * - Once its first watch is done (everyone in the household, the requester, or one person, as
 *   chosen), it keeps a smaller step of the same rule: after a wait and notice (or the owner's
 *   approval), Hearth grabs a copy that fits, checks it, has Radarr put it in place (the bigger copy
 *   goes into Radarr's recycle bin), checks it again, and from then on it isn't upgraded back
 *   (Hearth unmonitors it; monitored again by hand, it's left alone).
 * - When watching can't be read or attributed, nothing is shrunk: quality is kept.
 * Every change has a reason, in the history and the audit log.
 */

type Json = Record<string, unknown>;
type Service = { id: string; name: string; localUrl: string };
const DAY = 86_400_000;
/** Searches for a better copy of an unwatched movie: once at lookAfterDays, then this often. */
const LOOK_EVERY_DAYS = 30;
/** Searches a day for unwatched movies (kind to indexers). */
const LOOKS_PER_DAY = 10;
/** Shrink searches per pass. */
const GRABS_PER_PASS = 3;
/** A grabbed copy that hasn't arrived in this long is given up on (and another tried). */
const GRAB_TIMEOUT_DAYS = 3;
const MAX_ATTEMPTS = 3;
const EVENTS_KEPT = 60;
/** The household, when not chosen: everyone who watched a movie in this many days. */
const ACTIVE_DAYS = 180;

export type LifecycleShrink = ShrinkItem & {
  guid?: string;
  indexerId?: number;
  approved?: boolean;
  keepAudio?: CrucibleLifecycle["keepAudio"];
};
type Named = { movieId: number; title: string; reason?: string };

export interface LifecycleState {
  checkedAt?: string;
  source?: string;
  problem?: string;
  /** Every watch server answered last time (shrinks only move on when they did). */
  watchOk?: boolean;
  people: string[];
  householdNow: string[];
  /** Movies Hearth unmonitored because they've been watched, per Radarr. */
  frozen: Record<string, number[]>;
  /** Left exactly as they are: the owner's choice, or after something else changed them. */
  leftAlone: Record<string, Named[]>;
  /** Never shrunk (the panel's Protected list). */
  protected: Record<string, Named[]>;
  /** When each unwatched movie was last searched for, per Radarr (movie id: ISO date). */
  looked: Record<string, Record<string, string>>;
  /** Each First-Watch movie's file quality last time, to notice an upgrade. */
  files: Record<string, Record<string, CrucibleQuality>>;
  /** Movies Hearth made smaller, and when. */
  shrunk: Record<string, Record<string, string>>;
  shrinks: LifecycleShrink[];
  events: LifecycleEvent[];
  titles: LifecycleTitle[];
  totals: LifecycleTotals;
  recycleBin: Record<string, boolean>;
  freeGB: Record<string, number>;
}

/** A fresh empty state each time (never a shared object: it is changed in place). */
const empty = (): LifecycleState => ({
  people: [],
  householdNow: [],
  frozen: {},
  leftAlone: {},
  protected: {},
  looked: {},
  files: {},
  shrunk: {},
  shrinks: [],
  events: [],
  titles: [],
  totals: { reclaimedGB: 0, shrunk: 0, upgraded: 0, months: {} },
  recycleBin: {},
  freeGB: {},
});

/** Higher is better (4K highest). */
export const rank = (q: CrucibleQuality | undefined) =>
  q ? CRUCIBLE_QUALITIES.length - CRUCIBLE_QUALITIES.indexOf(q) : 0;
const gb = (bytes: unknown) =>
  Number(bytes) > 0 ? Math.round((Number(bytes) / 1024 ** 3) * 10) / 10 : undefined;
const round = (n: number) => Math.round(n * 10) / 10;
const titleOf = (m: Json) => `${String(m.title)}${m.year ? ` (${String(m.year)})` : ""}`;
const sized = (q: CrucibleQuality | undefined, size: number | undefined) =>
  `${q ? QUALITY_WORDS[q] : "its copy"}${size !== undefined ? ` (${size} GB)` : ""}`;
const stepWords = (s: CrucibleStep) =>
  `${QUALITY_WORDS[s.quality]}${s.maxGB === null ? "" : ` up to ${s.maxGB} GB`}`;
const inDays = (ms: number) => {
  const d = Math.max(1, Math.ceil(ms / DAY));
  return `${d} day${d === 1 ? "" : "s"}`;
};

/** A copy's audio, from Radarr's read of the file (and its name, as a fallback). */
function audioOf(file: Json | undefined): { atmos: boolean; channels?: number } {
  const mi = (file?.mediaInfo ?? {}) as Json;
  const text = `${String(mi.audioCodec ?? "")} ${String(mi.audioAdditionalFeatures ?? "")} ${String(file?.sceneName ?? "")} ${String(file?.relativePath ?? "")}`;
  const ch = Number(mi.audioChannels);
  return {
    atmos: /atmos|\bJOC\b/i.test(text),
    ...(Number.isFinite(ch) && ch > 0 ? { channels: ch } : {}),
  };
}

/** A watched copy is bigger than the step it keeps, by enough to be worth replacing. */
export function needsShrink(
  q: CrucibleQuality | undefined,
  sizeGB: number | undefined,
  keep: CrucibleStep,
  minSavingsGB = DEFAULT_LIFECYCLE.minSavingsGB ?? 0,
): boolean {
  if (!q) return false;
  const target = keep.maxGB ?? (sizeGB !== undefined ? sizeGB / 3 : undefined);
  const saves = sizeGB !== undefined && target !== undefined ? sizeGB - target : undefined;
  if (saves !== undefined && saves < minSavingsGB) return false;
  if (rank(q) > rank(keep.quality)) return true;
  return (
    q === keep.quality && keep.maxGB !== null && sizeGB !== undefined && sizeGB > keep.maxGB * 1.1
  );
}

/** Rejections that only say "it isn't an upgrade" (a smaller copy always is turned down so). */
const DOWNGRADE_ONLY =
  /existing file|cutoff|not an upgrade|upgrade for existing|not wanted in profile|already been met|is not an upgrade/i;
const PRE_RELEASE = /\b(cam|telesync|telecine|workprint|dvdscr|regional|hdcam|hdts)\b/i;
const SURROUND = /\b(5\.1|7\.1|Atmos|TrueHD|DTS|DDP?\+?[ .]?5|E-?AC-?3|AC-?3|DD\+)\b/i;
const rejectionText = (r: unknown) =>
  typeof r === "string" ? r : String((r as Json)?.reason ?? (r as Json)?.message ?? "");

/**
 * The copy a watched movie shrinks to: the step's quality, within its size, saving at least
 * minSavingsGB, keeping the audio asked for, turned down by nothing but "not an upgrade". Best
 * score first, then the largest that fits (the better encode), then the most seeders.
 */
export function pickSmaller(
  releases: Json[],
  keep: CrucibleStep,
  currentGB: number | undefined,
  opts: { minSavingsGB?: number; keepAudio?: CrucibleLifecycle["keepAudio"] } = {},
): Json | undefined {
  const fits = releases.filter((r) => {
    const q = qualityOfResolution(
      Number((r.quality as { quality?: { resolution?: number } })?.quality?.resolution),
    );
    const size = gb(r.size);
    const title = String(r.title ?? "");
    if (q !== keep.quality || size === undefined) return false;
    if (keep.maxGB !== null && size > keep.maxGB) return false;
    if (currentGB !== undefined && size > currentGB * 0.8) return false;
    if (currentGB !== undefined && currentGB - size < (opts.minSavingsGB ?? 0)) return false;
    if (PRE_RELEASE.test(title)) return false;
    if (opts.keepAudio === "atmos" && !/\bAtmos\b/i.test(title)) return false;
    if (opts.keepAudio === "surround" && !SURROUND.test(title)) return false;
    if (r.downloadAllowed === false) return false;
    const other = ((r.rejections as unknown[]) ?? [])
      .map(rejectionText)
      .filter((x) => !DOWNGRADE_ONLY.test(x));
    return other.length === 0;
  });
  return fits.sort(
    (a, b) =>
      Number(b.customFormatScore ?? 0) - Number(a.customFormatScore ?? 0) ||
      Number(b.size ?? 0) - Number(a.size ?? 0) ||
      Number(b.seeders ?? 0) - Number(a.seeders ?? 0),
  )[0];
}

/** "1:52:03" or "01:52:03.12" in seconds. */
export function runSeconds(x: unknown): number | undefined {
  const m = /^(\d+):(\d{1,2}):(\d{1,2})/.exec(String(x ?? ""));
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : undefined;
}

/**
 * The replacement checked after import, by Radarr's own read of the file: the step's quality and
 * size, the audio asked for, and it plays (nearly) the whole movie. ok, wait (Radarr hasn't read
 * the file yet), or what's wrong.
 */
export function checkReplacement(
  movie: Json,
  keep: CrucibleStep,
  keepAudio?: CrucibleLifecycle["keepAudio"],
): { ok: true } | { wait: string } | { bad: string } {
  const f = movie.movieFile as Json | undefined;
  if (!f) return { bad: "Radarr has no file for it now" };
  const q = qualityOfResolution(
    Number((f.quality as { quality?: { resolution?: number } })?.quality?.resolution),
  );
  if (q !== keep.quality)
    return { bad: `the new copy is ${q ? QUALITY_WORDS[q] : "an unknown quality"}` };
  const size = gb(f.size);
  if (keep.maxGB !== null && size !== undefined && size > keep.maxGB * 1.1)
    return { bad: `the new copy is ${size} GB` };
  const mi = f.mediaInfo as Json | undefined;
  const runs = runSeconds(mi?.runTime);
  if (runs === undefined) return { wait: "Radarr hasn't read the new file yet" };
  const wants = Number(movie.runtime) > 0 ? Number(movie.runtime) * 60 : undefined;
  if (wants !== undefined && runs < wants * 0.9)
    return {
      bad: `the new copy plays ${Math.round(runs / 60)} minutes of ${Math.round(wants / 60)}`,
    };
  const a = audioOf(f);
  if (keepAudio === "atmos" && !a.atmos) return { bad: "the new copy has no Atmos" };
  if (keepAudio === "surround" && a.channels !== undefined && a.channels < 5)
    return { bad: "the new copy isn't surround sound" };
  return { ok: true };
}

/** Whether a movie's first watch is done for the people who count. */
export type FirstWatch =
  | { done: true; at: number }
  | { done: false; seenBy: number; of: number; why: string }
  | { done: false; unknown: true; why: string };

export function firstWatch(
  tmdb: number | undefined,
  byMovie: Map<number, Map<string, number>>,
  settings: LifecycleSettings,
  household: string[],
  requesters: Map<number, string[]> | undefined,
): FirstWatch {
  if (!tmdb)
    return {
      done: false,
      unknown: true,
      why: "Radarr has no TMDB id for it, so watching can't be matched.",
    };
  const seen = byMovie.get(tmdb) ?? new Map<string, number>();
  const notYet = { done: false as const, seenBy: 0, of: 1, why: "Not watched yet." };
  if (settings.watchedBy === "person") {
    const p = settings.person?.trim().toLowerCase();
    if (!p) return { done: false, unknown: true, why: "Choose whose watching counts." };
    const at = seen.get(p);
    return at ? { done: true, at } : notYet;
  }
  if (settings.watchedBy === "requester") {
    if (!requesters)
      return {
        done: false,
        unknown: true,
        why: "Seerr couldn't be read, so who asked for it isn't known; kept as it is.",
      };
    const names = requesters.get(tmdb);
    if (!names?.length)
      return {
        done: false,
        unknown: true,
        why: "Not asked for in Seerr, so who it's for isn't known; kept as it is.",
      };
    const at = Math.max(0, ...names.map((n) => seen.get(n) ?? 0));
    return at ? { done: true, at } : notYet;
  }
  if (!household.length)
    return { done: false, unknown: true, why: "Hearth hasn't seen anyone watch a movie yet." };
  const by = household.filter((p) => seen.has(p));
  if (by.length === household.length)
    return { done: true, at: Math.max(...by.map((p) => seen.get(p)!)) };
  return {
    done: false,
    seenBy: by.length,
    of: household.length,
    why: by.length
      ? `Watched by ${by.length} of ${household.length} in your household; kept for the others' first watch.`
      : "Not watched yet.",
  };
}

/** The household that counts now: the chosen one, else everyone who watched a movie lately. */
export function householdOf(
  settings: LifecycleSettings,
  w: Pick<Watched, "lastSeen">,
  now: number,
) {
  if (settings.household.length) return settings.household.map((x) => x.trim().toLowerCase());
  return [...w.lastSeen].filter(([, at]) => now - at <= ACTIVE_DAYS * DAY).map(([p]) => p);
}

/** What one daily look at one Radarr decides (no calls: the class does them). */
export interface LifecyclePlan {
  freeze: number[];
  thaw: number[];
  leftAlone: Named[];
  look: number[];
  notices: LifecycleShrink[];
  /** Shrinks on notice that no longer apply (protected, fits now, rule gone, not watched by all). */
  drop: number[];
  events: LifecycleEvent[];
  files: Record<string, CrucibleQuality>;
  titles: LifecycleTitle[];
}

export function planLifecycle(args: {
  service: { id: string; name: string };
  movies: Json[];
  profileName: Map<number, string>;
  tagLabel: Map<number, string>;
  rows: CrucibleRow[];
  watched: Pick<Watched, "byMovie" | "favorites">;
  settings: LifecycleSettings;
  household: string[];
  requesters?: Map<number, string[]>;
  /** Every watch server answered: only then is anything that depends on watching decided. */
  known: boolean;
  /** Radarr keeps replaced files: otherwise every shrink waits for the owner's approval. */
  recycleBin: boolean;
  state: LifecycleState;
  now: number;
}): LifecyclePlan {
  const { service, movies, rows, state, now, settings } = args;
  const sid = service.id;
  const rowOf = new Map(
    rows
      .filter((r) => r.lifecycle && !r.off && watchedStepOf(r))
      .map((r) => [rowProfileName(r), r]),
  );
  const frozen = new Set(state.frozen[sid] ?? []);
  const left = new Set((state.leftAlone[sid] ?? []).map((x) => x.movieId));
  const prot = new Set((state.protected[sid] ?? []).map((p) => p.movieId));
  const looked = state.looked[sid] ?? {};
  const before = state.files[sid] ?? {};
  const shrunk = state.shrunk[sid] ?? {};
  const shrinking = new Map(
    state.shrinks.filter((s) => s.serviceId === sid).map((s) => [s.movieId, s]),
  );
  const out: LifecyclePlan = {
    freeze: [],
    thaw: [],
    leftAlone: [],
    look: [],
    notices: [],
    drop: [],
    events: [],
    files: {},
    titles: [],
  };
  const at = new Date(now).toISOString();
  const keepFrozen = new Set<number>();
  const stillDue = new Set<number>();
  const onRule = new Set<number>();
  const say = (m: Json, st: LifecycleTitle["state"], sentence: string, size?: number) =>
    out.titles.push({
      serviceId: sid,
      movieId: Number(m.id),
      title: titleOf(m),
      state: st,
      sentence,
      ...(size !== undefined ? { sizeGB: size } : {}),
    });
  const event = (m: Json, kind: LifecycleEvent["kind"], sentence: string, reason: string) =>
    out.events.push({
      serviceId: sid,
      service: service.name,
      movieId: Number(m.id),
      title: titleOf(m),
      kind,
      sentence,
      reason,
      at,
    });
  for (const m of movies) {
    const id = Number(m.id);
    const r = rowOf.get(args.profileName.get(Number(m.qualityProfileId)) ?? "");
    if (!r) continue;
    onRule.add(id);
    const l = { ...DEFAULT_LIFECYCLE, ...r.lifecycle! };
    const keep = watchedStepOf(r)!;
    const top = r.ladder[0]!;
    const t = arrTitle(m, args.tagLabel, new Date(now));
    const q = t.fileQuality;
    const size = t.sizeGB;
    const hasFile = Boolean(m.hasFile);
    const monitored = m.monitored !== false;
    const tmdb = Number(m.tmdbId) > 0 ? Number(m.tmdbId) : undefined;
    if (q) out.files[String(id)] = q;
    if (!args.known) {
      say(m, "unknown", "Can't read what's been watched right now; kept as it is.", size);
      if (frozen.has(id)) keepFrozen.add(id);
      continue;
    }
    const fw = firstWatch(tmdb, args.watched.byMovie, settings, args.household, args.requesters);
    const isProtected =
      prot.has(id) ||
      (t.tags ?? []).includes(PROTECT_TAG) ||
      (settings.protectFavorites && tmdb !== undefined && args.watched.favorites.has(tmdb));
    // Bigger than last time.
    const prev = before[String(id)];
    if (prev && q && rank(q) > rank(prev)) {
      if (shrunk[String(id)] && !left.has(id)) {
        // Hearth made it smaller, then something (Radarr, someone) made it bigger again: Hearth
        // won't fight that. Left exactly as it is from now on.
        out.leftAlone.push({
          movieId: id,
          title: titleOf(m),
          reason: "Made bigger again after Hearth shrank it",
        });
        left.add(id);
        event(
          m,
          "left-alone",
          `${titleOf(m)} was made bigger again after Hearth shrank it, so Hearth leaves it as it is now.`,
          "Something other than Hearth upgraded a copy Hearth had made smaller.",
        );
      } else if (!fw.done)
        event(
          m,
          "upgraded",
          `Upgraded ${titleOf(m)} to ${sized(q, size)} for its first watch.`,
          `Not watched yet, and a ${stepWords(top)} copy turned up.`,
        );
    }
    if (left.has(id)) {
      say(m, "left-alone", "Left as it is: Hearth doesn't upgrade or shrink it.", size);
      continue;
    }
    // Unmonitored by Hearth, then monitored again by hand: the owner's choice, left alone.
    if (frozen.has(id) && monitored) {
      out.leftAlone.push({ movieId: id, title: titleOf(m), reason: "Monitored again in Radarr" });
      frozen.delete(id);
      say(m, "left-alone", "Monitored again in Radarr, so Hearth leaves it as it is.", size);
      continue;
    }
    if (!hasFile) {
      say(
        m,
        "waiting",
        r.ladder.length > 1
          ? `Waiting for a copy: ${stepWords(top)}, or ${stepWords(r.ladder[1]!)} to watch now.`
          : `Waiting for a ${stepWords(top)} copy.`,
      );
      continue;
    }
    if (!fw.done) {
      const below = q !== undefined && rank(q) < rank(top.quality);
      if ("seenBy" in fw && fw.seenBy > 0 && needsShrink(q, size, keep, l.minSavingsGB))
        say(m, "held", fw.why, size);
      else if ("unknown" in fw) say(m, "unknown", fw.why, size);
      else
        say(
          m,
          below ? "temporary" : "ready",
          below
            ? `${sized(q, size)} for now; waiting for a ${stepWords(top)} copy for its first watch.`
            : `${sized(q, size)}: ready for its first watch.`,
          size,
        );
      // Unwatched and below the first step a while: search for it (then every 30 days).
      if (below && monitored && l.lookAfterDays > 0) {
        const fileAt = Date.parse(String((m.movieFile as Json | undefined)?.dateAdded ?? ""));
        const last = looked[String(id)] ? Date.parse(looked[String(id)]!) : undefined;
        if (
          !Number.isNaN(fileAt) &&
          now - fileAt >= l.lookAfterDays * DAY &&
          (last === undefined || now - last >= LOOK_EVERY_DAYS * DAY)
        )
          out.look.push(id);
      }
      continue;
    }
    // The first watch is done.
    if (isProtected) {
      say(m, "protected", `Protected: kept at ${sized(q, size)}.`, size);
      continue;
    }
    if (l.keepAtmos && audioOf(m.movieFile as Json | undefined).atmos) {
      say(m, "protected", "Has Dolby Atmos, so it's kept as it is.", size);
      continue;
    }
    // No upgrades back to the first step once watched.
    if (q !== top.quality) {
      keepFrozen.add(id);
      if (!frozen.has(id) && monitored) out.freeze.push(id);
    }
    const have = shrinking.get(id);
    if (!needsShrink(q, size, keep, l.minSavingsGB)) {
      say(m, "kept-small", `Watched; kept at ${sized(q, size)}.`, size);
      continue;
    }
    const wait = fw.at + l.shrinkAfterDays * DAY - now;
    if (wait > 0) {
      say(m, "watched", `Watched; can shrink to ${stepWords(keep)} in ${inDays(wait)}.`, size);
      continue;
    }
    stillDue.add(id);
    // Something went wrong with it before: not tried again on its own.
    if (have?.stage === "failed") {
      say(m, "left-alone", have.note ?? "Shrinking it didn't work; left as it is.", size);
      continue;
    }
    if (have && have.stage !== "done") {
      say(m, "shrinking", have.note ?? "Shrinking.", size);
      continue;
    }
    const needsApproval = Boolean(l.approve) || !args.recycleBin;
    const due = new Date(now + l.noticeDays * DAY);
    const saves = size !== undefined && keep.maxGB !== null ? round(size - keep.maxGB) : undefined;
    const note = needsApproval
      ? `Watched. Shrinks to ${stepWords(keep)} when you approve${saves ? ` (saves about ${saves} GB)` : ""}.${args.recycleBin ? "" : " Radarr has no recycle bin, so the bigger copy couldn't be brought back."}`
      : `Watched. Shrinks to ${stepWords(keep)}${l.noticeDays ? ` on ${due.toISOString().slice(0, 10)}` : " today"}${saves ? `, saving about ${saves} GB` : ""}, unless you keep it.`;
    out.notices.push({
      serviceId: sid,
      service: service.name,
      movieId: id,
      title: titleOf(m),
      stage: "notice",
      from: { ...(q ? { quality: q } : {}), ...(size !== undefined ? { sizeGB: size } : {}) },
      to: { quality: keep.quality, maxGB: keep.maxGB },
      ...(needsApproval ? { needsApproval: true } : { dueAt: due.toISOString() }),
      ...(l.keepAudio && l.keepAudio !== "any" ? { keepAudio: l.keepAudio } : {}),
      note,
      updatedAt: at,
    });
    say(m, "shrinking", note, size);
  }
  // Notices and waits that no longer apply go; a shrink under way finishes (or fails) on its own.
  for (const [id, s] of shrinking)
    if ((s.stage === "notice" || s.stage === "none") && !stillDue.has(id)) out.drop.push(id);
  // Frozen movies that no longer need it (not watched by everyone now, protected, rule off or
  // gone, left alone) are monitored again.
  for (const id of frozen)
    if (!keepFrozen.has(id) && (args.known || !onRule.has(id))) out.thaw.push(id);
  return out;
}

export interface LifecycleDeps {
  /** Every connected Radarr. */
  radarrs: () => Promise<Service[]>;
  arrFor: (service: Service) => Arr;
  /** Who has watched what, per person, across Plex, Jellyfin and Emby. */
  watched: () => Promise<Watched>;
  /** Who asked for each movie in Seerr (undefined: no Seerr, or it couldn't be read). */
  requesters?: () => Promise<Map<number, string[]> | undefined>;
  /**
   * Torrent protection (12-10): why this Radarr may not grab now (a torrent client it sends to
   * isn't verified behind a VPN), or undefined when it may.
   */
  mayGrab?: (serviceId: string) => Promise<string | undefined>;
  now?: () => number;
}

export class LifecycleWatch {
  private running?: Promise<LifecycleReport>;
  private moving?: Promise<void>;
  constructor(
    private readonly handle: DbHandle,
    private readonly deps: LifecycleDeps,
  ) {}

  private get now() {
    return this.deps.now?.() ?? Date.now();
  }

  private async state(): Promise<LifecycleState> {
    return { ...empty(), ...((await getSetting(this.handle.db, "crucible_lifecycle")) ?? {}) };
  }

  private async save(s: LifecycleState) {
    await setSetting(this.handle.db, "crucible_lifecycle", s);
  }

  async settings(): Promise<LifecycleSettings> {
    return {
      ...DEFAULT_LIFECYCLE_SETTINGS,
      ...((await getSetting(this.handle.db, "crucible_lifecycle_settings")) ?? {}),
    };
  }

  /** Hearth's own setting (who counts, the bell): checked, saved, and read back. */
  async setSettings(patch: Partial<LifecycleSettings>): Promise<LifecycleSettings> {
    const next: LifecycleSettings = { ...(await this.settings()), ...patch };
    next.household = [
      ...new Set((next.household ?? []).map((x) => x.trim()).filter(Boolean)),
    ].slice(0, 50);
    if (next.person !== undefined) next.person = next.person.trim().slice(0, 100);
    await setSetting(this.handle.db, "crucible_lifecycle_settings", next);
    return this.settings();
  }

  async report(): Promise<LifecycleReport> {
    const s = await this.state();
    const named = (m: Record<string, Named[]>) =>
      Object.entries(m).flatMap(([serviceId, list]) =>
        list.map((p) => ({ serviceId, movieId: p.movieId, title: p.title })),
      );
    return {
      settings: await this.settings(),
      ...(s.checkedAt ? { checkedAt: s.checkedAt } : {}),
      ...(s.source ? { source: s.source } : {}),
      ...(s.problem ? { problem: s.problem } : {}),
      people: s.people,
      householdNow: s.householdNow,
      active: Object.entries(await this.setups())
        .filter(([, x]) => x.movies?.some((r) => r.lifecycle && !r.off))
        .map(([id]) => id),
      frozen: Object.values(s.frozen).reduce((n, x) => n + x.length, 0),
      protected: named(s.protected),
      leftAlone: named(s.leftAlone),
      recycleBin: s.recycleBin,
      freeGB: s.freeGB,
      shrinks: s.shrinks.map(({ guid: _g, indexerId: _i, approved: _a, keepAudio: _k, ...x }) => x),
      events: s.events,
      titles: s.titles,
      totals: s.totals,
    };
  }

  private async setups(): Promise<Record<string, CrucibleSetup>> {
    return (await getSetting(this.handle.db, "crucible")) ?? {};
  }

  async due(): Promise<boolean> {
    const s = await this.state();
    return !s.checkedAt || this.now - Date.parse(s.checkedAt) >= DAY - 60_000;
  }

  /** The daily look (one at a time), then the shrinks it made due. */
  check(): Promise<LifecycleReport> {
    this.running ??= this.run().finally(() => (this.running = undefined));
    return this.running;
  }

  private async run(): Promise<LifecycleReport> {
    const setups = await this.setups();
    let s = await this.state();
    const settings = await this.settings();
    const radarrs = (await this.deps.radarrs()).filter(
      (r) =>
        setups[r.id]?.movies?.some((x) => x.lifecycle) ||
        (s.frozen[r.id]?.length ?? 0) > 0 ||
        s.shrinks.some((x) => x.serviceId === r.id),
    );
    const at = new Date(this.now).toISOString();
    if (!radarrs.length) {
      s.checkedAt = at;
      s.titles = [];
      delete s.problem;
      await this.save(s);
      return this.report();
    }
    let watched: Watched;
    try {
      watched = await this.deps.watched();
    } catch (e) {
      watched = {
        byMovie: new Map(),
        lastSeen: new Map(),
        names: new Map(),
        favorites: new Set(),
        sources: [],
        failed: [e instanceof Error ? e.message : String(e)],
      };
    }
    // Partly read is not read: a server missing could hide who hasn't watched yet.
    const known = watched.failed.length === 0 && watched.sources.length > 0;
    s.watchOk = known;
    s.source = watched.sources.join(" and ") || undefined;
    if (!watched.sources.length && !watched.failed.length)
      s.problem = "Connect Plex, Jellyfin or Emby so Hearth can tell what's been watched.";
    else if (watched.failed.length)
      s.problem = `Couldn't read ${watched.failed.map((x) => x.replace(/\.+$/, "")).join("; ")}. Nothing is shrunk until it can be read.`;
    else delete s.problem;
    s.people = [...watched.names.values()].sort((a, b) => a.localeCompare(b));
    const household = householdOf(settings, watched, this.now);
    s.householdNow = household.map((p) => watched.names.get(p) ?? p);
    if (settings.watchedBy === "everyone" && known && !household.length)
      s.problem = "Hearth hasn't seen anyone watch a movie yet, so nothing counts as watched.";
    let requesters: Map<number, string[]> | undefined;
    if (settings.watchedBy === "requester")
      requesters = await this.deps.requesters?.().catch(() => undefined);
    const titles: LifecycleTitle[] = [];
    let looks = 0;
    for (const service of radarrs) {
      const arr = this.deps.arrFor(service);
      try {
        const [movies, profiles, tags, mm, roots] = await Promise.all([
          this.get(arr, "/api/v3/movie"),
          this.get(arr, "/api/v3/qualityprofile"),
          this.get(arr, "/api/v3/tag"),
          arr<Json>("GET", "/api/v3/config/mediamanagement", "read where replaced files go"),
          arr<Json[]>("GET", "/api/v3/rootfolder", "read free space (First-Watch Quality)"),
        ]);
        if (mm.ok) s.recycleBin[service.id] = Boolean(String(mm.data?.recycleBin ?? "").trim());
        if (roots.ok && Array.isArray(roots.data)) {
          const free = [...new Set(roots.data.map((r) => Number(r.freeSpace ?? 0)))];
          s.freeGB[service.id] = round(free.reduce((n, x) => n + x, 0) / 1024 ** 3);
        }
        const plan = planLifecycle({
          service,
          movies,
          profileName: new Map(profiles.map((p) => [Number(p.id), String(p.name)])),
          tagLabel: new Map(tags.map((t) => [Number(t.id), String(t.label)])),
          rows: setups[service.id]?.movies ?? [],
          watched,
          settings,
          household,
          ...(requesters ? { requesters } : {}),
          known,
          recycleBin: s.recycleBin[service.id] === true,
          state: s,
          now: this.now,
        });
        s = await this.apply(service, arr, plan, s, LOOKS_PER_DAY - looks, movies);
        looks += plan.look.length;
        titles.push(...plan.titles);
      } catch {
        // This Radarr unreachable today: what it had stays.
        titles.push(...s.titles.filter((x) => x.serviceId === service.id));
      }
    }
    s.titles = titles.slice(0, 3000);
    s.checkedAt = at;
    await this.save(s);
    await this.progress();
    return this.report();
  }

  private async get(arr: Arr, path: string): Promise<Json[]> {
    const r = await arr<Json[]>("GET", path, "read the library (First-Watch Quality)");
    if (!r.ok || !Array.isArray(r.data))
      throw new Error(`Radarr answered ${r.status} for ${path}.`);
    return r.data;
  }

  private month() {
    return new Date(this.now).toISOString().slice(0, 7);
  }

  /** Events into the history, and the totals they add to. */
  private addEvents(s: LifecycleState, events: LifecycleEvent[]) {
    for (const e of events) {
      const m = (s.totals.months[this.month()] ??= { reclaimedGB: 0, shrunk: 0, upgraded: 0 });
      if (e.kind === "upgraded") {
        s.totals.upgraded += 1;
        m.upgraded += 1;
      }
      if (e.kind === "shrunk") {
        s.totals.shrunk += 1;
        m.shrunk += 1;
        s.totals.reclaimedGB = round(s.totals.reclaimedGB + (e.savedGB ?? 0));
        m.reclaimedGB = round(m.reclaimedGB + (e.savedGB ?? 0));
      }
    }
    const cutoff = this.now - 90 * DAY;
    s.events = [...events, ...s.events]
      .filter((e) => Date.parse(e.at) >= cutoff)
      .slice(0, EVENTS_KEPT);
  }

  private async apply(
    service: Service,
    arr: Arr,
    plan: LifecyclePlan,
    s: LifecycleState,
    lookBudget: number,
    movies: Json[],
  ): Promise<LifecycleState> {
    const sid = service.id;
    const name = new Map(movies.map((m) => [Number(m.id), titleOf(m)]));
    const frozen = new Set(s.frozen[sid] ?? []);
    for (const x of plan.leftAlone) {
      frozen.delete(x.movieId);
      const list = s.leftAlone[sid] ?? [];
      if (!list.some((y) => y.movieId === x.movieId)) list.push(x);
      s.leftAlone[sid] = list;
      s.shrinks = s.shrinks.filter(
        (y) =>
          !(
            y.serviceId === sid &&
            y.movieId === x.movieId &&
            (y.stage === "notice" || y.stage === "none")
          ),
      );
    }
    if (plan.freeze.length) {
      const r = await arr(
        "PUT",
        "/api/v3/movie/editor",
        "stop upgrading watched movies (First-Watch Quality)",
        { movieIds: plan.freeze, monitored: false },
      );
      if (r.ok) plan.freeze.forEach((id) => frozen.add(id));
    }
    if (plan.thaw.length) {
      const r = await arr(
        "PUT",
        "/api/v3/movie/editor",
        "upgrade these again (First-Watch Quality)",
        { movieIds: plan.thaw, monitored: true },
      );
      if (r.ok) plan.thaw.forEach((id) => frozen.delete(id));
    }
    s.frozen[sid] = [...frozen];
    const look = plan.look.slice(0, Math.max(0, lookBudget));
    if (look.length) {
      const r = await arr(
        "POST",
        "/api/v3/command",
        "search for the quality these were wanted in (First-Watch Quality)",
        { name: "MoviesSearch", movieIds: look },
      );
      if (r.ok) {
        const when = new Date(this.now).toISOString();
        s.looked[sid] = { ...(s.looked[sid] ?? {}) };
        for (const id of look) s.looked[sid]![String(id)] = when;
      }
    }
    s.files[sid] = plan.files;
    s.shrinks = s.shrinks.filter((x) => !(x.serviceId === sid && plan.drop.includes(x.movieId)));
    for (const n of plan.notices) {
      s.shrinks = s.shrinks.filter((x) => !(x.serviceId === sid && x.movieId === n.movieId));
      s.shrinks.push(n);
    }
    this.addEvents(s, plan.events);
    if (
      plan.freeze.length ||
      plan.thaw.length ||
      look.length ||
      plan.notices.length ||
      plan.leftAlone.length
    )
      await recordAudit(this.handle.db, {
        actor: "dragon-control",
        action: `First-Watch Quality in ${service.name}: ${[
          plan.freeze.length ? `${plan.freeze.length} watched, kept from upgrading back` : "",
          plan.thaw.length ? `${plan.thaw.length} upgrading again` : "",
          look.length ? `${look.length} searched for their first-watch quality` : "",
          plan.notices.length ? `${plan.notices.length} to shrink after notice or approval` : "",
          plan.leftAlone.length ? `${plan.leftAlone.length} left as they are` : "",
        ]
          .filter(Boolean)
          .join("; ")}`,
        target: `service:${sid}`,
        detail: {
          freeze: plan.freeze.map((id) => name.get(id)),
          thaw: plan.thaw.map((id) => name.get(id)),
          looked: look.map((id) => name.get(id)),
          notices: plan.notices.map((n) => n.title),
          leftAlone: plan.leftAlone,
        },
      });
    return s;
  }

  /** Shrinks moving along (hourly): notices due are grabbed, downloads imported and checked. */
  progress(): Promise<void> {
    this.moving ??= this.step().finally(() => (this.moving = undefined));
    return this.moving;
  }

  private async step(): Promise<void> {
    const s = await this.state();
    if (!s.shrinks.some((x) => x.stage !== "done" && x.stage !== "failed")) return;
    const radarrs = new Map((await this.deps.radarrs()).map((r) => [r.id, r]));
    const setups = await this.setups();
    let grabs = 0;
    for (const item of s.shrinks) {
      const service = radarrs.get(item.serviceId);
      if (!service) continue;
      const arr = this.deps.arrFor(service);
      const due =
        (!item.needsApproval || item.approved) &&
        (item.dueAt ? Date.parse(item.dueAt) <= this.now : Boolean(item.approved));
      try {
        if ((item.stage === "notice" || item.stage === "none") && due) {
          // Watching couldn't be fully read: nothing new starts (the notice stays).
          if (s.watchOk === false || grabs >= GRABS_PER_PASS) continue;
          grabs += 1;
          await this.grab(arr, item, setups[item.serviceId], s);
        } else if (item.stage === "grabbed") await this.watchDownload(arr, item, s);
        else if (item.stage === "importing") await this.confirm(arr, item, s);
      } catch {
        // Radarr or an indexer not answering: tried again next time.
      }
    }
    // Finished ones are kept a while for the panel, then go.
    s.shrinks = s.shrinks.filter(
      (x) =>
        !(x.stage === "done" || x.stage === "failed") ||
        this.now - Date.parse(x.updatedAt) < 14 * DAY,
    );
    await this.save(s);
  }

  private stamp(item: LifecycleShrink, patch: Partial<LifecycleShrink>) {
    Object.assign(item, patch, { updatedAt: new Date(this.now).toISOString() });
  }

  private ruleOf(setup: CrucibleSetup | undefined, item: LifecycleShrink) {
    return setup?.movies.find((r) => r.lifecycle && watchedStepOf(r)?.quality === item.to.quality)
      ?.lifecycle;
  }

  private async grab(
    arr: Arr,
    item: LifecycleShrink,
    setup: CrucibleSetup | undefined,
    s: LifecycleState,
  ) {
    const m = await arr<Json>(
      "GET",
      `/api/v3/movie/${item.movieId}`,
      "read the movie (First-Watch Quality)",
    );
    if (!m.ok || !m.data)
      return this.stamp(item, { stage: "failed", note: "It's no longer in Radarr." });
    const keep: CrucibleStep = { quality: item.to.quality, maxGB: item.to.maxGB };
    const l = { ...DEFAULT_LIFECYCLE, ...this.ruleOf(setup, item) };
    const t = arrTitle(m.data, new Map(), new Date(this.now));
    if (!setup || !needsShrink(t.fileQuality, t.sizeGB, keep, l.minSavingsGB))
      return this.stamp(item, { stage: "done", note: "It already fits; nothing to do." });
    if (!item.approved && s.recycleBin[item.serviceId] !== true)
      return this.stamp(item, {
        needsApproval: true,
        note: "Radarr has no recycle bin now, so this waits for your approval.",
      });
    const rel = await arr<Json[]>(
      "GET",
      `/api/v3/release?movieId=${item.movieId}`,
      `look for a smaller copy of ${item.title} (First-Watch Quality)`,
    );
    const pick =
      rel.ok && Array.isArray(rel.data)
        ? pickSmaller(rel.data, keep, t.sizeGB, {
            minSavingsGB: l.minSavingsGB ?? 0,
            ...(item.keepAudio ? { keepAudio: item.keepAudio } : {}),
          })
        : undefined;
    if (!pick)
      return this.stamp(item, {
        stage: "none",
        dueAt: new Date(this.now + 7 * DAY).toISOString(),
        note: `No ${stepWords(keep)} copy found yet${item.keepAudio === "atmos" ? " with Atmos" : item.keepAudio === "surround" ? " with surround sound" : ""}; looking again in a week. Your copy is untouched.`,
      });
    const held = await this.deps.mayGrab?.(item.serviceId);
    if (held)
      return this.stamp(item, {
        stage: "none",
        dueAt: new Date(this.now + DAY).toISOString(),
        note: `Not grabbed: ${held} Trying again tomorrow. Your copy is untouched.`,
      });
    const g = await arr(
      "POST",
      "/api/v3/release",
      `grab a smaller copy of ${item.title} (First-Watch Quality)`,
      { guid: pick.guid, indexerId: pick.indexerId },
    );
    if (!g.ok)
      return this.stamp(item, {
        stage: "none",
        dueAt: new Date(this.now + DAY).toISOString(),
        note: `Radarr wouldn't grab it (${g.status}); trying again tomorrow. Your copy is untouched.`,
      });
    const size = gb(pick.size);
    this.stamp(item, {
      stage: "grabbed",
      guid: String(pick.guid),
      indexerId: Number(pick.indexerId),
      release: {
        title: String(pick.title ?? ""),
        ...(size !== undefined ? { sizeGB: size } : {}),
      },
      grabbedAt: new Date(this.now).toISOString(),
      attempts: (item.attempts ?? 0) + 1,
      note: `Replacing ${sized(item.from.quality, item.from.sizeGB)} with ${sized(keep.quality, size)}${item.from.sizeGB !== undefined && size !== undefined ? `: saves about ${round(item.from.sizeGB - size)} GB` : ""}. Your copy stays until the new one is in and checked.`,
    });
    await recordAudit(this.handle.db, {
      actor: "dragon-control",
      action: `First-Watch Quality grabbed a smaller copy of ${item.title} (${stepWords(keep)})`,
      target: `service:${item.serviceId}`,
      detail: { release: pick.title, sizeGB: size, reason: "Watched; its first watch is done." },
    });
  }

  /** Something went wrong: try another copy, or stop after three and leave it as it is. */
  private retry(item: LifecycleShrink, why: string, s: LifecycleState) {
    if ((item.attempts ?? 0) >= MAX_ATTEMPTS) {
      this.stamp(item, {
        stage: "failed",
        note: `${why} Stopped after ${MAX_ATTEMPTS} tries; your copy is untouched.`,
      });
      this.addEvents(s, [
        {
          serviceId: item.serviceId,
          service: item.service,
          movieId: item.movieId,
          title: item.title,
          kind: "shrink-failed",
          sentence: `Couldn't shrink ${item.title}: ${why} Your copy is untouched.`,
          reason: why,
          at: new Date(this.now).toISOString(),
        },
      ]);
      return;
    }
    this.stamp(item, {
      stage: "none",
      dueAt: new Date(this.now + DAY).toISOString(),
      note: `${why} Trying another copy tomorrow; your copy is untouched.`,
    });
  }

  private async watchDownload(arr: Arr, item: LifecycleShrink, s: LifecycleState) {
    const q = await arr<Json[]>(
      "GET",
      `/api/v3/queue/details?movieId=${item.movieId}`,
      "check the download (First-Watch Quality)",
    );
    const list = q.ok && Array.isArray(q.data) ? q.data : [];
    const want = (item.release?.title ?? "").toLowerCase();
    const d =
      list.find((x) => String(x.title ?? "").toLowerCase() === want) ??
      (list.length === 1 ? list[0] : undefined);
    const old = item.grabbedAt ? this.now - Date.parse(item.grabbedAt) : 0;
    const drop = (blocklist: boolean) =>
      d
        ? arr(
            "DELETE",
            `/api/v3/queue/${Number(d.id)}?removeFromClient=true&blocklist=${blocklist}`,
            "remove the download (First-Watch Quality)",
          )
        : undefined;
    if (!d) {
      // Gone from the queue: Radarr may have put it in place itself.
      const m = await arr<Json>("GET", `/api/v3/movie/${item.movieId}`, "check the movie");
      const t = m.ok && m.data ? arrTitle(m.data, new Map()) : undefined;
      if (t?.fileQuality === item.to.quality) {
        this.stamp(item, { stage: "importing", note: "In place; checking it." });
        return this.confirm(arr, item, s);
      }
      if (old > GRAB_TIMEOUT_DAYS * DAY) this.retry(item, "The download never showed up.", s);
      return;
    }
    const state = String(d.trackedDownloadState ?? "");
    const status = String(d.status ?? "").toLowerCase();
    if (state === "failed" || state === "failedPending" || status === "failed") {
      await drop(true);
      return this.retry(item, "That download failed.", s);
    }
    if (
      state === "importBlocked" ||
      state === "importPending" ||
      (status === "completed" && state !== "importing")
    ) {
      const files = await arr<Json[]>(
        "GET",
        `/api/v3/manualimport?downloadId=${encodeURIComponent(String(d.downloadId ?? ""))}&movieId=${item.movieId}&filterExistingFiles=false`,
        "read the downloaded files (First-Watch Quality)",
      );
      const f = (files.ok && Array.isArray(files.data) ? files.data : [])
        .filter((x) => x.path)
        .sort((a, b) => Number(b.size ?? 0) - Number(a.size ?? 0))[0];
      // Checked before anything is replaced: the right quality and size, nothing but "not an
      // upgrade" against it (a sample, a broken or unknown file is refused here).
      const fq = qualityOfResolution(
        Number((f?.quality as { quality?: { resolution?: number } })?.quality?.resolution),
      );
      const other = ((f?.rejections as unknown[]) ?? [])
        .map(rejectionText)
        .filter((x) => !DOWNGRADE_ONLY.test(x));
      const size = gb(f?.size);
      if (
        !f ||
        fq !== item.to.quality ||
        other.length ||
        (item.to.maxGB !== null && size !== undefined && size > item.to.maxGB * 1.1)
      ) {
        await drop(true);
        return this.retry(
          item,
          `The download wasn't right${other.length ? ` (${other[0]})` : ""}.`,
          s,
        );
      }
      const c = await arr(
        "POST",
        "/api/v3/command",
        `put the smaller copy of ${item.title} in place (First-Watch Quality)`,
        {
          name: "ManualImport",
          importMode: "auto",
          files: [
            {
              path: f.path,
              movieId: item.movieId,
              quality: f.quality,
              languages: f.languages ?? [],
              releaseGroup: f.releaseGroup ?? "",
              downloadId: d.downloadId,
              indexerFlags: f.indexerFlags ?? 0,
            },
          ],
        },
      );
      if (c.ok)
        this.stamp(item, {
          stage: "importing",
          note: "Downloaded and checked; Radarr is putting it in place.",
        });
      return;
    }
    if (old > GRAB_TIMEOUT_DAYS * DAY) {
      await drop(false);
      this.retry(item, `It hadn't finished downloading after ${GRAB_TIMEOUT_DAYS} days.`, s);
    }
  }

  private leave(s: LifecycleState, item: LifecycleShrink, reason: string) {
    const list = s.leftAlone[item.serviceId] ?? [];
    if (!list.some((x) => x.movieId === item.movieId))
      list.push({ movieId: item.movieId, title: item.title, reason });
    s.leftAlone[item.serviceId] = list;
  }

  private async confirm(arr: Arr, item: LifecycleShrink, s: LifecycleState) {
    const m = await arr<Json>(
      "GET",
      `/api/v3/movie/${item.movieId}`,
      "check the new copy (First-Watch Quality)",
    );
    if (!m.ok || !m.data) return;
    const keep: CrucibleStep = { quality: item.to.quality, maxGB: item.to.maxGB };
    const t = arrTitle(m.data, new Map(), new Date(this.now));
    const at = new Date(this.now).toISOString();
    const sameAsBefore =
      rank(t.fileQuality) > rank(item.to.quality) ||
      (item.from.sizeGB !== undefined &&
        t.sizeGB !== undefined &&
        t.fileQuality === item.from.quality &&
        t.sizeGB >= item.from.sizeGB * 0.95);
    if (sameAsBefore) {
      // Still the old copy: Radarr hasn't put the new one in place (yet).
      if (this.now - Date.parse(item.updatedAt) > DAY)
        this.retry(item, "Radarr didn't put the new copy in place.", s);
      return;
    }
    let c = checkReplacement(m.data, keep, item.keepAudio);
    if ("wait" in c) {
      if (this.now - Date.parse(item.updatedAt) <= DAY) return;
      c = { bad: "Radarr couldn't read the new file" };
    }
    const bin = s.recycleBin[item.serviceId];
    if ("bad" in c) {
      const problem = c.bad;
      this.stamp(item, {
        stage: "failed",
        note: `Replaced, but ${problem}. ${bin ? "The bigger copy is in Radarr's recycle bin." : "Search for it in Radarr to get a good copy."}`,
      });
      this.leave(s, item, `The replacement didn't pass its check (${problem})`);
      this.addEvents(s, [
        {
          serviceId: item.serviceId,
          service: item.service,
          movieId: item.movieId,
          title: item.title,
          kind: "check-failed",
          sentence: `${item.title} was replaced, but ${problem}. ${bin ? "The bigger copy is in Radarr's recycle bin." : "Search for it in Radarr to get a good copy."} Hearth leaves it alone now.`,
          reason: problem,
          at,
        },
      ]);
      return;
    }
    const saved =
      item.from.sizeGB !== undefined && t.sizeGB !== undefined
        ? round(item.from.sizeGB - t.sizeGB)
        : undefined;
    this.stamp(item, {
      stage: "done",
      note: `Replacement checked; the bigger copy is gone${bin ? " (into Radarr's recycle bin)" : ""}. Now ${sized(t.fileQuality, t.sizeGB)}${saved ? `; saved ${saved} GB` : ""}.`,
    });
    s.shrunk[item.serviceId] = {
      ...(s.shrunk[item.serviceId] ?? {}),
      [String(item.movieId)]: at,
    };
    s.files[item.serviceId] = {
      ...(s.files[item.serviceId] ?? {}),
      ...(t.fileQuality ? { [String(item.movieId)]: t.fileQuality } : {}),
    };
    // A watched copy isn't upgraded back.
    const r = await arr(
      "PUT",
      "/api/v3/movie/editor",
      "stop upgrading a watched movie (First-Watch Quality)",
      { movieIds: [item.movieId], monitored: false },
    );
    if (r.ok)
      s.frozen[item.serviceId] = [...new Set([...(s.frozen[item.serviceId] ?? []), item.movieId])];
    this.addEvents(s, [
      {
        serviceId: item.serviceId,
        service: item.service,
        movieId: item.movieId,
        title: item.title,
        kind: "shrunk",
        sentence: `Shrank ${item.title} from ${sized(item.from.quality, item.from.sizeGB)} to ${sized(t.fileQuality, t.sizeGB)}${saved ? `: saved ${saved} GB` : ""}.`,
        reason: "Its first watch is done; the smaller copy was checked before the bigger one went.",
        ...(saved !== undefined ? { savedGB: saved } : {}),
        at,
      },
    ]);
    await recordAudit(this.handle.db, {
      actor: "dragon-control",
      action: `First-Watch Quality shrank ${item.title} to ${sized(t.fileQuality, t.sizeGB)}`,
      target: `service:${item.serviceId}`,
      detail: { from: item.from, saved, reason: "Its first watch is done." },
    });
  }

  private async edit(
    list: "protected" | "leftAlone",
    serviceId: string,
    movieId: number,
    title: string | undefined,
    on: boolean,
  ): Promise<LifecycleReport> {
    const s = await this.state();
    const now = s[list][serviceId] ?? [];
    s[list][serviceId] = on
      ? now.some((p) => p.movieId === movieId)
        ? now
        : [...now, { movieId, title: title ?? `Movie #${movieId}`, reason: "Your choice" }]
      : now.filter((p) => p.movieId !== movieId);
    if (on)
      s.shrinks = s.shrinks.filter(
        (x) =>
          !(
            x.serviceId === serviceId &&
            x.movieId === movieId &&
            (x.stage === "notice" || x.stage === "none")
          ),
      );
    for (const t of s.titles)
      if (t.serviceId === serviceId && t.movieId === movieId && on) {
        t.state = list === "protected" ? "protected" : "left-alone";
        t.sentence =
          list === "protected"
            ? "Protected: kept at its quality."
            : "Left as it is: Hearth doesn't upgrade or shrink it.";
      }
    await this.save(s);
    return this.report();
  }

  /** Protect: kept at its first-watch quality, never shrunk (a shrink on notice is called off). */
  protect(serviceId: string, movieId: number, title?: string) {
    return this.edit("protected", serviceId, movieId, title, true);
  }
  unprotect(serviceId: string, movieId: number) {
    return this.edit("protected", serviceId, movieId, undefined, false);
  }
  /** Leave alone: Hearth neither upgrades nor shrinks it (monitored again if Hearth held it). */
  async leaveAlone(serviceId: string, movieId: number, title?: string) {
    await this.thawOne(serviceId, movieId);
    return this.edit("leftAlone", serviceId, movieId, title, true);
  }
  /** Back under the policy (also after "made bigger again" or a failed check). */
  async include(serviceId: string, movieId: number) {
    const s = await this.state();
    if (s.shrunk[serviceId]) delete s.shrunk[serviceId]![String(movieId)];
    s.shrinks = s.shrinks.filter((x) => !(x.serviceId === serviceId && x.movieId === movieId));
    await this.save(s);
    return this.edit("leftAlone", serviceId, movieId, undefined, false);
  }

  private async thawOne(serviceId: string, movieId: number) {
    const s = await this.state();
    if (!(s.frozen[serviceId] ?? []).includes(movieId)) return;
    const service = (await this.deps.radarrs()).find((r) => r.id === serviceId);
    if (!service) return;
    const r = await this.deps
      .arrFor(service)("PUT", "/api/v3/movie/editor", "upgrade this again (left alone)", {
        movieIds: [movieId],
        monitored: true,
      })
      .catch(() => ({ ok: false }));
    if (r.ok) {
      s.frozen[serviceId] = (s.frozen[serviceId] ?? []).filter((x) => x !== movieId);
      await this.save(s);
    }
  }

  /** Approve, or skip the rest of the notice: the owner's own tap. */
  async shrinkNow(serviceId: string, movieId: number): Promise<LifecycleReport> {
    const s = await this.state();
    const item = s.shrinks.find((x) => x.serviceId === serviceId && x.movieId === movieId);
    if (item && (item.stage === "notice" || item.stage === "none")) {
      item.approved = true;
      item.dueAt = new Date(this.now).toISOString();
      await this.save(s);
      await this.progress();
    }
    return this.report();
  }

  /**
   * The clean exit (uninstall): every movie Hearth unmonitored is monitored again, and shrinks not
   * yet downloading are called off. Downloads under way finish on Radarr's side (Radarr won't put a
   * smaller copy over a bigger one by itself).
   */
  async release(serviceId?: string): Promise<{ monitored: number }> {
    const s = await this.state();
    let n = 0;
    for (const service of await this.deps.radarrs()) {
      if (serviceId && service.id !== serviceId) continue;
      const ids = s.frozen[service.id] ?? [];
      if (ids.length) {
        const r = await this.deps
          .arrFor(service)(
            "PUT",
            "/api/v3/movie/editor",
            "upgrade these again (First-Watch Quality off)",
            { movieIds: ids, monitored: true },
          )
          .catch(() => ({ ok: false }));
        if (r.ok) {
          n += ids.length;
          s.frozen[service.id] = [];
        }
      }
      s.shrinks = s.shrinks.filter(
        (x) => !(x.serviceId === service.id && (x.stage === "notice" || x.stage === "none")),
      );
    }
    await this.save(s);
    return { monitored: n };
  }
}
