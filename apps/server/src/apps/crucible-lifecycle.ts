import {
  CRUCIBLE_QUALITIES,
  DEFAULT_LIFECYCLE_SETTINGS,
  PROTECT_TAG,
  QUALITY_WORDS,
  arrTitle,
  qualityOfResolution,
  rowProfileName,
  watchedStepOf,
  type CrucibleQuality,
  type CrucibleRow,
  type CrucibleSetup,
  type CrucibleStep,
  type LifecycleEvent,
  type LifecycleReport,
  type LifecycleSettings,
  type ShrinkItem,
} from "@dragon-control/core";
import type { DbHandle } from "../db/client";
import { recordAudit } from "../store/audit";
import { getSetting, setSetting } from "../store/settings";
import type { Arr } from "./crucible-apply";
import type { Watched } from "./crucible-watched";

/**
 * Watch-based quality (owner, 12-02): one lifecycle per Crucible rule. Unwatched, a movie aims for
 * the rule's first step (Radarr upgrades it; Hearth searches once in a while in case Radarr missed
 * one). Once someone has watched it, it keeps a lower step of the same rule: after notice, Hearth
 * grabs a copy that fits, imports it, checks it, and only then is the bigger copy gone (Radarr
 * replaces it on import, into its recycle bin when one is set). A watched copy isn't upgraded
 * again (Hearth unmonitors it, and monitors it again when that no longer applies). Protected
 * movies are never shrunk. Who watched is never kept: only when.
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
const EVENTS_KEPT = 40;

export type LifecycleShrink = ShrinkItem & { guid?: string; indexerId?: number };

export interface LifecycleState {
  checkedAt?: string;
  source?: string;
  problem?: string;
  /** Movies Hearth unmonitored because they've been watched, per Radarr. */
  frozen: Record<string, number[]>;
  /** Monitored again by hand after Hearth unmonitored them: left alone from then on. */
  leftAlone: Record<string, number[]>;
  /** Never shrunk (the panel's Protected list). */
  protected: Record<string, { movieId: number; title: string }[]>;
  /** When each unwatched movie was last searched for, per Radarr (movie id: ISO date). */
  looked: Record<string, Record<string, string>>;
  /** Each lifecycle movie's file quality last time, to notice an upgrade. */
  files: Record<string, Record<string, CrucibleQuality>>;
  shrinks: LifecycleShrink[];
  events: LifecycleEvent[];
  recycleBin: Record<string, boolean>;
}

/** A fresh empty state each time (never a shared object: it is changed in place). */
const empty = (): LifecycleState => ({
  frozen: {},
  leftAlone: {},
  protected: {},
  looked: {},
  files: {},
  shrinks: [],
  events: [],
  recycleBin: {},
});

/** Higher is better (4K highest). */
export const rank = (q: CrucibleQuality | undefined) =>
  q ? CRUCIBLE_QUALITIES.length - CRUCIBLE_QUALITIES.indexOf(q) : 0;
const gb = (bytes: unknown) =>
  Number(bytes) > 0 ? Math.round((Number(bytes) / 1024 ** 3) * 10) / 10 : undefined;
const titleOf = (m: Json) => `${String(m.title)}${m.year ? ` (${String(m.year)})` : ""}`;
const sized = (q: CrucibleQuality | undefined, size: number | undefined) =>
  `${q ? QUALITY_WORDS[q] : "its copy"}${size !== undefined ? ` (${size} GB)` : ""}`;
const stepWords = (s: CrucibleStep) =>
  `${QUALITY_WORDS[s.quality]}${s.maxGB === null ? "" : ` up to ${s.maxGB} GB`}`;

/** A watched copy is bigger than the step it keeps: a better quality, or the same well over size. */
export function needsShrink(
  q: CrucibleQuality | undefined,
  sizeGB: number | undefined,
  keep: CrucibleStep,
): boolean {
  if (!q) return false;
  if (rank(q) > rank(keep.quality)) return true;
  return (
    q === keep.quality && keep.maxGB !== null && sizeGB !== undefined && sizeGB > keep.maxGB * 1.1
  );
}

