import { randomUUID } from "node:crypto";
import { constants as FS } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  DEFAULT_IMPORTER_SETTINGS,
  IMPORT_FORMATS,
  SYNC_INTERVALS,
  SYNC_INTERVAL_MS,
  importUrlProblem,
  layoutProblem,
  parseVideoTitle,
  trackPath,
  type ImporterSettings,
  type ImporterSource,
  type ImporterTrack,
  type ImporterView,
  type MatchCandidate,
  type MatchQuery,
  type SyncInterval,
  type TrackStatus,
  type TrackTags,
} from "@dragon-control/core";
import type { Database } from "../db/client";
import * as t from "../db/schema";
import { ConflictError, InvalidRequestError, NotFoundError } from "../store/errors";
import { getSetting, setSetting } from "../store/settings";
import type { ImporterPlex, PlexMusicLibrary } from "./plex";
import {
  Unavailable,
  WORK_DIR,
  digest,
  type Entry,
  type ImporterTools,
  type SourceInfo,
} from "./tools";

/**
 * The Media Importer (the owner's spec, 12-14). See core's media-importer.ts for the rules and tools.ts for the container.
 *
 * Everything runs mechanically, without Ember: a pass every few seconds (index.ts) checks the
 * playlists that are due, starts songs up to the concurrency, and keeps Plex in step. Each song:
 * downloaded into its own folder inside the hidden working folder, identified on MusicBrainz,
 * tagged, then moved into the library in one step (never over an existing file). A song Hearth
 * isn't sure of waits in Needs a look with its best guesses; the rest carry on. A failed song
 * never stops its playlist. Songs being fetched when Hearth stops are started again next time.
 *
 * Nothing in the library is ever deleted or overwritten: removing a playlist, cancelling, or a
 * song leaving its source playlist leaves every filed song where it is.
 */

type TrackRow = typeof t.importerTracks.$inferSelect;
type SourceRow = typeof t.importerSources.$inferSelect;

export interface Identify {
  search(q: MatchQuery): Promise<MatchCandidate[]>;
  cover(releaseId: string): Promise<Buffer | undefined>;
}

export interface ImporterDeps {
  db: Database;
  tools: ImporterTools;
  mb: Identify;
  plex?: ImporterPlex;
  now?: () => number;
  /** Free bytes on the music folder's drive (tests stand in). */
  free?: (dir: string) => Promise<number>;
  log?: (msg: string, err?: unknown) => void;
  /** How often Plex is kept in step (a minute; the sample Hearth goes faster). */
  plexEveryMs?: number;
}

/** Waits before another try: a minute, five, half an hour. After the fourth try it has failed. */
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000];
const MAX_TRIES = 4;
/**
 * When MusicBrainz is busy, a downloaded song keeps its file and Hearth asks again: in 2 minutes,
 * 10, half an hour, 2 hours, then 6. After that it waits in Needs a look, saying so.
 */
const MB_WAIT_MS = [2 * 60_000, 10 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000];
const BUSY_NOTE = "MusicBrainz is busy; Hearth will ask again soon.";
/** Reviews written by older Hearths when MusicBrainz was busy: these songs are asked again. */
const OLD_BUSY_REVIEW = "MusicBrainz couldn't be asked%";
/** Below this much free space, new downloads wait. */
const MIN_FREE = 1024 ** 3;

export class MediaImporter {
  private readonly active = new Map<string, AbortController>();
  private readonly progress = new Map<string, number>();
  private ticking = false;
  private started = false;
  private lastPlex = 0;
  private lastScan = 0;
  /** Songs were filed since Plex's last scan (true at start: Hearth may have stopped before one). */
  private needScan = true;
  private engineCache?: { at: number; value: ImporterView["engine"] };
  private libsCache?: { at: number; value: PlexMusicLibrary[] };
  /** Why new downloads are held, in plain words (a full drive). */
  private held?: string;

  constructor(private readonly d: ImporterDeps) {}

  private now() {
    return this.d.now?.() ?? Date.now();
  }
  private iso(ms = this.now()) {
    return new Date(ms).toISOString();
  }

  /* ---------- Settings ---------- */

  async settings(): Promise<ImporterSettings> {
    return {
      ...DEFAULT_IMPORTER_SETTINGS,
      ...((await getSetting(this.d.db, "media_importer")) ?? {}),
    };
  }

  async saveSettings(patch: Partial<ImporterSettings>): Promise<ImporterSettings> {
    const cur = await this.settings();
    const next: ImporterSettings = { ...cur, ...patch };
    if (patch.library !== undefined) {
      if (!path.isAbsolute(patch.library))
        throw new InvalidRequestError("Give the music folder's full path.");
      const st = await fs.stat(patch.library).catch(() => undefined);
      if (!st?.isDirectory()) throw new InvalidRequestError("That music folder isn't there.");
      next.library = path.resolve(patch.library);
    }
    if (!IMPORT_FORMATS.includes(next.format))
      throw new InvalidRequestError("Pick a format from the list.");
    if (![128, 192, 256, 320].includes(next.quality))
      throw new InvalidRequestError("Pick a quality from the list.");
    if (!SYNC_INTERVALS.includes(next.interval))
      throw new InvalidRequestError("Pick how often from the list.");
    next.concurrency = Math.max(1, Math.min(4, Math.round(next.concurrency)));
    next.bandwidthKBs = Math.max(0, Math.min(1_000_000, Math.round(next.bandwidthKBs)));
    next.sureAt = Math.max(50, Math.min(100, Math.round(next.sureAt)));
    const bad = layoutProblem(next.layout);
    if (bad) throw new InvalidRequestError(bad);
    await setSetting(this.d.db, "media_importer", next);
    return next;
  }

