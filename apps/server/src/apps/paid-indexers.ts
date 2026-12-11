import {
  sideCounts,
  type OtherCopy,
  type PaidDownload,
  type PaidIndexersSettings,
  type PaidIndexersView,
  type Side,
} from "@dragon-control/core";
import type { Database } from "../db/client";
import { InvalidRequestError } from "../store/errors";
import { getSetting, setSetting } from "../store/settings";

/**
 * Paid indexers against free ones (packages/core/src/paid-indexers.ts has the why). Reads every
 * download Radarr and Sonarr imported, then searches the other side through Prowlarr for each one
 * (a paid download on the free indexers, a free one on the paid), slowly (one download per tick),
 * so a private tracker never sees a burst. Only reads: nothing is grabbed, and nothing changes in
 * any app. Off until the owner starts it.
 */

const DAY = 86_400_000;
/** New downloads are read from the apps' history this often. */
const DISCOVER_EVERY_MS = 30 * 60_000;
/** After a failed look (an indexer or Prowlarr down), try that download again in this long. */
const RETRY_MS = 60 * 60_000;
/** History pages read per app per discovery (250 records each). */
const MAX_PAGES = 40;
/** Downloads kept (the newest). */
const MAX_GRABS = 3000;
const PAGE = 250;

export interface PaidStore {
  settings: PaidIndexersSettings;
  /** Every imported download since the start day, by `<service id>:<download id>`. */
  downloads: Record<string, PaidDownload>;
  /** The first paid download found, when no start day is set. */
  firstPaid?: string;
  lastDiscoverAt?: string;
  /** What each download is, for searching (kept beside it, not shown). */
  wanted: Record<string, Wanted>;
}

/** What one download was: a movie, one or more episodes, or a whole season. */
export type Wanted =
  | { kind: "movie"; name: string; year?: number }
  | { kind: "episode"; name: string; season: number; episode: number }
  | { kind: "season"; name: string; season: number };

export interface PaidPort {
  /** Radarr, Sonarr and Prowlarr services Hearth watches (sample ones are skipped). */
  services(): Promise<{ id: string; name: string; app: string }[]>;
  /** A GET on that app's API with its vault credential; throws when it doesn't answer. */
  read(serviceId: string, path: string): Promise<unknown>;
}

// ---------------------------------------------------------------- matching (pure)

/** Lower case, accents and apostrophes gone, everything else a space: "Grey's: S01" -> "greys s01". */
export const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** A show's name without the year Sonarr adds to tell remakes apart: "Tracker (2024)" -> "Tracker". */
export const bareName = (s: string) => s.replace(/\s*\((19|20)\d{2}\)\s*$/, "").trim();

/** 2160, 1080, 720 or 480 from a release title; undefined when it doesn't say. */
export function resolutionOf(title: string): number | undefined {
  const t = title.toLowerCase();
  if (/2160p|\b4k\b|\buhd\b/.test(t)) return 2160;
  if (/1080[pi]/.test(t)) return 1080;
  if (/720p/.test(t)) return 720;
  if (/480p|576p|\bsdtv\b|dvdrip|\bxvid\b/.test(t)) return 480;
  return undefined;
}

/** The words after the name, or undefined when the title isn't this name. */
function afterName(name: string, title: string): string[] | undefined {
  const n = fold(name).split(" ").filter(Boolean);
  const t = fold(title).split(" ").filter(Boolean);
  if (!n.length) return undefined;
  // The name starts the title (a leading "the" may be dropped by uploaders, or added).
  const tries = [n, n[0] === "the" ? n.slice(1) : ["the", ...n]];
  for (const want of tries) {
    if (want.length && want.every((w, i) => t[i] === w)) return t.slice(want.length);
  }
  return undefined;
}