/** Rejections that only say "it isn't an upgrade" (a smaller copy always is turned down so). */
const DOWNGRADE_ONLY =
  /existing file|cutoff|not an upgrade|upgrade for existing|not wanted in profile|already been met|is not an upgrade/i;
const PRE_RELEASE = /\b(cam|telesync|telecine|workprint|dvdscr|regional|hdcam|hdts)\b/i;
const rejectionText = (r: unknown) =>
  typeof r === "string" ? r : String((r as Json)?.reason ?? (r as Json)?.message ?? "");

/**
 * The copy a watched movie shrinks to: the step's quality, within its size, clearly smaller than
 * what it has, turned down by nothing but "not an upgrade". Best score first, then the largest that
 * fits (the better encode), then the most seeders.
 */
export function pickSmaller(
  releases: Json[],
  keep: CrucibleStep,
  currentGB: number | undefined,
): Json | undefined {
  const fits = releases.filter((r) => {
    const q = qualityOfResolution(
      Number((r.quality as { quality?: { resolution?: number } })?.quality?.resolution),
    );
    const size = gb(r.size);
    if (q !== keep.quality || size === undefined) return false;
    if (keep.maxGB !== null && size > keep.maxGB) return false;
    if (currentGB !== undefined && size > currentGB * 0.8) return false;
    if (PRE_RELEASE.test(String(r.title ?? ""))) return false;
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
 * The replacement checked after import: the step's quality and size, and it runs (nearly) the
 * whole movie, by Radarr's own read of the file. Undefined: fine; else what's wrong.
 */
export function replacementProblem(movie: Json, keep: CrucibleStep): string | undefined {
  const f = movie.movieFile as Json | undefined;
  if (!f) return "Radarr has no file for it now";
  const q = qualityOfResolution(
    Number((f.quality as { quality?: { resolution?: number } })?.quality?.resolution),
  );
  if (q !== keep.quality) return `the new copy is ${q ? QUALITY_WORDS[q] : "an unknown quality"}`;
  const size = gb(f.size);
  if (keep.maxGB !== null && size !== undefined && size > keep.maxGB * 1.1)
    return `the new copy is ${size} GB`;
  const runs = runSeconds((f.mediaInfo as Json | undefined)?.runTime);
  const wants = Number(movie.runtime) > 0 ? Number(movie.runtime) * 60 : undefined;
  if (runs !== undefined && wants !== undefined && runs < wants * 0.9)
    return `the new copy runs ${Math.round(runs / 60)} minutes of ${Math.round(wants / 60)}`;
  return undefined;
}

/** What one daily look at one Radarr decides (no calls: the class does them). */
export interface LifecyclePlan {
  freeze: number[];
  thaw: number[];
  leftAlone: number[];
  look: number[];
  notices: LifecycleShrink[];
  /** Shrinks that no longer apply (watched again? protected, fits now, rule gone). */
  drop: number[];
  events: LifecycleEvent[];
  files: Record<string, CrucibleQuality>;
}

export function planLifecycle(args: {
  service: { id: string; name: string };
  movies: Json[];
  profileName: Map<number, string>;
  tagLabel: Map<number, string>;
  rows: CrucibleRow[];
  watched: Map<number, number>;
  /** Every watch server answered (otherwise nothing is un-frozen today). */
  watchOk: boolean;
  /** At least one watch server answered (otherwise nothing that depends on watching happens). */
  known: boolean;
  state: LifecycleState;
  now: number;
}): LifecyclePlan {
  const { service, movies, rows, watched, state, now } = args;
  const sid = service.id;
  const rowOf = new Map(
    rows
      .filter((r) => r.lifecycle && !r.off && watchedStepOf(r))
      .map((r) => [rowProfileName(r), r]),
  );
  const frozen = new Set(state.frozen[sid] ?? []);
  const leftAlone = new Set(state.leftAlone[sid] ?? []);
  const prot = new Set((state.protected[sid] ?? []).map((p) => p.movieId));
  const looked = state.looked[sid] ?? {};
  const before = state.files[sid] ?? {};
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
  };
  const at = new Date(now).toISOString();
  // Movies Hearth holds that are no longer on a watch-based rule (rule off, gone, moved by hand)
  // are always let go, whatever is known about watching.
  const onRule = new Set(
    movies
      .filter((m) => rowOf.has(args.profileName.get(Number(m.qualityProfileId)) ?? ""))
      .map((m) => Number(m.id)),
  );
  if (!args.known) {
    // Nothing is known about watching: only what each movie has is noted.
    for (const m of movies) {
      const q = arrTitle(m, args.tagLabel, new Date(now)).fileQuality;
      if (q && onRule.has(Number(m.id))) out.files[String(m.id)] = q;
    }
    for (const id of frozen) if (!onRule.has(id)) out.thaw.push(id);
    return out;
  }
  const keepFrozen = new Set<number>();
  const stillShrinking = new Set<number>();
  for (const m of movies) {
    const id = Number(m.id);
    const r = rowOf.get(args.profileName.get(Number(m.qualityProfileId)) ?? "");
    if (!r) continue;
    const l = r.lifecycle!;
    const keep = watchedStepOf(r)!;
    const top = r.ladder[0]!;
    const t = arrTitle(m, args.tagLabel, new Date(now));
    const q = t.fileQuality;
    const size = t.sizeGB;
    const tmdb = Number(m.tmdbId);
    const seen = tmdb > 0 ? watched.get(tmdb) : undefined;
    const isProtected = prot.has(id) || (t.tags ?? []).includes(PROTECT_TAG);
    const monitored = m.monitored !== false;
    const hasFile = Boolean(m.hasFile);
    if (q) out.files[String(id)] = q;
    // Upgraded while unwatched (Radarr did it, or Hearth's search found it): said once.
    const prev = before[String(id)];
    if (prev && q && rank(q) > rank(prev) && seen === undefined)
      out.events.push({
        serviceId: sid,
        service: service.name,
        movieId: id,
        title: titleOf(m),
        kind: "upgraded",
        sentence: `Upgraded ${titleOf(m)} to ${sized(q, size)}: nobody's watched it yet.`,
        at,
      });
    // Watched: no more upgrades (it keeps the watched step). Monitored again by hand: left alone.
    if (frozen.has(id) && monitored) {
      out.leftAlone.push(id);
      frozen.delete(id);
      continue;
    }
    const shouldFreeze =
      seen !== undefined && hasFile && !isProtected && q !== undefined && q !== top.quality;
    if (shouldFreeze && !leftAlone.has(id)) {
      keepFrozen.add(id);
      if (!frozen.has(id) && monitored) out.freeze.push(id);
    }
    // Unwatched and below the first step a while: search for it (then every 30 days).
    if (
      seen === undefined &&
      hasFile &&
      monitored &&
      q !== undefined &&
      rank(q) < rank(top.quality) &&
      l.lookAfterDays > 0
    ) {
      const fileAt = Date.parse(String((m.movieFile as Json | undefined)?.dateAdded ?? ""));
      const last = looked[String(id)] ? Date.parse(looked[String(id)]!) : undefined;
      if (
        !Number.isNaN(fileAt) &&
        now - fileAt >= l.lookAfterDays * DAY &&
        (last === undefined || now - last >= LOOK_EVERY_DAYS * DAY)
      )
        out.look.push(id);
    }
    // Watched a while, bigger than it keeps, not protected: shrinks (after notice).
    const due =
      seen !== undefined &&
      hasFile &&
      !isProtected &&
      now - seen >= l.shrinkAfterDays * DAY &&
      needsShrink(q, size, keep);
    const have = shrinking.get(id);
    if (due) {
      stillShrinking.add(id);
      if (!have || have.stage === "done")
        out.notices.push({
          serviceId: sid,
          service: service.name,
          movieId: id,
          title: titleOf(m),
          stage: "notice",
          from: { ...(q ? { quality: q } : {}), ...(size !== undefined ? { sizeGB: size } : {}) },
          to: { quality: keep.quality, maxGB: keep.maxGB },
          dueAt: new Date(now + l.noticeDays * DAY).toISOString(),
          note: `Shrinks to ${stepWords(keep)}${l.noticeDays ? ` on ${new Date(now + l.noticeDays * DAY).toISOString().slice(0, 10)}` : " today"} unless you keep it.`,
          updatedAt: at,
        });
    }
  }
  // Notices and waits that no longer apply go; a shrink under way finishes (or fails) on its own.
  for (const [id, s] of shrinking)
    if ((s.stage === "notice" || s.stage === "none") && !stillShrinking.has(id)) out.drop.push(id);
  // Frozen movies that no longer need it (unwatched again, protected, rule off or gone): monitored
  // again; for watching's sake never on a day a watch server didn't answer.
  for (const id of frozen)
    if (!keepFrozen.has(id) && !out.leftAlone.includes(id) && (args.watchOk || !onRule.has(id)))
      out.thaw.push(id);
  return out;
}

export interface LifecycleDeps {
  /** Every connected Radarr. */
  radarrs: () => Promise<Service[]>;
  arrFor: (service: Service) => Arr;
  /** Who has watched what (when, by TMDB id), across Plex, Jellyfin and Emby. */
  watched: () => Promise<Watched>;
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

  async setSettings(patch: Partial<LifecycleSettings>): Promise<LifecycleSettings> {
    const next = { ...(await this.settings()), ...patch };
    await setSetting(this.handle.db, "crucible_lifecycle_settings", next);
    return next;
  }

  async report(): Promise<LifecycleReport> {
    const s = await this.state();
    return {
      settings: await this.settings(),
      ...(s.checkedAt ? { checkedAt: s.checkedAt } : {}),
      ...(s.source ? { source: s.source } : {}),
      ...(s.problem ? { problem: s.problem } : {}),
      active: Object.entries(await this.setups())
        .filter(([, x]) => x.movies?.some((r) => r.lifecycle && !r.off))
        .map(([id]) => id),
      frozen: Object.values(s.frozen).reduce((n, x) => n + x.length, 0),
      protected: Object.entries(s.protected).flatMap(([serviceId, list]) =>
        list.map((p) => ({ serviceId, ...p })),
      ),
      recycleBin: s.recycleBin,
      shrinks: s.shrinks.map(({ guid: _g, indexerId: _i, ...x }) => x),
      events: s.events,
    };
  }

  /** Whether any Radarr has a rule with watch-based quality (or Hearth still holds movies). */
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
    const radarrs = (await this.deps.radarrs()).filter(
      (r) =>
        setups[r.id]?.movies?.some((x) => x.lifecycle) ||
        (s.frozen[r.id]?.length ?? 0) > 0 ||
        s.shrinks.some((x) => x.serviceId === r.id),
    );
    const at = new Date(this.now).toISOString();
    if (!radarrs.length) {
      s.checkedAt = at;
      delete s.problem;
      await this.save(s);
      return this.report();
    }
    let watched: Watched;
    try {
      watched = await this.deps.watched();
    } catch (e) {
      watched = {
        last: new Map(),
        sources: [],
        failed: [e instanceof Error ? e.message : String(e)],
      };
    }
    const watchOk = watched.failed.length === 0 && watched.sources.length > 0;
    s.source = watched.sources.join(" and ") || undefined;
    if (!watched.sources.length && !watched.failed.length)
      s.problem = "Connect Plex, Jellyfin or Emby so Hearth can tell what's been watched.";
    else if (watched.failed.length)
      s.problem = `Couldn't read ${watched.failed.map((x) => x.replace(/\.+$/, "")).join("; ")}. Nothing that depends on it changed today.`;
    else delete s.problem;
    let looks = 0;
    for (const service of radarrs) {
      const arr = this.deps.arrFor(service);
      try {
        const [movies, profiles, tags, mm] = await Promise.all([
          this.get(arr, "/api/v3/movie"),
          this.get(arr, "/api/v3/qualityprofile"),
          this.get(arr, "/api/v3/tag"),
          arr<Json>("GET", "/api/v3/config/mediamanagement", "read where replaced files go"),
        ]);
        if (mm.ok) s.recycleBin[service.id] = Boolean(String(mm.data?.recycleBin ?? "").trim());
        const plan = planLifecycle({
          service,
          movies,
          profileName: new Map(profiles.map((p) => [Number(p.id), String(p.name)])),
          tagLabel: new Map(tags.map((t) => [Number(t.id), String(t.label)])),
          rows: setups[service.id]?.movies ?? [],
          watched: watched.last,
          watchOk,
          known: watched.sources.length > 0,
          state: s,
          now: this.now,
        });
        s = await this.apply(service, arr, plan, s, LOOKS_PER_DAY - looks, movies);
        looks += plan.look.length;
      } catch {
        // This Radarr unreachable today: tried again tomorrow.
      }
    }
    s.checkedAt = at;
    await this.save(s);
    await this.progress();
    return this.report();
  }

  private async get(arr: Arr, path: string): Promise<Json[]> {
    const r = await arr<Json[]>("GET", path, "read the library (watch-based quality)");
    if (!r.ok || !Array.isArray(r.data))
      throw new Error(`Radarr answered ${r.status} for ${path}.`);
    return r.data;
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
    for (const id of plan.leftAlone) {
      frozen.delete(id);
      s.leftAlone[sid] = [...new Set([...(s.leftAlone[sid] ?? []), id])];
    }
    if (plan.freeze.length) {
      const r = await arr(
        "PUT",
        "/api/v3/movie/editor",
        "stop upgrading watched movies (watch-based quality)",
        {
          movieIds: plan.freeze,
          monitored: false,
        },
      );
      if (r.ok) plan.freeze.forEach((id) => frozen.add(id));
    }
    if (plan.thaw.length) {
      const r = await arr(
        "PUT",
        "/api/v3/movie/editor",
        "upgrade these again (watch-based quality)",
        {
          movieIds: plan.thaw,
          monitored: true,
        },
      );
      if (r.ok) plan.thaw.forEach((id) => frozen.delete(id));
    }
    s.frozen[sid] = [...frozen];
    const look = plan.look.slice(0, Math.max(0, lookBudget));
    if (look.length) {
      const r = await arr(
        "POST",
        "/api/v3/command",
        "search for the quality these were wanted in (watch-based quality)",
        {
          name: "MoviesSearch",
          movieIds: look,
        },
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
    if (plan.freeze.length || plan.thaw.length || look.length || plan.notices.length)
      await recordAudit(this.handle.db, {
        actor: "dragon-control",
        action: `Watch-based quality in ${service.name}: ${[
          plan.freeze.length ? `${plan.freeze.length} watched kept as they are` : "",
          plan.thaw.length ? `${plan.thaw.length} upgrading again` : "",
          look.length ? `${look.length} searched for their first step` : "",
          plan.notices.length ? `${plan.notices.length} to shrink after notice` : "",
        ]
          .filter(Boolean)
          .join("; ")}`,
        target: `service:${sid}`,
        detail: {
          freeze: plan.freeze.map((id) => name.get(id)),
          thaw: plan.thaw.map((id) => name.get(id)),
          looked: look.map((id) => name.get(id)),
          notices: plan.notices.map((n) => n.title),
        },
      });
    return s;
  }

  private addEvents(s: LifecycleState, events: LifecycleEvent[]) {
    const cutoff = this.now - 30 * DAY;
    s.events = [...events, ...s.events]
      .filter((e) => Date.parse(e.at) >= cutoff)
      .slice(0, EVENTS_KEPT);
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
      const due = item.dueAt ? Date.parse(item.dueAt) <= this.now : true;
      try {
        if ((item.stage === "notice" || item.stage === "none") && due) {
          if (grabs >= GRABS_PER_PASS) continue;
          grabs += 1;
          await this.grab(arr, item, setups[item.serviceId]);
        } else if (item.stage === "grabbed") await this.watchDownload(arr, item);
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

  private async grab(arr: Arr, item: LifecycleShrink, setup: CrucibleSetup | undefined) {
    const m = await arr<Json>(
      "GET",
      `/api/v3/movie/${item.movieId}`,
      "read the movie (watch-based quality)",
    );
    if (!m.ok || !m.data)
      return this.stamp(item, { stage: "failed", note: "It's no longer in Radarr." });
    const keep: CrucibleStep = { quality: item.to.quality, maxGB: item.to.maxGB };
    const t = arrTitle(m.data, new Map(), new Date(this.now));
    if (!needsShrink(t.fileQuality, t.sizeGB, keep) || !setup)
      return this.stamp(item, { stage: "done", note: "It already fits; nothing to do." });
    const rel = await arr<Json[]>(
      "GET",
      `/api/v3/release?movieId=${item.movieId}`,
      `look for a smaller copy of ${item.title} (watch-based quality)`,
    );
    const pick =
      rel.ok && Array.isArray(rel.data) ? pickSmaller(rel.data, keep, t.sizeGB) : undefined;
    if (!pick)
      return this.stamp(item, {
        stage: "none",
        dueAt: new Date(this.now + 7 * DAY).toISOString(),
        note: `No ${stepWords(keep)} copy found yet; looking again in a week. Your copy is untouched.`,
      });
    const g = await arr(
      "POST",
      "/api/v3/release",
      `grab a smaller copy of ${item.title} (watch-based quality)`,
      {
        guid: pick.guid,
        indexerId: pick.indexerId,
      },
    );
    if (!g.ok)
      return this.stamp(item, {
        stage: "none",
        dueAt: new Date(this.now + DAY).toISOString(),
        note: `Radarr wouldn't grab it (${g.status}); trying again tomorrow. Your copy is untouched.`,
      });
    this.stamp(item, {
      stage: "grabbed",
      guid: String(pick.guid),
      indexerId: Number(pick.indexerId),
      release: {
        title: String(pick.title ?? ""),
        ...(gb(pick.size) !== undefined ? { sizeGB: gb(pick.size)! } : {}),
      },
      grabbedAt: new Date(this.now).toISOString(),
      attempts: (item.attempts ?? 0) + 1,
      note: `Downloading ${String(pick.title ?? "a smaller copy")}. Your copy stays until it's in and checked.`,
    });
    await recordAudit(this.handle.db, {
      actor: "dragon-control",
      action: `Watch-based quality grabbed a smaller copy of ${item.title} (${stepWords(keep)})`,
      target: `service:${item.serviceId}`,
      detail: { release: pick.title, sizeGB: gb(pick.size) },
    });
  }

  /** Try another copy, or stop after three. */
  private retry(item: LifecycleShrink, why: string, s?: LifecycleState) {
    if ((item.attempts ?? 0) >= MAX_ATTEMPTS) {
      this.stamp(item, {
        stage: "failed",
        note: `${why} Stopped after ${MAX_ATTEMPTS} tries; your copy is untouched.`,
      });
      if (s)
        this.addEvents(s, [
          {
            serviceId: item.serviceId,
            service: item.service,
            movieId: item.movieId,
            title: item.title,
            kind: "shrink-failed",
            sentence: `Couldn't shrink ${item.title}: ${why} Your copy is untouched.`,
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

  private async watchDownload(arr: Arr, item: LifecycleShrink) {
    const q = await arr<Json[]>(
      "GET",
      `/api/v3/queue/details?movieId=${item.movieId}`,
      "check the download (watch-based quality)",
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
            "remove the download (watch-based quality)",
          )
        : undefined;
    if (!d) {
      if (old > GRAB_TIMEOUT_DAYS * DAY) this.retry(item, "The download never showed up.");
      return;
    }
    const state = String(d.trackedDownloadState ?? "");
    const status = String(d.status ?? "").toLowerCase();
    if (state === "failed" || state === "failedPending" || status === "failed") {
      await drop(true);
      return this.retry(item, "That download failed.");
    }
    if (
      state === "importBlocked" ||
      state === "importPending" ||
      (status === "completed" && state !== "importing")
    ) {
      const files = await arr<Json[]>(
        "GET",
        `/api/v3/manualimport?downloadId=${encodeURIComponent(String(d.downloadId ?? ""))}&movieId=${item.movieId}&filterExistingFiles=false`,
        "read the downloaded files (watch-based quality)",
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
        );
      }
      const c = await arr(
        "POST",
        "/api/v3/command",
        `put the smaller copy of ${item.title} in place (watch-based quality)`,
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
      this.retry(item, `It hadn't finished downloading after ${GRAB_TIMEOUT_DAYS} days.`);
    }
  }

  private async confirm(arr: Arr, item: LifecycleShrink, s: LifecycleState) {
    const m = await arr<Json>(
      "GET",
      `/api/v3/movie/${item.movieId}`,
      "check the new copy (watch-based quality)",
    );
    if (!m.ok || !m.data) return;
    const keep: CrucibleStep = { quality: item.to.quality, maxGB: item.to.maxGB };
    const t = arrTitle(m.data, new Map(), new Date(this.now));
    const at = new Date(this.now).toISOString();
    if (needsShrink(t.fileQuality, t.sizeGB, keep)) {
      // Still the old copy: Radarr hasn't imported it (yet).
      if (this.now - Date.parse(item.updatedAt) > DAY)
        this.retry(item, "Radarr didn't put the new copy in place.", s);
      return;
    }
    const problem = replacementProblem(m.data, keep);
    const bin = s.recycleBin[item.serviceId];
    if (problem) {
      this.stamp(item, {
        stage: "failed",
        note: `Replaced, but ${problem}. ${bin ? "The old copy is in Radarr's recycle bin." : "Radarr can download it again."}`,
      });
      this.addEvents(s, [
        {
          serviceId: item.serviceId,
          service: item.service,
          movieId: item.movieId,
          title: item.title,
          kind: "check-failed",
          sentence: `${item.title} was shrunk, but ${problem}. ${bin ? "The old copy is in Radarr's recycle bin." : "Search for it in Radarr to get a good copy."}`,
          at,
        },
      ]);
      return;
    }
    const saved =
      item.from.sizeGB !== undefined && t.sizeGB !== undefined
        ? Math.round((item.from.sizeGB - t.sizeGB) * 10) / 10
        : undefined;
    this.stamp(item, {
      stage: "done",
      note: `Now ${sized(t.fileQuality, t.sizeGB)}${saved ? `; saved ${saved} GB` : ""}.`,
    });
    // A watched copy isn't upgraded back.
    const r = await arr(
      "PUT",
      "/api/v3/movie/editor",
      "stop upgrading a watched movie (watch-based quality)",
      {
        movieIds: [item.movieId],
        monitored: false,
      },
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
        at,
      },
    ]);
    await recordAudit(this.handle.db, {
      actor: "dragon-control",
      action: `Watch-based quality shrank ${item.title} to ${sized(t.fileQuality, t.sizeGB)}`,
      target: `service:${item.serviceId}`,
      detail: { from: item.from, saved },
    });
  }

  /** Protect a movie: never shrunk (a shrink waiting on notice is called off). */
  async protect(serviceId: string, movieId: number, title: string): Promise<LifecycleReport> {
    const s = await this.state();
    const list = s.protected[serviceId] ?? [];
    if (!list.some((p) => p.movieId === movieId)) list.push({ movieId, title });
    s.protected[serviceId] = list;
    s.shrinks = s.shrinks.filter(
      (x) =>
        !(
          x.serviceId === serviceId &&
          x.movieId === movieId &&
          (x.stage === "notice" || x.stage === "none")
        ),
    );
    await this.save(s);
    return this.report();
  }

  async unprotect(serviceId: string, movieId: number): Promise<LifecycleReport> {
    const s = await this.state();
    s.protected[serviceId] = (s.protected[serviceId] ?? []).filter((p) => p.movieId !== movieId);
    await this.save(s);
    return this.report();
  }

  /** Skip the rest of the notice. */
  async shrinkNow(serviceId: string, movieId: number): Promise<LifecycleReport> {
    const s = await this.state();
    const item = s.shrinks.find((x) => x.serviceId === serviceId && x.movieId === movieId);
    if (item && (item.stage === "notice" || item.stage === "none")) {
      item.dueAt = new Date(this.now).toISOString();
      await this.save(s);
      await this.progress();
    }
    return this.report();
  }

  /**
   * The clean exit (Undo, uninstall): every movie Hearth unmonitored is monitored again, and
   * shrinks not yet downloading are called off. Downloads under way finish on Radarr's side
   * (Radarr won't import a smaller copy over a bigger one by itself).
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
            "upgrade these again (watch-based quality off)",
            {
              movieIds: ids,
              monitored: true,
            },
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