  /** Installs the importer container for this music folder (and links the Plex library, if picked). */
  async setup(input: { library: string; plex?: { serviceId: string; section: string } }) {
    let plex: ImporterSettings["plex"];
    if (input.plex) {
      const lib = (await this.plexLibraries(true)).find(
        (l) => l.serviceId === input.plex!.serviceId && l.section === input.plex!.section,
      );
      if (!lib) throw new InvalidRequestError("That Plex music library isn't there.");
      plex = { serviceId: lib.serviceId, section: lib.section, name: lib.name };
    }
    const s = await this.saveSettings({ library: input.library, ...(plex ? { plex } : {}) });
    await this.d.tools.install(s.library!);
    this.engineCache = undefined;
    return s;
  }

  async updateYtdlp(): Promise<string> {
    const v = await this.d.tools.updateYtdlp();
    this.engineCache = undefined;
    return v;
  }

  private async engine(fresh = false) {
    if (!fresh && this.engineCache && this.now() - this.engineCache.at < 30_000)
      return this.engineCache.value;
    const value = await this.d.tools.status().catch((e: unknown): ImporterView["engine"] => ({
      state: "no-docker",
      message: e instanceof Error ? e.message : "Docker couldn't be reached.",
    }));
    this.engineCache = { at: this.now(), value };
    return value;
  }

  private async plexLibraries(fresh = false): Promise<PlexMusicLibrary[]> {
    if (!this.d.plex) return [];
    if (!fresh && this.libsCache && this.now() - this.libsCache.at < 5 * 60_000)
      return this.libsCache.value;
    const value = await this.d.plex.libraries().catch(() => []);
    this.libsCache = { at: this.now(), value };
    return value;
  }

  /* ---------- What the panel shows ---------- */

  async view(): Promise<ImporterView> {
    const [engine, settings, libs, sources, counts] = await Promise.all([
      this.engine(),
      this.settings(),
      this.plexLibraries(),
      this.d.db.select().from(t.importerSources).orderBy(desc(t.importerSources.createdAt)).all(),
      this.d.db
        .select({
          status: t.importerTracks.status,
          n: sql<number>`count(*)`,
          bytes: sql<number>`coalesce(sum(${t.importerTracks.bytes}), 0)`,
        })
        .from(t.importerTracks)
        .groupBy(t.importerTracks.status)
        .all(),
    ]);
    const n = (s: TrackStatus) => counts.find((c) => c.status === s)?.n ?? 0;
    const perSource = await this.d.db
      .select({
        sourceId: t.importerEntries.sourceId,
        status: t.importerTracks.status,
        removed: sql<number>`${t.importerEntries.removedAt} is not null`,
        n: sql<number>`count(*)`,
      })
      .from(t.importerEntries)
      .innerJoin(t.importerTracks, eq(t.importerTracks.id, t.importerEntries.trackId))
      .groupBy(
        t.importerEntries.sourceId,
        t.importerTracks.status,
        sql`${t.importerEntries.removedAt} is not null`,
      )
      .all();
    const engineView =
      this.held && engine.state === "ready" ? { ...engine, message: this.held } : engine;
    return {
      engine: engineView,
      settings,
      plexLibraries: libs,
      overview: {
        tracks: n("done"),
        active: n("downloading") + n("identifying"),
        queued: n("queued"),
        failed: n("failed") + n("unavailable"),
        review: n("review"),
        subscriptions: sources.filter((s) => s.subscribed).length,
        bytes: counts.find((c) => c.status === "done")?.bytes ?? 0,
        servers: settings.plex ? [settings.plex.name] : [],
      },
      sources: sources.map((s) =>
        this.sourceView(
          s,
          perSource.filter((p) => p.sourceId === s.id),
        ),
      ),
    };
  }

  private sourceView(
    s: SourceRow,
    rows: { status: string; removed: number | boolean; n: number }[],
  ): ImporterSource {
    const live = rows.filter((r) => !r.removed);
    const sum = (f: (st: string) => boolean) =>
      live.filter((r) => f(r.status)).reduce((a, r) => a + r.n, 0);
    return {
      id: s.id,
      url: s.url,
      title: s.title,
      kind: s.kind,
      subscribed: s.subscribed,
      interval: s.interval as SyncInterval,
      paused: s.paused,
      total: sum(() => true),
      done: sum((st) => st === "done"),
      pending: sum((st) => st === "queued" || st === "downloading" || st === "identifying"),
      failed: sum((st) => st === "failed" || st === "unavailable"),
      review: sum((st) => st === "review"),
      removed: rows.filter((r) => r.removed).reduce((a, r) => a + r.n, 0),
      ...(s.lastSync ? { lastSync: s.lastSync } : {}),
      ...(s.nextSync && s.subscribed ? { nextSync: s.nextSync } : {}),
      ...(s.plexPlaylist ? { plexPlaylist: s.plexPlaylist } : {}),
      ...(s.error ? { error: s.error } : {}),
      createdAt: s.createdAt,
    };
  }

  /** Songs for the Queue and Needs a look tabs (newest change first), with their playlists. */
  async tracks(q: {
    status?: TrackStatus[];
    source?: string;
    limit?: number;
    offset?: number;
  }): Promise<{
    tracks: ImporterTrack[];
    total: number;
  }> {
    const where = and(
      q.status?.length ? inArray(t.importerTracks.status, q.status) : undefined,
      q.source
        ? inArray(
            t.importerTracks.id,
            this.d.db
              .select({ id: t.importerEntries.trackId })
              .from(t.importerEntries)
              .where(eq(t.importerEntries.sourceId, q.source)),
          )
        : undefined,
    );
    const total =
      (
        await this.d.db
          .select({ n: sql<number>`count(*)` })
          .from(t.importerTracks)
          .where(where)
          .get()
      )?.n ?? 0;
    const rows = await this.d.db
      .select()
      .from(t.importerTracks)
      .where(where)
      .orderBy(desc(t.importerTracks.updatedAt))
      .limit(Math.min(500, q.limit ?? 100))
      .offset(q.offset ?? 0)
      .all();
    const memberships = rows.length
      ? await this.d.db
          .select({
            trackId: t.importerEntries.trackId,
            title: t.importerSources.title,
            kind: t.importerSources.kind,
          })
          .from(t.importerEntries)
          .innerJoin(t.importerSources, eq(t.importerSources.id, t.importerEntries.sourceId))
          .where(
            and(
              inArray(
                t.importerEntries.trackId,
                rows.map((r) => r.id),
              ),
              isNull(t.importerEntries.removedAt),
            ),
          )
          .all()
      : [];
    return {
      total,
      tracks: rows.map((r) =>
        this.trackView(
          r,
          memberships
            .filter((m) => m.trackId === r.id && m.kind === "playlist")
            .map((m) => m.title),
        ),
      ),
    };
  }