/** Seasons and episodes a release title names: "s01e05", "s01e05e06", "s01", "s01 s03", "season 2". */
function tagsOf(rest: string[]): { packs: Set<number>; eps: Set<string> } {
  const packs = new Set<number>();
  const eps = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i]!;
    const ep = /^s(\d{1,2})((?:e\d{1,3})+)$/.exec(w);
    if (ep) {
      const s = Number(ep[1]);
      for (const m of ep[2]!.matchAll(/e(\d{1,3})/g)) eps.add(`${s}:${Number(m[1])}`);
      // "S01E05-E06" folds to "s01e05 e06".
      for (let j = i + 1; j < rest.length && /^e\d{1,3}$/.test(rest[j]!); j++)
        eps.add(`${s}:${Number(rest[j]!.slice(1))}`);
      continue;
    }
    const pack = /^s(\d{1,2})$/.exec(w);
    if (pack) {
      const from = Number(pack[1]);
      const to = /^s(\d{1,2})$/.exec(rest[i + 1] ?? "");
      const end = to ? Number(to[1]) : from;
      for (let s = from; s <= end && s - from < 40; s++) packs.add(s);
      if (to) i++;
      continue;
    }
    if (w === "season" && /^\d{1,2}$/.test(rest[i + 1] ?? "")) {
      packs.add(Number(rest[i + 1]));
      i++;
    }
  }
  return { packs, eps };
}