  private trackView(r: TrackRow, playlists: string[]): ImporterTrack {
    const p = this.progress.get(r.id);
    return {
      id: r.id,
      sourceTitle: r.sourceTitle,
      sourceUrl: r.sourceUrl,
      ...(r.channel ? { channel: r.channel } : {}),
      status: r.status as TrackStatus,
      ...(p !== undefined && r.status === "downloading" ? { progress: p } : {}),
      ...(r.tags ? { tags: r.tags as TrackTags } : {}),
      ...(r.confidence !== null ? { confidence: r.confidence } : {}),
      ...(r.path ? { path: r.path } : {}),
      ...(r.error ? { error: r.error } : {}),
      attempts: r.attempts,
      ...(r.review ? { review: r.review } : {}),
      ...(r.candidates ? { candidates: r.candidates as MatchCandidate[] } : {}),
      playlists,
      updatedAt: r.updatedAt,
    };
  }

  /* ---------- Asking for songs ---------- */

  /**
   * Adds links (songs or playlists). Each becomes a source that the next pass reads (a playlist of
   * hundreds can take a while to list), so this answers at once. A link already added is not
   * added again; asking to subscribe to it turns its subscription on.
   */
  async submit(urls: string[], opts: { subscribe?: boolean; interval?: SyncInterval } = {}) {
    if (!urls.length) throw new InvalidRequestError("Paste at least one link.");
    if (urls.length > 50) throw new InvalidRequestError("Up to 50 links at a time.");
    const s = await this.settings();
    if (!s.library) throw new ConflictError("Set up the importer first: pick the music folder.");
    const problems = urls
      .map((u) => ({ url: u, problem: importUrlProblem(u) }))
      .filter((p) => p.problem);
    if (problems.length)
      throw new InvalidRequestError(`${problems[0]!.url}: ${problems[0]!.problem}`);
    const interval = opts.interval ?? s.interval;
    const added: string[] = [];
    for (const raw of urls) {
      const url = new URL(raw.trim()).toString();
      const existing = await this.d.db
        .select()
        .from(t.importerSources)
        .where(eq(t.importerSources.url, url))
        .get();
      if (existing) {
        await this.d.db
          .update(t.importerSources)
          .set({
            nextSync: this.iso(),
            ...(opts.subscribe ? { subscribed: true, interval } : {}),
          })
          .where(eq(t.importerSources.id, existing.id));
        added.push(existing.id);
        continue;
      }
      const id = randomUUID();
      await this.d.db.insert(t.importerSources).values({
        id,
        url,
        title: new URL(url).hostname.replace(/^www\./, ""),
        kind: "playlist",
        subscribed: Boolean(opts.subscribe),
        interval,
        paused: false,
        nextSync: this.iso(),
        createdAt: this.iso(),
      });
      added.push(id);
    }
    return { added };
  }

  async editSource(
    id: string,
    patch: { subscribed?: boolean; interval?: SyncInterval; paused?: boolean; title?: string },
  ) {
    const s = await this.source(id);
    if (patch.interval && !SYNC_INTERVALS.includes(patch.interval))
      throw new InvalidRequestError("Pick how often from the list.");
    const title = patch.title?.trim();
    if (patch.title !== undefined && !title)
      throw new InvalidRequestError("Give the playlist a name.");
    const interval = patch.interval ?? (s.interval as SyncInterval);
    const subscribed = patch.subscribed ?? s.subscribed;
    const every = SYNC_INTERVAL_MS[interval];
    await this.d.db
      .update(t.importerSources)
      .set({
        ...patch,
        ...(title ? { title } : {}),
        // A new schedule counts from the last check.
        nextSync:
          subscribed && every
            ? this.iso(
                Math.max(this.now(), (s.lastSync ? Date.parse(s.lastSync) : this.now()) + every),
              )
            : s.lastSync
              ? null
              : s.nextSync,
      })
      .where(eq(t.importerSources.id, id));
  }

  async syncNow(id: string) {
    await this.source(id);
    await this.d.db
      .update(t.importerSources)
      .set({ nextSync: this.iso(), error: null })
      .where(eq(t.importerSources.id, id));
    void this.tick();
  }

  /**
   * Stops importing a playlist: its waiting songs are cancelled (unless another playlist also
   * wants them), and it is no longer checked. Its filed songs, and its Plex playlist, stay.
   */
  async removeSource(id: string) {
    await this.source(id);
    const mine = await this.d.db
      .select()
      .from(t.importerEntries)
      .where(eq(t.importerEntries.sourceId, id))
      .all();
    await this.d.db.delete(t.importerEntries).where(eq(t.importerEntries.sourceId, id));
    await this.d.db.delete(t.importerSources).where(eq(t.importerSources.id, id));
    for (const e of mine) await this.cancelIfOrphan(e.trackId);
  }

  /** Cancels a playlist's songs that are still waiting or being fetched (filed ones stay). */
  async cancelSource(id: string) {
    await this.source(id);
    const mine = await this.d.db
      .select()
      .from(t.importerEntries)
      .where(eq(t.importerEntries.sourceId, id))
      .all();
    for (const e of mine) await this.cancel(e.trackId, true);
  }

  private async cancelIfOrphan(trackId: string) {
    const still = await this.d.db
      .select()
      .from(t.importerEntries)
      .where(eq(t.importerEntries.trackId, trackId))
      .get();
    if (!still) await this.cancel(trackId, true);
  }

  private async source(id: string) {
    const s = await this.d.db
      .select()
      .from(t.importerSources)
      .where(eq(t.importerSources.id, id))
      .get();
    if (!s) throw new NotFoundError("That playlist isn't in the importer.");
    return s;
  }

  private async track(id: string) {
    const r = await this.d.db
      .select()
      .from(t.importerTracks)
      .where(eq(t.importerTracks.id, id))
      .get();
    if (!r) throw new NotFoundError("That song isn't in the importer.");
    return r;
  }

  /* ---------- Song actions ---------- */

  /** Stops a song (waiting, downloading, or waiting for review). A filed song stays filed. */
  async cancel(id: string, quiet = false) {
    const r = await this.track(id).catch((e) => {
      if (quiet) return undefined;
      throw e;
    });
    if (!r) return;
    if (r.status === "done" || r.status === "cancelled") {
      if (!quiet && r.status === "done")
        throw new ConflictError("That song is already in your library.");
      return;
    }
    this.active.get(id)?.abort();
    await this.set(id, { status: "cancelled", error: null, nextTry: null });
    await this.clean(id);
  }

  /** Tries a failed, unavailable or cancelled song again from the start. */
  async retry(id: string) {
    const r = await this.track(id);
    if (!["failed", "unavailable", "cancelled"].includes(r.status))
      throw new ConflictError("Only a failed or cancelled song can be tried again.");
    await this.set(id, { status: "queued", attempts: 0, nextTry: null, error: null });
    void this.tick();
  }

  /** Retries every failed song in a playlist (or everywhere). */
  async retryFailed(sourceId?: string) {
    const rows = await this.d.db
      .select({ id: t.importerTracks.id })
      .from(t.importerTracks)
      .where(
        and(
          eq(t.importerTracks.status, "failed"),
          sourceId
            ? inArray(
                t.importerTracks.id,
                this.d.db
                  .select({ id: t.importerEntries.trackId })
                  .from(t.importerEntries)
                  .where(eq(t.importerEntries.sourceId, sourceId)),
              )
            : undefined,
        ),
      )
      .all();
    for (const r of rows)
      await this.set(r.id, { status: "queued", attempts: 0, nextTry: null, error: null });
    void this.tick();
    return { retried: rows.length };
  }

  /** Asks MusicBrainz again about every song in Needs a look (in a playlist, or everywhere). */
  async retryReview(sourceId?: string) {
    const rows = await this.d.db
      .select({ id: t.importerTracks.id })
      .from(t.importerTracks)
      .where(
        and(
          eq(t.importerTracks.status, "review"),
          sourceId
            ? inArray(
                t.importerTracks.id,
                this.d.db
                  .select({ id: t.importerEntries.trackId })
                  .from(t.importerEntries)
                  .where(eq(t.importerEntries.sourceId, sourceId)),
              )
            : undefined,
        ),
      )
      .all();
    const retried = await this.askAgain(rows.map((r) => r.id));
    void this.tick();
    return { retried };
  }

  /**
   * Files a song that waited for review, with one of its guesses or details the person typed.
   */
  async accept(id: string, input: { candidate?: number; tags?: Partial<TrackTags> }) {
    const r = await this.track(id);
    if (r.status !== "review") throw new ConflictError("That song isn't waiting for a look.");
    const cands = (r.candidates as MatchCandidate[] | null) ?? [];
    // A guess picked as it is, or the details as the person typed them (the whole form: nothing
    // of the guess they replaced, its MusicBrainz ids included, is kept).
    const tags =
      input.tags !== undefined
        ? cleanTags({ ...input.tags, recordingId: undefined, releaseId: undefined })
        : input.candidate !== undefined
          ? tagsOf(cands[input.candidate] ?? fail("That guess isn't there."))
          : fail("Pick a guess or type the song's details.");
    if (!tags.title || !tags.artist)
      throw new InvalidRequestError("A song needs at least its title and artist.");
    if (!r.staged) throw new ConflictError("The downloaded file is gone; try the song again.");
    await this.set(id, { status: "identifying", review: null });
    try {
      await this.file(
        r,
        r.staged,
        tags,
        input.candidate !== undefined ? cands[input.candidate]?.confidence : 100,
      );
    } catch (e) {
      await this.set(id, { status: "review", review: `Filing failed: ${message(e)}` });
      throw e;
    }
  }

  /* ---------- The pass ---------- */

  /**
   * Songs that were being fetched when Hearth stopped start again; their half files go. A song
   * already downloaded and waiting to be identified keeps its file and is asked about again.
   * Songs an older Hearth sent for review only because MusicBrainz was busy are asked again too.
   */
  private async recover() {
    const stuck = await this.d.db
      .select({
        id: t.importerTracks.id,
        status: t.importerTracks.status,
        staged: t.importerTracks.staged,
      })
      .from(t.importerTracks)
      .where(inArray(t.importerTracks.status, ["downloading", "identifying"]))
      .all();
    for (const s of stuck) {
      if (s.status === "identifying" && s.staged && (await exists(s.staged))) {
        await this.set(s.id, { nextTry: this.iso() });
        continue;
      }
      await this.set(s.id, { status: "queued", nextTry: null, staged: null });
      await this.clean(s.id);
    }
    const busy = await this.d.db
      .select({ id: t.importerTracks.id })
      .from(t.importerTracks)
      .where(
        and(
          eq(t.importerTracks.status, "review"),
          sql`${t.importerTracks.review} like ${OLD_BUSY_REVIEW}`,
        ),
      )
      .all();
    if (busy.length) await this.askAgain(busy.map((b) => b.id));
  }