/** Whether a release is this movie, episode or season. */
export function covers(want: Wanted, title: string): boolean {
  const rest = afterName(want.name, title);
  if (!rest) return false;
  if (want.kind === "movie") {
    if (want.year === undefined) return true;
    // The first year after the name is the movie's (titles can hold another, like "2049").
    const year = rest.find((w) => /^(19|20)\d{2}$/.test(w));
    return year === String(want.year);
  }
  const { packs, eps } = tagsOf(rest);
  if (want.kind === "season") return packs.has(want.season);
  return packs.has(want.season) || eps.has(`${want.season}:${want.episode}`);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** What to type into the indexers. An episode also looks for its season's pack. */
export function queriesFor(want: Wanted): string[] {
  const name = fold(want.name);
  if (want.kind === "movie") return [want.year ? `${name} ${want.year}` : name];
  if (want.kind === "season") return [`${name} S${pad(want.season)}`];
  return [`${name} S${pad(want.season)}E${pad(want.episode)}`, `${name} S${pad(want.season)}`];
}

export interface OtherResult {
  title: string;
  indexer: string;
  publishDate?: string;
  seeders?: number;
}

/**
 * What one look decides: the other side's copy at the same quality or better, with someone
 * seeding, settles it (up within a day of the download: other-first; later: other-later and how
 * long). A copy that's lower quality or unseeded is noted, and the download stays only-here.
 */
export function judge(
  grab: Pick<PaidDownload, "grabbedAt" | "resolution">,
  want: Wanted,
  results: OtherResult[],
  now: Date,
): Pick<PaidDownload, "verdict" | "other" | "lagDays" | "lesser"> {
  const copy = (r: OtherResult): OtherCopy => ({
    indexer: r.indexer,
    title: r.title,
    publishedAt: r.publishDate ?? now.toISOString(),
    ...(r.seeders !== undefined ? { seeders: r.seeders } : {}),
  });
  const matching = results.filter((r) => covers(want, r.title));
  const goodQuality = (r: OtherResult) => {
    if (grab.resolution === undefined) return true;
    const res = resolutionOf(r.title);
    return res !== undefined && res >= grab.resolution;
  };
  const seeded = (r: OtherResult) => r.seeders === undefined || r.seeders > 0;
  const good = matching
    .filter((r) => goodQuality(r) && seeded(r))
    .map(copy)
    .sort((a, b) => Date.parse(a.publishedAt!) - Date.parse(b.publishedAt!));
  const first = good[0];
  if (first) {
    const lag = (Date.parse(first.publishedAt!) - Date.parse(grab.grabbedAt)) / DAY;
    // Up within a day of the download: the other side's copy would have done.
    return lag <= 1
      ? { verdict: "other-first", other: first }
      : { verdict: "other-later", other: first, lagDays: Math.round(lag * 10) / 10 };
  }
  const lowQ = matching.find((r) => seeded(r));
  if (lowQ) return { verdict: "only-here", lesser: { ...copy(lowQ), why: "quality" } };
  const dead = matching.find((r) => goodQuality(r));
  if (dead) return { verdict: "only-here", lesser: { ...copy(dead), why: "seeders" } };
  return { verdict: "only-here" };
}

/** When to look again for a download the other side doesn't have: often at first, then less. */
export function nextLook(grabbedAt: string, now: Date): string {
  const age = now.getTime() - Date.parse(grabbedAt);
  const gap =
    age < 14 * DAY ? DAY : age < 60 * DAY ? 3 * DAY : age < 365 * DAY ? 7 * DAY : 30 * DAY;
  return new Date(now.getTime() + gap).toISOString();
}

// ---------------------------------------------------------------- reading the apps

interface HistoryRecord {
  date?: string;
  eventType?: string | number;
  downloadId?: string;
  sourceTitle?: string;
  movieId?: number;
  episodeId?: number;
  movie?: { title?: string; year?: number };
  series?: { title?: string };
  episode?: { seasonNumber?: number; episodeNumber?: number };
  data?: Record<string, string | undefined>;
}

/** Radarr and Sonarr write the protocol as a number (1 Usenet, 2 torrent); older ones as a word. */
const isUsenet = (r: HistoryRecord) => /^(1|usenet)$/i.test(r.data?.protocol ?? "");

/** Indexer names without the *arr's "(Prowlarr)" suffix, compared loosely. */
const cleanIndexer = (s: string) => s.replace(/\s*\(Prowlarr\)\s*$/i, "").trim();
const loose = (s: string) =>
  cleanIndexer(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

/** One app's records of one kind (1 grabbed, 3 imported), newest first, back to `since`. */
async function historySince(
  port: PaidPort,
  serviceId: string,
  app: "radarr" | "sonarr",
  eventType: 1 | 3,
  since: number | undefined,
): Promise<HistoryRecord[]> {
  const extra = app === "radarr" ? "includeMovie=true" : "includeSeries=true&includeEpisode=true";
  const out: HistoryRecord[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const raw = (await port.read(
      serviceId,
      `/api/v3/history?page=${page}&pageSize=${PAGE}&sortKey=date&sortDirection=descending&eventType=${eventType}&${extra}`,
    )) as { records?: HistoryRecord[]; totalRecords?: number } | undefined;
    const records = Array.isArray(raw?.records) ? raw.records : [];
    let older = false;
    for (const r of records) {
      if (since !== undefined && Date.parse(r.date ?? "") < since) older = true;
      else out.push(r);
    }
    if (older || records.length < PAGE) break;
  }
  return out;
}

/** What a Radarr or Sonarr download was, from its grab records (a season pack has one per episode). */
function wantedOf(app: "radarr" | "sonarr", records: HistoryRecord[]): Wanted | undefined {
  const r = records[0]!;
  if (app === "radarr") {
    const name = r.movie?.title;
    return name
      ? { kind: "movie", name, ...(r.movie?.year ? { year: r.movie.year } : {}) }
      : undefined;
  }
  const name = r.series?.title ? bareName(r.series.title) : undefined;
  const eps = records
    .map((x) => x.episode)
    .filter(
      (e): e is { seasonNumber: number; episodeNumber: number } =>
        Number.isInteger(e?.seasonNumber) && Number.isInteger(e?.episodeNumber),
    );
  if (!name || !eps.length) return undefined;
  const season = eps[0]!.seasonNumber;
  const tagged = /s\d{1,2}e\d{1,3}/i.test(r.sourceTitle ?? "");
  if (eps.length > 1 && !tagged && eps.every((e) => e.seasonNumber === season))
    return { kind: "season", name, season };
  const episode = Math.min(
    ...eps.filter((e) => e.seasonNumber === season).map((e) => e.episodeNumber),
  );
  return { kind: "episode", name, season, episode };
}

const label = (w: Wanted) =>
  w.kind === "movie"
    ? `${w.name}${w.year ? ` (${w.year})` : ""}`
    : w.kind === "season"
      ? `${w.name} season ${w.season}`
      : `${w.name} S${pad(w.season)}E${pad(w.episode)}`;

// ---------------------------------------------------------------- the service

const EMPTY: PaidStore = { settings: { on: false }, downloads: {}, wanted: {} };

type Indexer = { id: number; name: string; protocol: string; paid: boolean };

export class PaidIndexers {
  private running?: Promise<void>;

  constructor(
    private readonly db: Database,
    private readonly port: PaidPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async load(): Promise<PaidStore> {
    const s = await getSetting(this.db, "paid_indexers");
    return s ? { ...EMPTY, ...s } : structuredClone(EMPTY);
  }

  private save(s: PaidStore) {
    return setSetting(this.db, "paid_indexers", s);
  }

  /** Radarr/Sonarr and the first Prowlarr, or why it can't run. */
  private async sources() {
    const all = await this.port.services();
    const arrs = all.filter((s) => s.app === "radarr" || s.app === "sonarr") as {
      id: string;
      name: string;
      app: "radarr" | "sonarr";
    }[];
    const prowlarr = all.find((s) => s.app === "prowlarr");
    const blocked = !prowlarr
      ? "This needs Prowlarr: Hearth searches your other indexers through it."
      : !arrs.length
        ? "This needs Radarr or Sonarr: their history says which indexer each download came from."
        : undefined;
    return { arrs, prowlarr, blocked };
  }

  /** Prowlarr's enabled indexers, each marked paid or not (unset: Usenet ones are paid). */
  private async indexers(prowlarrId: string, settings: PaidIndexersSettings): Promise<Indexer[]> {
    const raw = await this.port.read(prowlarrId, "/api/v1/indexer");
    const list = (Array.isArray(raw) ? raw : []) as {
      id?: number;
      name?: string;
      protocol?: string;
      enable?: boolean;
    }[];
    return list
      .filter((i) => Number.isInteger(i.id) && i.enable !== false)
      .map((i) => {
        const protocol = i.protocol ?? "torrent";
        return {
          id: i.id!,
          name: i.name ?? `Indexer ${i.id}`,
          protocol,
          paid: settings.paid ? settings.paid.includes(i.id!) : protocol === "usenet",
        };
      });
  }

  async view(): Promise<PaidIndexersView> {
    const s = await this.load();
    const { prowlarr, blocked } = await this.sources();
    let indexers: Indexer[] = [];
    let why = blocked;
    if (prowlarr) {
      try {
        indexers = await this.indexers(prowlarr.id, s.settings);
        if (!indexers.some((i) => i.paid))
          why ??= "Mark the indexers you pay for below, so Hearth knows what to compare.";
        else if (!indexers.some((i) => !i.paid))
          why ??= "Every indexer is marked paid, so there's nothing to compare them with.";
      } catch {
        why ??=
          "Prowlarr didn't answer, so its indexers couldn't be listed. Hearth tries again on its own.";
      }
    }
    const all = Object.values(s.downloads).sort(
      (a, b) => Date.parse(b.grabbedAt) - Date.parse(a.grabbedAt),
    );
    const paid = all.filter((d) => d.side === "paid");
    const groups = new Map<string, PaidDownload[]>();
    for (const d of paid) groups.set(d.indexer, [...(groups.get(d.indexer) ?? []), d]);
    const byIndexer = [...groups].map(([name, list]) => {
      const ix = indexers.find((i) => loose(i.name) === loose(name));
      const cost = ix ? s.settings.yearlyCost?.[String(ix.id)] : undefined;
      return {
        name,
        ...(ix ? { id: ix.id } : {}),
        ...(cost !== undefined ? { yearlyCost: cost } : {}),
        ...sideCounts(list),
      };
    });
    byIndexer.sort((a, b) => b.downloads - a.downloads);
    const since = s.settings.since ?? s.firstPaid;
    return {
      settings: s.settings,
      ...(since
        ? { since, spanDays: Math.max(0, (this.now().getTime() - Date.parse(since)) / DAY) }
        : {}),
      indexers,
      paid: sideCounts(paid),
      free: sideCounts(all.filter((d) => d.side === "free")),
      byIndexer,
      downloads: all,
      ...(why ? { blocked: why } : {}),
      queued: all.filter((d) => d.verdict === "unchecked").length,
      ...(s.lastDiscoverAt ? { lastDiscoverAt: s.lastDiscoverAt } : {}),
    };
  }

  async setSettings(change: Partial<PaidIndexersSettings>): Promise<PaidIndexersView> {
    const s = await this.load();
    if (
      change.since !== undefined &&
      change.since !== "" &&
      !/^\d{4}-\d{2}-\d{2}$/.test(change.since)
    )
      throw new InvalidRequestError("A start day looks like 2026-03-01.");
    for (const v of Object.values(change.yearlyCost ?? {}))
      if (!Number.isFinite(v) || v < 0 || v > 100_000)
        throw new InvalidRequestError("A yearly cost is a number, like 60.");
    const next: PaidIndexersSettings = { ...s.settings };
    if (change.on !== undefined) next.on = change.on;
    if (change.since !== undefined) {
      if (change.since) next.since = change.since;
      else delete next.since;
    }
    if (change.paid !== undefined) next.paid = [...new Set(change.paid)];
    if (change.yearlyCost !== undefined) next.yearlyCost = change.yearlyCost;
    // A new start day or a different set of paid indexers: everything is read again.
    const redo =
      (change.since !== undefined && change.since !== (s.settings.since ?? "")) ||
      (change.paid !== undefined &&
        JSON.stringify([...next.paid!].sort()) !==
          JSON.stringify([...(s.settings.paid ?? [])].sort()));
    s.settings = next;
    if (redo) {
      s.downloads = {};
      s.wanted = {};
      delete s.firstPaid;
      delete s.lastDiscoverAt;
    }
    await this.save(s);
    // Starting it, or a change that needs everything read again, reads the apps at once.
    if (next.on && !s.lastDiscoverAt) void this.tick(true);
    return this.view();
  }

  /** Read new downloads now (the page's button), then carry on as usual. */
  async discoverNow(): Promise<PaidIndexersView> {
    await this.tick(true);
    return this.view();
  }

  /** On a 30-second timer: new downloads every half hour, then one download looked for. */
  tick(forceDiscover = false): Promise<void> {
    this.running ??= this.run(forceDiscover).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** Waits for a tick in progress (tests). */
  async idle() {
    while (this.running) await this.running;
  }

  private async run(forceDiscover: boolean) {
    const s = await this.load();
    if (!s.settings.on) return;
    const { arrs, prowlarr, blocked } = await this.sources();
    if (blocked || !prowlarr) return;
    let indexers: Indexer[];
    try {
      indexers = await this.indexers(prowlarr.id, s.settings);
    } catch {
      return; // Prowlarr is down: nothing is marked, and the next tick tries again.
    }
    if (!indexers.some((i) => i.paid) || !indexers.some((i) => !i.paid)) return;
    const now = this.now();
    if (
      forceDiscover ||
      !s.lastDiscoverAt ||
      now.getTime() - Date.parse(s.lastDiscoverAt) >= DISCOVER_EVERY_MS
    ) {
      await this.discover(s, arrs, indexers, now);
      await this.save(s);
    }
    await this.lookOnce(s, prowlarr.id, indexers, now);
  }

  /**
   * Every download Radarr and Sonarr imported since the start day, from either side. A free one
   * whose movie or episode had a paid grab first that never imported is marked paidFailed.
   */
  private async discover(
    s: PaidStore,
    arrs: { id: string; name: string; app: "radarr" | "sonarr" }[],
    indexers: Indexer[],
    now: Date,
  ) {
    const since = s.settings.since ? Date.parse(`${s.settings.since}T00:00:00`) : undefined;
    const paid = new Set(indexers.filter((i) => i.paid).map((i) => loose(i.name)));
    const known = new Set(indexers.map((i) => loose(i.name)));
    // An indexer added straight to Radarr or Sonarr isn't in Prowlarr: with nothing marked yet,
    // a Usenet one counts as paid, as Prowlarr's do.
    const sideOf = (r: HistoryRecord): Side => {
      const name = loose(r.data?.indexer ?? "");
      if (name && known.has(name)) return paid.has(name) ? "paid" : "free";
      return !s.settings.paid && isUsenet(r) ? "paid" : "free";
    };
    const itemOf = (r: HistoryRecord) => r.movieId ?? r.episodeId;
    let firstPaid = s.firstPaid;
    for (const arr of arrs) {
      let grabs: HistoryRecord[];
      let imports: HistoryRecord[];
      try {
        [grabs, imports] = await Promise.all([
          historySince(this.port, arr.id, arr.app, 1, since),
          historySince(this.port, arr.id, arr.app, 3, since),
        ]);
      } catch {
        continue; // One app down never hides the others; it's read next time.
      }
      const imported = new Set(imports.map((r) => r.downloadId?.toLowerCase()).filter(Boolean));
      // Paid grabs that never imported, by movie or episode, to tell "failed" from "not there".
      const failedPaid = new Map<number, number>();
      for (const r of grabs) {
        const item = itemOf(r);
        const id = r.downloadId?.toLowerCase();
        if (item === undefined || (id && imported.has(id)) || sideOf(r) !== "paid") continue;
        const at = Date.parse(r.date ?? "");
        failedPaid.set(item, Math.min(failedPaid.get(item) ?? Infinity, at));
      }
      const byId = new Map<string, HistoryRecord[]>();
      for (const r of grabs) {
        const id = r.downloadId?.toLowerCase();
        if (!id || !imported.has(id)) continue;
        byId.set(id, [...(byId.get(id) ?? []), r]);
      }
      for (const [id, records] of byId) {
        const r = records[0]!;
        const side = sideOf(r);
        if (
          side === "paid" &&
          !since &&
          (!firstPaid || Date.parse(r.date!) < Date.parse(firstPaid))
        )
          firstPaid = r.date;
        const key = `${arr.id}:${id}`;
        if (s.downloads[key]) continue;
        const want = wantedOf(arr.app, records);
        if (!want) continue;
        const release = r.sourceTitle ?? label(want);
        const res = resolutionOf(release);
        const failedAt = records
          .map((x) => failedPaid.get(itemOf(x) ?? -1))
          .find((t) => t !== undefined && t < Date.parse(r.date ?? ""));
        s.wanted[key] = want;
        s.downloads[key] = {
          key,
          app: arr.app,
          side,
          title: label(want),
          release,
          indexer: cleanIndexer(r.data?.indexer ?? "") || (isUsenet(r) ? "Usenet" : "Torrent"),
          grabbedAt: r.date ?? now.toISOString(),
          ...(res ? { resolution: res } : {}),
          verdict: "unchecked",
          ...(side === "free" && failedAt !== undefined ? { paidFailed: true } : {}),
          checks: 0,
        };
      }
    }
    if (firstPaid) s.firstPaid = firstPaid;
    // Keep the newest.
    const keys = Object.keys(s.downloads);
    if (keys.length > MAX_GRABS) {
      const old = keys
        .sort(
          (a, b) => Date.parse(s.downloads[a]!.grabbedAt) - Date.parse(s.downloads[b]!.grabbedAt),
        )
        .slice(0, keys.length - MAX_GRABS);
      for (const k of old) {
        delete s.downloads[k];
        delete s.wanted[k];
      }
    }
    s.lastDiscoverAt = now.toISOString();
  }

  /** Looks for the one download most in need of it: never looked at first, then the most overdue. */
  private async lookOnce(s: PaidStore, prowlarrId: string, indexers: Indexer[], now: Date) {
    const sideIds = (side: Side) =>
      indexers.filter((i) => (side === "paid" ? !i.paid : i.paid)).map((i) => i.id);
    const due = Object.values(s.downloads)
      .filter(
        (g) =>
          s.wanted[g.key] &&
          sideIds(g.side).length > 0 &&
          (g.verdict === "unchecked" || g.verdict === "only-here") &&
          // Never looked at: due at once, unless a failed look set a retry time.
          (g.nextCheckAt === undefined || Date.parse(g.nextCheckAt) <= now.getTime()),
      )
      .sort(
        (a, b) =>
          Number(b.verdict === "unchecked") - Number(a.verdict === "unchecked") ||
          Date.parse(a.nextCheckAt ?? a.grabbedAt) - Date.parse(b.nextCheckAt ?? b.grabbedAt),
      );
    const g = due[0];
    if (!g) return;
    const want = s.wanted[g.key]!;
    // The other side: free indexers for a paid download, paid ones for a free download.
    const ids = sideIds(g.side);
    const cat = want.kind === "movie" ? 2000 : 5000;
    const results: OtherResult[] = [];
    try {
      for (const q of queriesFor(want)) {
        const params = new URLSearchParams({ query: q, type: "search", limit: "100", offset: "0" });
        for (const id of ids) params.append("indexerIds", String(id));
        params.append("categories", String(cat));
        const raw = await this.port.read(prowlarrId, `/api/v1/search?${params.toString()}`);
        for (const r of (Array.isArray(raw) ? raw : []) as Record<string, unknown>[]) {
          if (typeof r.title !== "string") continue;
          results.push({
            title: r.title,
            indexer: typeof r.indexer === "string" ? r.indexer : "?",
            ...(typeof r.publishDate === "string" ? { publishDate: r.publishDate } : {}),
            ...(typeof r.seeders === "number" && r.protocol !== "usenet"
              ? { seeders: r.seeders }
              : {}),
          });
        }
      }
    } catch (e) {
      g.error = `The search didn't finish (${e instanceof Error ? e.message : String(e)}). Hearth tries again in an hour.`;
      g.nextCheckAt = new Date(now.getTime() + RETRY_MS).toISOString();
      await this.save(s);
      return;
    }
    const verdict = judge(g, want, results, now);
    delete g.error;
    delete g.other;
    delete g.lagDays;
    delete g.lesser;
    Object.assign(g, verdict);
    g.checks++;
    g.checkedAt = now.toISOString();
    if (g.verdict === "only-here") g.nextCheckAt = nextLook(g.grabbedAt, now);
    else delete g.nextCheckAt;
    await this.save(s);
  }
}