  /**
   * Songs waiting for a look are identified again: those with their download still here are
   * asked about at once; a song whose file is gone is downloaded again.
   */
  private async askAgain(ids: string[]) {
    let n = 0;
    for (const id of ids) {
      const r = await this.track(id).catch(() => undefined);
      if (!r || r.status !== "review" || this.active.has(id)) continue;
      if (r.staged && (await exists(r.staged)))
        await this.set(id, {
          status: "identifying",
          attempts: 0,
          nextTry: this.iso(),
          review: null,
          error: null,
        });
      else
        await this.set(id, {
          status: "queued",
          attempts: 0,
          nextTry: null,
          review: null,
          error: null,
          staged: null,
        });
      n++;
    }
    return n;
  }

  /** One pass: due playlists read, songs started, Plex kept in step. Safe to call often. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const s = await this.settings();
      if (!s.library) return;
      if ((await this.engine()).state !== "ready") return;
      if (!this.started) {
        this.started = true;
        await this.recover();
      }
      await this.syncDue(s);
      await this.identifyDue(s);
      await this.startSongs(s);
      if (this.now() - this.lastPlex > (this.d.plexEveryMs ?? 60_000)) {
        this.lastPlex = this.now();
        await this.plexPass(s).catch((e) => this.d.log?.("importer: plex pass failed", e));
      }
    } finally {
      this.ticking = false;
    }
  }

  private async syncDue(s: ImporterSettings) {
    const due = await this.d.db
      .select()
      .from(t.importerSources)
      .where(
        and(
          eq(t.importerSources.paused, false),
          sql`${t.importerSources.nextSync} is not null and ${t.importerSources.nextSync} <= ${this.iso()}`,
        ),
      )
      .orderBy(asc(t.importerSources.nextSync))
      .limit(3)
      .all();
    for (const src of due) await this.syncSource(src, s);
  }

  /** Reads a playlist again: new songs queued, songs that left it marked (their files stay). */
  private async syncSource(src: SourceRow, s: ImporterSettings) {
    const every = SYNC_INTERVAL_MS[src.interval as SyncInterval];
    const next = src.subscribed && every ? this.iso(this.now() + every) : null;
    let listing;
    try {
      listing = await this.d.tools.list(src.url);
    } catch (e) {
      const gone = e instanceof Unavailable;
      await this.d.db
        .update(t.importerSources)
        .set({
          error: message(e),
          // Can't be read now: try again in an hour (or at its own schedule if sooner).
          nextSync:
            gone && !src.subscribed
              ? null
              : this.iso(this.now() + Math.min(every ?? 3_600_000, 3_600_000)),
        })
        .where(eq(t.importerSources.id, src.id));
      return;
    }
    const now = this.iso();
    const keys = listing.entries.map((e) => e.key);
    const known = keys.length
      ? await this.d.db
          .select()
          .from(t.importerTracks)
          .where(inArray(t.importerTracks.sourceKey, keys))
          .all()
      : [];
    const idOf = new Map(known.map((k) => [k.sourceKey, k.id]));
    for (const e of listing.entries) {
      if (idOf.has(e.key)) continue;
      const id = randomUUID();
      idOf.set(e.key, id);
      await this.d.db
        .insert(t.importerTracks)
        .values({
          id,
          sourceKey: e.key,
          sourceUrl: e.url,
          sourceTitle: e.title,
          ...(e.channel ? { channel: e.channel } : {}),
          ...(e.duration ? { duration: e.duration } : {}),
          status: "queued",
          attempts: 0,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();
    }
    const entries = await this.d.db
      .select()
      .from(t.importerEntries)
      .where(eq(t.importerEntries.sourceId, src.id))
      .all();
    const inList = new Set<string>();
    for (const [i, e] of listing.entries.entries()) {
      const trackId = idOf.get(e.key)!;
      if (inList.has(trackId)) continue;
      inList.add(trackId);
      await this.d.db
        .insert(t.importerEntries)
        .values({ sourceId: src.id, trackId, position: i })
        .onConflictDoUpdate({
          target: [t.importerEntries.sourceId, t.importerEntries.trackId],
          set: { position: i, removedAt: null },
        });
    }
    for (const e of entries)
      if (!inList.has(e.trackId) && !e.removedAt)
        await this.d.db
          .update(t.importerEntries)
          .set({ removedAt: now })
          .where(
            and(eq(t.importerEntries.sourceId, src.id), eq(t.importerEntries.trackId, e.trackId)),
          );
    await this.d.db
      .update(t.importerSources)
      .set({
        // The source's own name, unless the person renamed it.
        title:
          src.lastSync && src.title !== new URL(src.url).hostname.replace(/^www\./, "")
            ? src.title
            : listing.title,
        kind: listing.kind,
        lastSync: now,
        nextSync: next,
        error: listing.entries.length ? null : "The playlist is empty, or private.",
      })
      .where(eq(t.importerSources.id, src.id));
    void s;
  }

  private async startSongs(s: ImporterSettings) {
    if (s.paused) return;
    const room = s.concurrency - this.active.size;
    if (room <= 0) return;
    const free = await (this.d.free ?? freeBytes)(s.library!).catch(() => Number.POSITIVE_INFINITY);
    if (free < MIN_FREE) {
      this.held =
        "The music folder's drive is nearly full, so new downloads wait. Free up some space and they carry on.";
      return;
    }
    this.held = undefined;
    // Songs that belong to a playlist that isn't paused (a song in several counts if any is running).
    const rows = await this.d.db
      .select()
      .from(t.importerTracks)
      .where(
        and(
          eq(t.importerTracks.status, "queued"),
          sql`(${t.importerTracks.nextTry} is null or ${t.importerTracks.nextTry} <= ${this.iso()})`,
          inArray(
            t.importerTracks.id,
            this.d.db
              .select({ id: t.importerEntries.trackId })
              .from(t.importerEntries)
              .innerJoin(t.importerSources, eq(t.importerSources.id, t.importerEntries.sourceId))
              .where(and(eq(t.importerSources.paused, false), isNull(t.importerEntries.removedAt))),
          ),
        ),
      )
      .orderBy(asc(t.importerTracks.createdAt))
      .limit(room)
      .all();
    for (const r of rows) {
      if (this.active.has(r.id)) continue;
      const ctl = new AbortController();
      this.active.set(r.id, ctl);
      void this.song(r, s, ctl.signal)
        .catch((e) => this.d.log?.("importer: song failed", e))
        .finally(() => {
          this.active.delete(r.id);
          this.progress.delete(r.id);
          void this.tick();
        });
    }
  }

  /** Downloaded songs whose turn to ask MusicBrainz again has come. */
  private async identifyDue(s: ImporterSettings) {
    const rows = await this.d.db
      .select()
      .from(t.importerTracks)
      .where(
        and(
          eq(t.importerTracks.status, "identifying"),
          sql`${t.importerTracks.nextTry} is not null and ${t.importerTracks.nextTry} <= ${this.iso()}`,
        ),
      )
      .orderBy(asc(t.importerTracks.nextTry))
      .limit(Math.max(1, s.concurrency))
      .all();
    for (const r of rows) {
      if (this.active.has(r.id)) continue;
      const ctl = new AbortController();
      this.active.set(r.id, ctl);
      void (async () => {
        if (!r.staged || !(await exists(r.staged))) {
          // The download went missing: fetch it again.
          await this.set(r.id, { status: "queued", nextTry: null, staged: null, attempts: 0 });
          return;
        }
        await this.set(r.id, { nextTry: null });
        await this.identify(r, r.staged, infoFromRow(r), s, ctl.signal);
      })()
        .catch((e) => this.d.log?.("importer: identify failed", e))
        .finally(() => {
          this.active.delete(r.id);
          void this.tick();
        });
    }
  }

  /** Waits for the songs being fetched right now (tests). */
  async idle() {
    for (let i = 0; i < 200; i++) {
      await this.tick();
      // Done when nothing is being fetched and no other pass is still running.
      if (!this.active.size && !this.ticking) return;
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  private workDir(library: string, id: string) {
    return path.join(library, WORK_DIR, "dl", id);
  }

  /** One song: download, identify, then file it or leave it for review. */
  private async song(r: TrackRow, s: ImporterSettings, signal: AbortSignal) {
    const library = s.library!;
    const dir = this.workDir(library, r.id);
    await this.clean(r.id);
    await fs.mkdir(dir, { recursive: true });
    await this.set(r.id, { status: "downloading", error: null });
    let got;
    try {
      got = await this.d.tools.download(entryOf(r), {
        dir,
        format: s.format,
        quality: s.quality,
        bandwidthKBs: s.bandwidthKBs,
        signal,
        onProgress: (p) => this.progress.set(r.id, Math.round(p)),
      });
    } catch (e) {
      if (signal.aborted) return;
      await this.clean(r.id);
      if (e instanceof Unavailable) {
        await this.set(r.id, { status: "unavailable", error: e.message, nextTry: null });
        return;
      }
      const attempts = r.attempts + 1;
      await this.set(r.id, {
        attempts,
        error: message(e),
        ...(attempts >= MAX_TRIES
          ? { status: "failed", nextTry: null }
          : { status: "queued", nextTry: this.iso(this.now() + BACKOFF_MS[attempts - 1]!) }),
      });
      return;
    }
    if (signal.aborted) return;
    const q = queryOf(got.info);
    await this.set(r.id, {
      status: "identifying",
      staged: got.file,
      duration: got.info.duration ?? r.duration,
      // Its first guess, kept so a later try can ask about it without the download's details.
      tags: guessTags(q, got.info),
      attempts: 0,
      nextTry: null,
      error: null,
    });
    await this.identify(r, got.file, got.info, s, signal);
  }

  /**
   * Asks MusicBrainz what a downloaded song is, then files it or leaves it for review. When
   * MusicBrainz is busy the song keeps its file and waits for its next turn; it isn't sent for
   * review for that.
   */
  private async identify(
    r: TrackRow,
    staged: string,
    info: SourceInfo,
    s: ImporterSettings,
    signal: AbortSignal,
  ) {
    const q = queryOf(info);
    let cands: MatchCandidate[];
    try {
      cands = await this.d.mb.search(q);
      // "Artist, Writer, Producer": the source credited everyone. Ask for the first name too.
      const first = q.artist?.split(", ")[0];
      if ((cands[0]?.confidence ?? 0) < s.sureAt && first && first !== q.artist) {
        const more = await this.d.mb.search({ ...q, artist: first });
        const seen = new Set(cands.map((c) => c.recordingId));
        cands = [...cands, ...more.filter((c) => !seen.has(c.recordingId))]
          .sort((a, b) => b.confidence - a.confidence)
          .slice(0, 5);
      }
    } catch (e) {
      if (signal.aborted) return;
      const now = await this.track(r.id).catch(() => undefined);
      if (!now || now.status !== "identifying") return;
      const tries = now.attempts + 1;
      if (tries <= MB_WAIT_MS.length) {
        await this.set(r.id, {
          attempts: tries,
          nextTry: this.iso(this.now() + MB_WAIT_MS[tries - 1]!),
          error: BUSY_NOTE,
        });
        return;
      }
      // Busy for most of a day: wait for a look rather than file with guesses.
      await this.set(r.id, {
        status: "review",
        nextTry: null,
        error: null,
        review: `MusicBrainz couldn't be asked after several tries (${message(e)}). Check the details and file it, or ask again later.`,
        tags: guessTags(q, info),
        candidates: [],
      });
      return;
    }
    if (signal.aborted) return;
    const best = cands[0];
    if (!best || best.confidence < s.sureAt) {
      await this.set(r.id, {
        status: "review",
        confidence: best?.confidence ?? 0,
        review: best
          ? `Not sure it's ${best.artist} - ${best.title}: ${best.reasons.join(", ")}.`
          : "MusicBrainz doesn't know this song. Check the details before it's filed.",
        tags: best ? tagsOf(best) : guessTags(q, info),
        candidates: cands,
        error: null,
      });
      return;
    }
    await this.file(r, staged, tagsOf(best), best.confidence, cands);
  }

  /**
   * Tags the file and moves it into the library: Artist/Album/01 - Title, never over a file
   * that's there. The same recording already filed (from another link) isn't filed twice.
   */
  private async file(
    r: TrackRow,
    staged: string,
    tags: TrackTags,
    confidence?: number,
    cands?: MatchCandidate[],
  ) {
    const s = await this.settings();
    const library = s.library!;
    // The same recording, already in the library from another link: share its file.
    if (tags.recordingId) {
      const twin = await this.d.db
        .select()
        .from(t.importerTracks)
        .where(
          and(
            eq(t.importerTracks.status, "done"),
            sql`json_extract(${t.importerTracks.tags}, '$.recordingId') = ${tags.recordingId}`,
          ),
        )
        .get();
      if (twin?.path && (await exists(path.join(library, twin.path)))) {
        await this.set(r.id, {
          status: "done",
          tags,
          path: twin.path,
          bytes: 0,
          sha256: twin.sha256,
          plexKey: twin.plexKey,
          staged: null,
          review: null,
          ...(confidence !== undefined ? { confidence } : {}),
          error: null,
        });
        await this.clean(r.id);
        return;
      }
    }
    const dir = path.dirname(staged);
    let cover: string | undefined;
    if (tags.releaseId) {
      const bytes = await this.d.mb.cover(tags.releaseId).catch(() => undefined);
      if (bytes) {
        cover = path.join(dir, "cover-mb.jpg");
        await fs.writeFile(cover, bytes);
      }
    }
    const tagged = await this.d.tools.tag(staged, tags, cover);
    const ext = path.extname(tagged).slice(1);
    const rel = trackPath(s.layout, tags, ext);
    const dest = path.join(library, rel);
    if (!inside(library, dest)) throw new Error("The song's place is outside the music folder.");
    await fs.mkdir(path.dirname(dest), { recursive: true });
    const sum = await digest(tagged);
    const placed = await place(tagged, dest, sum.sha256);
    const relPlaced = path.relative(library, placed).split(path.sep).join("/");
    this.needScan = true;
    // The album's cover beside it, for players that read folder art (never over one there).
    if (cover)
      await fs
        .copyFile(cover, path.join(path.dirname(placed), "cover.jpg"), FS.COPYFILE_EXCL)
        .catch(() => undefined);
    await this.set(r.id, {
      status: "done",
      tags,
      path: relPlaced,
      bytes: sum.bytes,
      sha256: sum.sha256,
      staged: null,
      review: null,
      error: null,
      ...(confidence !== undefined ? { confidence } : {}),
      ...(cands ? { candidates: cands } : {}),
    });
    await this.clean(r.id);
  }

  /** Keeps Plex in step: one scan after new songs, their Plex ids found, playlists updated. */
  private async plexPass(s: ImporterSettings) {
    const plex = this.d.plex;
    const target = s.plex;
    if (!plex || !target) return;
    const unseen = await this.d.db
      .select()
      .from(t.importerTracks)
      .where(and(eq(t.importerTracks.status, "done"), isNull(t.importerTracks.plexKey)))
      .limit(400)
      .all();
    if (unseen.length) {
      // A scan after new songs, and again every ten minutes while some still aren't in Plex.
      if (this.needScan || this.now() - this.lastScan > 10 * 60_000) {
        this.needScan = false;
        this.lastScan = this.now();
        await plex.scan(target.serviceId, target.section);
        // Plex scans in the background: look them up on the next pass.
        return;
      }
      const found = await plex.resolve(
        target.serviceId,
        target.section,
        unseen
          .filter((u) => u.path && u.tags)
          .map((u) => ({ id: u.id, title: (u.tags as TrackTags).title, path: u.path! })),
      );
      for (const [id, key] of found)
        await this.d.db
          .update(t.importerTracks)
          .set({ plexKey: key })
          .where(eq(t.importerTracks.id, id));
    }
    const sources = await this.d.db
      .select()
      .from(t.importerSources)
      .where(and(eq(t.importerSources.kind, "playlist"), eq(t.importerSources.paused, false)))
      .all();
    for (const src of sources) {
      const rows = await this.d.db
        .select({
          id: t.importerTracks.id,
          key: t.importerTracks.plexKey,
          position: t.importerEntries.position,
        })
        .from(t.importerEntries)
        .innerJoin(t.importerTracks, eq(t.importerTracks.id, t.importerEntries.trackId))
        .where(and(eq(t.importerEntries.sourceId, src.id), isNull(t.importerEntries.removedAt)))
        .orderBy(asc(t.importerEntries.position))
        .all();
      const keys: string[] = [];
      for (const r of rows) if (r.key && !keys.includes(r.key)) keys.push(r.key);
      const before = (src.plexSynced as string[] | null) ?? [];
      if (!keys.length || keys.join(",") === before.join(",")) continue;
      try {
        const id = await plex.syncPlaylist(
          target.serviceId,
          src.plexPlaylist ?? undefined,
          src.title,
          keys,
        );
        await this.d.db
          .update(t.importerSources)
          .set({ plexPlaylist: id, plexSynced: keys, error: null })
          .where(eq(t.importerSources.id, src.id));
      } catch (e) {
        await this.d.db
          .update(t.importerSources)
          .set({ error: `Plex playlist: ${message(e)}` })
          .where(eq(t.importerSources.id, src.id));
      }
    }
  }

  /* ---------- Helpers ---------- */

  private async set(id: string, patch: Partial<TrackRow>) {
    await this.d.db
      .update(t.importerTracks)
      .set({ ...patch, updatedAt: this.iso() })
      .where(eq(t.importerTracks.id, id));
  }

  /** Removes a song's own working folder (inside the hidden working folder only). */
  private async clean(id: string) {
    const s = await this.settings();
    if (!s.library) return;
    const dir = this.workDir(s.library, id);
    if (!inside(path.join(s.library, WORK_DIR), dir)) return;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    await this.d.db
      .update(t.importerTracks)
      .set({ staged: null })
      .where(and(eq(t.importerTracks.id, id), sql`${t.importerTracks.status} != 'review'`));
  }

  /** Stops every song being fetched (Hearth stopping). */
  stop() {
    for (const c of this.active.values()) c.abort();
  }
}

/* ---------- Pure helpers ---------- */

const fail = (m: string): never => {
  throw new InvalidRequestError(m);
};

export const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");

const inside = (root: string, p: string) => {
  const r = path.relative(path.resolve(root), path.resolve(p));
  return r !== "" && !r.startsWith("..") && !path.isAbsolute(r);
};

const exists = (p: string) =>
  fs.access(p).then(
    () => true,
    () => false,
  );

async function freeBytes(dir: string): Promise<number> {
  const s = await fs.statfs(dir);
  return s.bavail * s.bsize;
}

function entryOf(r: TrackRow): Entry {
  return {
    key: r.sourceKey,
    url: r.sourceUrl,
    title: r.sourceTitle,
    ...(r.channel ? { channel: r.channel } : {}),
    ...(r.duration ? { duration: r.duration } : {}),
  };
}

/**
 * A downloaded song's details rebuilt from its row (its first guess and the source's title),
 * for asking MusicBrainz again after Hearth restarted or MusicBrainz was busy.
 */
export function infoFromRow(r: TrackRow): SourceInfo {
  const g = (r.tags as Partial<TrackTags> | null) ?? {};
  return {
    title: r.sourceTitle,
    ...(r.channel ? { channel: r.channel } : {}),
    ...(r.duration ? { duration: r.duration } : {}),
    ...(g.artist ? { artist: g.artist } : {}),
    ...(g.title ? { track: g.title } : {}),
    ...(g.album ? { album: g.album } : {}),
    ...(g.year ? { year: g.year } : {}),
  };
}

/** What to search MusicBrainz for: the source's own song details first, else the cleaned title. */
export function queryOf(info: SourceInfo): MatchQuery {
  const parsed = parseVideoTitle(info.title, info.channel);
  const title = info.track ?? parsed.title;
  const artist = info.artist ?? parsed.artist;
  return {
    title,
    ...(artist ? { artist } : {}),
    flags: parsed.flags,
    ...(info.duration ? { duration: info.duration } : {}),
    ...(info.album ? { album: info.album } : {}),
  };
}

export function tagsOf(c: MatchCandidate): TrackTags {
  return cleanTags({
    artist: c.artist,
    title: c.title,
    album: c.album ?? "",
    albumArtist: c.albumArtist ?? c.artist,
    ...(c.year ? { year: c.year } : {}),
    ...(c.track ? { track: c.track } : {}),
    ...(c.trackCount ? { trackCount: c.trackCount } : {}),
    ...(c.disc ? { disc: c.disc } : {}),
    recordingId: c.recordingId,
    ...(c.releaseId ? { releaseId: c.releaseId } : {}),
  });
}

function guessTags(q: MatchQuery, info: SourceInfo): TrackTags {
  return cleanTags({
    artist: q.artist ?? info.channel ?? "",
    title: q.title,
    album: info.album ?? "",
    albumArtist: q.artist ?? "",
    ...(info.year ? { year: info.year } : {}),
  });
}

/** Trimmed, bounded tags; numbers whole and in range. */
export function cleanTags(x: Partial<TrackTags>): TrackTags {
  const str = (v: unknown, max = 200) =>
    typeof v === "string"
      ? v
          // eslint-disable-next-line no-control-regex
          .replace(/[\u0000-\u001f\u007f]/g, " ")
          .trim()
          .slice(0, max)
      : "";
  const num = (v: unknown, max: number) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 && n <= max ? n : undefined;
  };
  const year = num(x.year, 2100);
  const track = num(x.track, 999);
  const trackCount = num(x.trackCount, 999);
  const disc = num(x.disc, 99);
  const discCount = num(x.discCount, 99);
  const genre = str(x.genre, 60);
  return {
    artist: str(x.artist),
    title: str(x.title),
    album: str(x.album),
    albumArtist: str(x.albumArtist) || str(x.artist),
    ...(year ? { year } : {}),
    ...(genre ? { genre } : {}),
    ...(track ? { track } : {}),
    ...(trackCount ? { trackCount } : {}),
    ...(disc ? { disc } : {}),
    ...(discCount ? { discCount } : {}),
    ...(typeof x.recordingId === "string" && /^[0-9a-f-]{36}$/.test(x.recordingId)
      ? { recordingId: x.recordingId }
      : {}),
    ...(typeof x.releaseId === "string" && /^[0-9a-f-]{36}$/.test(x.releaseId)
      ? { releaseId: x.releaseId }
      : {}),
  };
}

/**
 * Puts the file at dest without ever replacing what's there. The same bytes already there count
 * as placed (a second download of a song already filed); a different file there gets " (2)".
 */
export async function place(src: string, dest: string, sha256: string): Promise<string> {
  const ext = path.extname(dest);
  const stem = dest.slice(0, dest.length - ext.length);
  for (let i = 1; i <= 20; i++) {
    const target = i === 1 ? dest : `${stem} (${i})${ext}`;
    if (await exists(target)) {
      const there = await digest(target).catch(() => undefined);
      if (there?.sha256 === sha256) {
        await fs.rm(src, { force: true });
        return target;
      }
      continue;
    }
    try {
      // A hard link fails if something appeared there meanwhile: never an overwrite.
      await fs.link(src, target);
      await fs.rm(src, { force: true });
      return target;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EEXIST") continue;
      // Drives without hard links (exFAT): a rename is still one step on the same drive (the
      // working folder is inside the music folder); it was checked free just above.
      if (await exists(target)) continue;
      await fs.rename(src, target);
      return target;
    }
  }
  throw new Error("Too many files with that name already.");
}
