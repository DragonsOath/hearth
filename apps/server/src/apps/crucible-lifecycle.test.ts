import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIFECYCLE_SETTINGS,
  lifecycleLines,
  type CrucibleRow,
  type CrucibleSetup,
  type LifecycleSettings,
} from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations } from "../db/client";
import { lifecycleAnalyzer } from "../findings/analyzers/crucible-lifecycle";
import { setSetting } from "../store/settings";
import { parseSetup, planCrucible, runCrucible, type Arr } from "./crucible-apply";
import { LifecycleWatch, checkReplacement, firstWatch, pickSmaller } from "./crucible-lifecycle";
import { readWatched, type Watched } from "./crucible-watched";
import { fakeRadarr } from "./fake-radarr";

/**
 * First-Watch Quality (owner, 12-02): premium storage for movies nobody has watched yet. The
 * workflows the owner listed, against a stand-in Radarr with the real endpoints and shapes.
 */

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-01T12:00:00Z");
const GiB = 1024 ** 3;
const PROFILE = "Hearth · New releases";

const row: CrucibleRow = {
  id: "new",
  name: "New releases",
  group: { digitalWithinMonths: 6 },
  ladder: [
    { quality: "2160p", maxGB: 15 },
    { quality: "1080p", maxGB: 5 },
  ],
  upgrade: true,
  waitHours: 0,
  lifecycle: {
    lookAfterDays: 30,
    watchedStep: 1,
    shrinkAfterDays: 14,
    noticeDays: 7,
    minSavingsGB: 2,
  },
};
const setupWith = (r: CrucibleRow): CrucibleSetup => ({
  preset: "custom",
  movies: [r],
  shows: [],
});

const file = (
  res: number,
  gbs: number,
  added: number,
  o: { minutes?: number; audio?: string; channels?: number } = {},
) => ({
  id: Math.round(gbs * 100) + res,
  size: Math.round(gbs * GiB),
  dateAdded: new Date(added).toISOString(),
  quality: { quality: { resolution: res, name: `Bluray-${res}p` } },
  mediaInfo: {
    runTime: `${Math.floor((o.minutes ?? 112) / 60)}:${String((o.minutes ?? 112) % 60).padStart(2, "0")}:00`,
    audioCodec: o.audio ?? "EAC3",
    audioChannels: o.channels ?? 5.1,
  },
});

type Movie = Record<string, unknown>;

/** A small stand-in Radarr with what First-Watch Quality uses. */
function radarr(opts: { recycleBin?: boolean } = {}) {
  const movies: Movie[] = [
    {
      id: 1,
      title: "Lantern Road",
      year: 2026,
      tmdbId: 101,
      runtime: 112,
      qualityProfileId: 10,
      monitored: true,
      hasFile: true,
      tags: [],
      movieFile: file(1080, 4, T0),
      sizeOnDisk: 4 * GiB,
    },
    {
      id: 2,
      title: "Kept Forever",
      year: 2026,
      tmdbId: 202,
      runtime: 100,
      qualityProfileId: 10,
      monitored: true,
      hasFile: true,
      tags: [7],
      movieFile: file(2160, 14, T0),
      sizeOnDisk: 14 * GiB,
    },
    {
      id: 3,
      title: "Not On The Rule",
      year: 1990,
      tmdbId: 303,
      runtime: 90,
      qualityProfileId: 4,
      monitored: true,
      hasFile: true,
      tags: [],
      movieFile: file(2160, 40, T0),
      sizeOnDisk: 40 * GiB,
    },
  ];
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let queue: Movie[] = [];
  let importMinutes = 112;
  const rel = (
    guid: string,
    indexerId: number,
    title: string,
    gbs: number,
    res: number,
    rejections: string[],
    extra: Movie = {},
  ) => ({
    guid,
    indexerId,
    title,
    size: gbs * GiB,
    quality: { quality: { resolution: res } },
    rejections,
    ...extra,
  });
  const releases: Movie[] = [
    rel("a", 1, "Lantern.Road.2026.2160p", 14, 2160, [
      "Existing file on disk is of equal or higher preference",
    ]),
    rel("b", 1, "Lantern.Road.2026.1080p.big", 9, 1080, []),
    rel("c", 1, "Lantern.Road.2026.1080p.LQ", 3, 1080, [
      "Custom Formats LQ have score -10000 below Movie's minimum 0",
    ]),
    rel(
      "d",
      2,
      "Lantern.Road.2026.1080p.DDP5.1.Good",
      4.5,
      1080,
      ["Existing file on disk is of equal or higher preference: Bluray-2160p"],
      { customFormatScore: 50 },
    ),
    rel("e", 2, "Lantern.Road.2026.CAM.1080p", 2, 1080, []),
  ];
  const find = (id: number) => movies.find((m) => m.id === id)!;
  const ok = (data: unknown) => ({ ok: true, status: 200, data: data as never });
  const arr: Arr = async (method, p, _purpose, body) => {
    calls.push({ method, path: p, ...(body !== undefined ? { body } : {}) });
    const [route, qs] = p.split("?");
    const q = new URLSearchParams(qs);
    if (method === "GET" && route === "/api/v3/movie") return ok(movies);
    if (method === "GET" && route!.startsWith("/api/v3/movie/"))
      return ok(find(Number(route!.split("/").pop())));
    if (route === "/api/v3/qualityprofile")
      return ok([
        { id: 10, name: PROFILE },
        { id: 4, name: "HD-1080p" },
      ]);
    if (route === "/api/v3/tag") return ok([{ id: 7, label: "hearth-protect" }]);
    if (route === "/api/v3/config/mediamanagement")
      return ok({ recycleBin: opts.recycleBin === false ? "" : "/data/recycle" });
    if (route === "/api/v3/rootfolder") return ok([{ path: "/movies", freeSpace: 500 * GiB }]);
    if (method === "PUT" && route === "/api/v3/movie/editor") {
      const b = body as { movieIds: number[]; monitored: boolean };
      for (const id of b.movieIds) find(id).monitored = b.monitored;
      return ok({});
    }
    if (method === "GET" && route === "/api/v3/release") return ok(releases);
    if (method === "POST" && route === "/api/v3/release") {
      const r = releases.find((x) => x.guid === (body as { guid: string }).guid)!;
      queue = [
        {
          id: 55,
          downloadId: "DL1",
          title: r.title,
          status: "downloading",
          trackedDownloadState: "downloading",
        },
      ];
      return ok(r);
    }
    if (route === "/api/v3/queue/details")
      return ok(queue.length && Number(q.get("movieId")) === 1 ? queue : []);
    if (route === "/api/v3/manualimport")
      return ok([
        {
          path: "/downloads/Lantern.Road/sample.mkv",
          size: 0.05 * GiB,
          quality: { quality: { resolution: 1080 } },
          rejections: ["Sample"],
        },
        {
          path: "/downloads/Lantern.Road/Lantern.Road.mkv",
          size: 4.5 * GiB,
          quality: { quality: { resolution: 1080 } },
          languages: [{ id: 1 }],
          releaseGroup: "GRP",
          rejections: ["Not an upgrade for existing movie file"],
        },
      ]);
    if (method === "POST" && route === "/api/v3/command") {
      const b = body as { name: string; files?: { movieId: number }[] };
      if (b.name === "ManualImport") {
        const m = find(b.files![0]!.movieId);
        m.movieFile = file(1080, 4.5, T0, { minutes: importMinutes });
        m.sizeOnDisk = 4.5 * GiB;
        queue = [];
      }
      return ok({ id: 1 });
    }
    if (method === "DELETE" && route!.startsWith("/api/v3/queue/")) {
      queue = [];
      return ok({});
    }
    return { ok: false, status: 404, data: undefined as never };
  };
  return {
    movies,
    calls,
    arr,
    find,
    queue: () => queue,
    breakImport: (minutes: number) => (importMinutes = minutes),
  };
}

async function world(
  o: {
    rule?: CrucibleRow;
    settings?: Partial<LifecycleSettings>;
    recycleBin?: boolean;
    requesters?: Map<number, string[]>;
  } = {},
) {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  await setSetting(handle.db, "crucible", { radarr: setupWith(o.rule ?? row) });
  await setSetting(handle.db, "crucible_lifecycle_settings", {
    ...DEFAULT_LIFECYCLE_SETTINGS,
    household: ["Jon"],
    ...o.settings,
  });
  const r = radarr({ recycleBin: o.recycleBin ?? true });
  let clock = T0;
  const w: Watched = {
    byMovie: new Map(),
    lastSeen: new Map(),
    names: new Map(),
    favorites: new Set(),
    sources: ["Plex"],
    failed: [],
  };
  const watch = new LifecycleWatch(handle, {
    radarrs: async () => [{ id: "radarr", name: "Radarr", localUrl: "http://10.0.0.5:7878" }],
    arrFor: () => r.arr,
    watched: async () => w,
    requesters: async () => o.requesters,
    now: () => clock,
  });
  const saw = (tmdb: number, person: string, day: number) => {
    const key = person.toLowerCase();
    w.names.set(key, person);
    const m = w.byMovie.get(tmdb) ?? new Map<string, number>();
    m.set(key, T0 + day * DAY);
    w.byMovie.set(tmdb, m);
    w.lastSeen.set(key, T0 + day * DAY);
  };
  const title = async (id: number) => (await watch.report()).titles.find((x) => x.movieId === id);
  return { handle, watch, ...r, w, saw, title, at: (days: number) => (clock = T0 + days * DAY) };
}

/** Lantern Road at 4K, watched by Jon on day 0. */
async function watched4K(o: Parameters<typeof world>[0] = {}) {
  const x = await world(o);
  Object.assign(x.find(1), { movieFile: file(2160, 14.2, T0), sizeOnDisk: 14.2 * GiB });
  x.saw(101, "Jon", 0);
  return x;
}

/** Through the notice to a grabbed, downloading copy (day 23). */
async function toGrabbed(x: Awaited<ReturnType<typeof world>>) {
  x.at(15);
  await x.watch.check();
  x.at(23);
  await x.watch.progress();
  expect(x.calls.some((c) => c.method === "POST" && c.path === "/api/v3/release")).toBe(true);
}

describe("First-Watch Quality: the owner's story", () => {
  it("1080p now, 4K while unwatched, then a checked 1080p once watched", async () => {
    const w = await world();
    // Day 0: only 1080p fitted, so that's what Radarr got: a temporary copy.
    let rep = await w.watch.check();
    expect(rep.shrinks).toEqual([]);
    expect(await w.title(1)).toMatchObject({
      state: "temporary",
      sentence: "1080p (4 GB) for now; waiting for a 4K up to 15 GB copy for its first watch.",
    });

    // Day 31: still unwatched, still 1080p: Hearth searches for the 4K it was wanted in.
    w.at(31);
    await w.watch.check();
    expect(w.calls.find((c) => c.method === "POST" && c.path === "/api/v3/command")?.body).toEqual({
      name: "MoviesSearch",
      movieIds: [1],
    });

    // Day 33: a 4K copy turned up and Radarr upgraded it.
    w.at(33);
    Object.assign(w.find(1), {
      movieFile: file(2160, 14.2, T0 + 33 * DAY),
      sizeOnDisk: 14.2 * GiB,
    });
    rep = await w.watch.check();
    expect(rep.events[0]).toMatchObject({
      kind: "upgraded",
      sentence: "Upgraded Lantern Road (2026) to 4K (14.2 GB) for its first watch.",
      reason: "Not watched yet, and a 4K up to 15 GB copy turned up.",
    });
    expect(rep.totals.upgraded).toBe(1);
    expect(await w.title(1)).toMatchObject({ state: "ready" });

    // Day 40: watched. "Kept Forever" too, but it's tagged hearth-protect.
    w.saw(101, "Jon", 40);
    w.saw(202, "Jon", 40);
    w.at(41);
    rep = await w.watch.check();
    expect(rep.shrinks).toEqual([]);
    expect(await w.title(1)).toMatchObject({
      state: "watched",
      sentence: "Watched; can shrink to 1080p up to 5 GB in 13 days.",
    });
    expect(await w.title(2)).toMatchObject({ state: "protected" });

    // Day 55: notice, a week before it shrinks. Nothing grabbed yet.
    w.at(55);
    rep = await w.watch.check();
    expect(rep.shrinks[0]).toMatchObject({
      movieId: 1,
      stage: "notice",
      from: { quality: "2160p", sizeGB: 14.2 },
      to: { quality: "1080p", maxGB: 5 },
      note: "Watched. Shrinks to 1080p up to 5 GB on 2027-02-01, saving about 9.2 GB, unless you keep it.",
    });
    expect(w.calls.some((c) => c.path.startsWith("/api/v3/release"))).toBe(false);
    const finding = await lifecycleAnalyzer().run({ handle: w.handle } as never);
    expect(finding.drafts.map((d) => d.title)).toContain(
      "Lantern Road (2026) shrinks soon: it's been watched",
    );

    // Day 62: notice over. The best smaller copy that fits (not too big, no CAM, no LQ) is grabbed.
    w.at(62);
    await w.watch.progress();
    expect(w.calls.find((c) => c.method === "POST" && c.path === "/api/v3/release")?.body).toEqual({
      guid: "d",
      indexerId: 2,
    });
    rep = await w.watch.report();
    expect(rep.shrinks[0]!.note).toBe(
      "Replacing 4K (14.2 GB) with 1080p (4.5 GB): saves about 9.7 GB. Your copy stays until the new one is in and checked.",
    );
    // The 4K copy is still there while it downloads.
    expect(w.find(1).movieFile).toMatchObject({ quality: { quality: { resolution: 2160 } } });

    // It finishes; Radarr won't put a smaller copy in place by itself (import blocked): Hearth
    // checks the file (the sample is skipped) and imports it.
    w.at(62.2);
    Object.assign(w.queue()[0]!, { status: "completed", trackedDownloadState: "importBlocked" });
    await w.watch.progress();
    expect(
      w.calls.filter((c) => c.method === "POST" && c.path === "/api/v3/command").at(-1)?.body,
    ).toMatchObject({
      name: "ManualImport",
      importMode: "auto",
      files: [{ path: "/downloads/Lantern.Road/Lantern.Road.mkv", movieId: 1, downloadId: "DL1" }],
    });

    // Checked after import (1080p, in size, the whole running time): done, not upgraded back.
    w.at(62.3);
    await w.watch.progress();
    rep = await w.watch.report();
    expect(rep.shrinks[0]).toMatchObject({ stage: "done" });
    expect(rep.events[0]).toMatchObject({
      kind: "shrunk",
      sentence: "Shrank Lantern Road (2026) from 4K (14.2 GB) to 1080p (4.5 GB): saved 9.7 GB.",
      savedGB: 9.7,
    });
    expect(rep.totals).toMatchObject({ reclaimedGB: 9.7, shrunk: 1, upgraded: 1 });
    expect(rep.totals.months["2027-02"]).toEqual({ reclaimedGB: 9.7, shrunk: 1, upgraded: 0 });
    expect(w.find(1).monitored).toBe(false);
    expect(rep.frozen).toBe(1);
    // The next day it's simply kept small.
    w.at(63.5);
    await w.watch.check();
    expect(await w.title(1)).toMatchObject({
      state: "kept-small",
      sentence: "Watched; kept at 1080p (4.5 GB).",
    });
    // The protected one and the one on another rule were never touched.
    expect(w.find(2)).toMatchObject({ monitored: true });
    expect(w.find(3)).toMatchObject({ monitored: true });
    expect(rep.freeGB.radarr).toBe(500);
  });
});

describe("First-Watch Quality: the workflows", () => {
  it("watched before 4K turned up: kept at 1080p, never upgraded, nothing to shrink", async () => {
    const w = await world();
    w.saw(101, "Jon", 0);
    w.at(1);
    const rep = await w.watch.check();
    expect(w.find(1).monitored).toBe(false); // Radarr won't swap in a 4K now
    expect(rep.shrinks).toEqual([]);
    expect(await w.title(1)).toMatchObject({ state: "kept-small" });
    // Days later, no search for 4K either.
    w.at(40);
    await w.watch.check();
    expect(w.calls.some((c) => c.path === "/api/v3/command")).toBe(false);
  });

  it("shared household: one watched isn't everyone; it shrinks once both have", async () => {
    const w = await watched4K({ settings: { household: ["Jon", "Sam"] } });
    w.at(20);
    let rep = await w.watch.check();
    expect(rep.shrinks).toEqual([]);
    expect(w.find(1).monitored).toBe(true);
    expect(await w.title(1)).toMatchObject({
      state: "held",
      sentence: "Watched by 1 of 2 in your household; kept for the others' first watch.",
    });
    w.saw(101, "Sam", 20);
    w.at(35);
    rep = await w.watch.check();
    expect(rep.shrinks.map((s) => s.stage)).toEqual(["notice"]);
  });

  it("the household is everyone who watched a movie lately, when not chosen", async () => {
    const w = await watched4K({ settings: { household: [] } });
    w.saw(999, "Sam", 10); // Sam watches something else: Sam is part of the household
    w.at(30);
    const rep = await w.watch.check();
    expect(rep.householdNow.sort()).toEqual(["Jon", "Sam"]);
    expect(rep.shrinks).toEqual([]);
  });

  it("the requester counts: someone else watching doesn't; an unknown requester keeps it", async () => {
    const asked = new Map([[101, ["sam"]]]);
    const w = await watched4K({ settings: { watchedBy: "requester" }, requesters: asked });
    w.at(20);
    await w.watch.check();
    expect(await w.title(1)).toMatchObject({ state: "ready" }); // Jon watched; Sam asked
    w.saw(101, "Sam", 20);
    w.at(35);
    expect((await w.watch.check()).shrinks.map((s) => s.stage)).toEqual(["notice"]);

    const u = await watched4K({ settings: { watchedBy: "requester" }, requesters: new Map() });
    u.at(30);
    const rep = await u.watch.check();
    expect(rep.shrinks).toEqual([]);
    expect(await u.title(1)).toMatchObject({
      state: "unknown",
      sentence: "Not asked for in Seerr, so who it's for isn't known; kept as it is.",
    });
  });

  it("watching only partly read: nothing is shrunk, and a notice doesn't move on", async () => {
    const w = await watched4K();
    w.at(15);
    await w.watch.check();
    w.w.failed.push("Jellyfin: Jellyfin answered 500.");
    w.at(23);
    const rep = await w.watch.check();
    expect(rep.problem).toBe(
      "Couldn't read Jellyfin: Jellyfin answered 500. Nothing is shrunk until it can be read.",
    );
    expect(w.calls.some((c) => c.method === "POST" && c.path === "/api/v3/release")).toBe(false);
    expect(await w.title(1)).toMatchObject({ state: "unknown" });
  });

  it("protected: the list, Keep it as it is, and favourites", async () => {
    const w = await watched4K();
    w.at(15);
    expect((await w.watch.check()).shrinks.map((s) => s.stage)).toEqual(["notice"]);
    let rep = await w.watch.protect("radarr", 1, "Lantern Road (2026)");
    expect(rep.shrinks).toEqual([]);
    w.at(40);
    rep = await w.watch.check();
    expect(rep.shrinks).toEqual([]);
    expect(await w.title(1)).toMatchObject({ state: "protected" });

    const f = await watched4K();
    f.w.favorites.add(101);
    f.at(30);
    expect((await f.watch.check()).shrinks).toEqual([]);
    expect(await f.title(1)).toMatchObject({ state: "protected" });
  });

  it("not worth it, or no copy that fits: the big one stays", async () => {
    const v = await world();
    Object.assign(v.find(1), { movieFile: file(2160, 5.2, T0), sizeOnDisk: 5.2 * GiB });
    v.saw(101, "Jon", 0);
    v.at(30);
    // Would save under 2 GB: not worth replacing.
    expect((await v.watch.check()).shrinks).toEqual([]);
    expect(await v.title(1)).toMatchObject({ state: "kept-small" });

    const n = await watched4K({
      rule: { ...row, lifecycle: { ...row.lifecycle!, keepAudio: "atmos" } },
    });
    n.at(15);
    await n.watch.check();
    n.at(23);
    await n.watch.progress();
    // No 1080p copy with Atmos exists: nothing grabbed, looked for again in a week.
    const rep = await n.watch.report();
    expect(rep.shrinks[0]).toMatchObject({ stage: "none" });
    expect(rep.shrinks[0]!.note).toBe(
      "No 1080p up to 5 GB copy found yet with Atmos; looking again in a week. Your copy is untouched.",
    );
    expect(n.calls.some((c) => c.method === "POST" && c.path === "/api/v3/release")).toBe(false);
  });

  it("failed downloads: another copy is tried, then it stops, and the 4K copy is untouched", async () => {
    const w = await watched4K();
    await toGrabbed(w);
    let day = 23;
    for (let n = 0; n < 3; n++) {
      Object.assign(w.queue()[0]!, { status: "failed", trackedDownloadState: "failed" });
      day += 0.5;
      w.at(day);
      await w.watch.progress();
      if (n < 2) {
        expect((await w.watch.report()).shrinks[0]).toMatchObject({ stage: "none" });
        day += 1.1;
        w.at(day);
        await w.watch.progress(); // tried again the next day
        expect((await w.watch.report()).shrinks[0]).toMatchObject({ stage: "grabbed" });
      }
    }
    const rep = await w.watch.report();
    expect(rep.shrinks[0]).toMatchObject({ stage: "failed" });
    expect(rep.events[0]).toMatchObject({ kind: "shrink-failed" });
    expect(w.calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toContain(
      "/api/v3/queue/55?removeFromClient=true&blocklist=true",
    );
    expect(w.find(1).movieFile).toMatchObject({ quality: { quality: { resolution: 2160 } } });
  });

  it("a replacement that fails its check: said plainly, and the movie is left alone", async () => {
    const w = await watched4K();
    await toGrabbed(w);
    w.breakImport(12);
    Object.assign(w.queue()[0]!, { status: "completed", trackedDownloadState: "importBlocked" });
    w.at(23.2);
    await w.watch.progress();
    w.at(23.3);
    await w.watch.progress();
    const rep = await w.watch.report();
    expect(rep.events[0]).toMatchObject({
      kind: "check-failed",
      sentence:
        "Lantern Road (2026) was replaced, but the new copy plays 12 minutes of 112. The bigger copy is in Radarr's recycle bin. Hearth leaves it alone now.",
    });
    expect(rep.leftAlone.map((x) => x.movieId)).toEqual([1]);
  });

  it("Radarr making an optimized movie big again: Hearth doesn't fight it", async () => {
    const w = await watched4K();
    await toGrabbed(w);
    Object.assign(w.queue()[0]!, { status: "completed", trackedDownloadState: "importBlocked" });
    w.at(23.2);
    await w.watch.progress();
    w.at(23.3);
    await w.watch.progress();
    expect((await w.watch.report()).shrinks[0]).toMatchObject({ stage: "done" });
    // Someone grabs 4K again in Radarr.
    Object.assign(w.find(1), { movieFile: file(2160, 14, T0 + 30 * DAY), sizeOnDisk: 14 * GiB });
    w.at(40);
    const rep = await w.watch.check();
    expect(rep.events[0]).toMatchObject({ kind: "left-alone" });
    expect(rep.shrinks.filter((s) => s.stage === "notice")).toEqual([]);
    w.at(70);
    expect((await w.watch.check()).shrinks.filter((s) => s.stage === "notice")).toEqual([]);
    expect(await w.title(1)).toMatchObject({ state: "left-alone" });
  });

  it("no recycle bin, or a rule that asks: it waits for approval, then goes", async () => {
    const w = await watched4K({ recycleBin: false });
    w.at(15);
    const rep = await w.watch.check();
    expect(rep.shrinks[0]).toMatchObject({ stage: "notice", needsApproval: true });
    expect(rep.recycleBin.radarr).toBe(false);
    w.at(60);
    await w.watch.progress();
    expect(w.calls.some((c) => c.method === "POST" && c.path === "/api/v3/release")).toBe(false);
    await w.watch.shrinkNow("radarr", 1);
    expect(w.calls.some((c) => c.method === "POST" && c.path === "/api/v3/release")).toBe(true);

    const a = await watched4K({
      rule: { ...row, lifecycle: { ...row.lifecycle!, approve: true } },
    });
    a.at(40);
    expect((await a.watch.check()).shrinks[0]).toMatchObject({ needsApproval: true });
  });

  it("Dolby Atmos: kept when the rule says so; the smaller copy keeps the audio asked for", async () => {
    const w = await world({ rule: { ...row, lifecycle: { ...row.lifecycle!, keepAtmos: true } } });
    Object.assign(w.find(1), {
      movieFile: file(2160, 14, T0, { audio: "TrueHD Atmos", channels: 7.1 }),
      sizeOnDisk: 14 * GiB,
    });
    w.saw(101, "Jon", 0);
    w.at(30);
    expect((await w.watch.check()).shrinks).toEqual([]);
    expect(await w.title(1)).toMatchObject({
      sentence: "Has Dolby Atmos, so it's kept as it is.",
    });

    const keep = { quality: "1080p" as const, maxGB: 5 };
    const r = (title: string) => ({
      title,
      size: 4 * GiB,
      quality: { quality: { resolution: 1080 } },
      rejections: [],
    });
    expect(pickSmaller([r("A.1080p.AAC2.0")], keep, 14, { keepAudio: "surround" })).toBeUndefined();
    expect(pickSmaller([r("A.1080p.DDP5.1")], keep, 14, { keepAudio: "surround" })?.title).toBe(
      "A.1080p.DDP5.1",
    );
    expect(pickSmaller([r("A.1080p.DDP5.1")], keep, 14, { keepAudio: "atmos" })).toBeUndefined();
    expect(pickSmaller([r("A.1080p.DDP5.1.Atmos")], keep, 14, { keepAudio: "atmos" })?.title).toBe(
      "A.1080p.DDP5.1.Atmos",
    );
  });

  it("switching the rule off, or leaving a movie alone, lets it upgrade again", async () => {
    const w = await world();
    w.saw(101, "Jon", 0);
    w.at(1);
    await w.watch.check();
    expect(w.find(1).monitored).toBe(false);
    await w.watch.leaveAlone("radarr", 1, "Lantern Road (2026)");
    expect(w.find(1).monitored).toBe(true);
    await w.watch.include("radarr", 1);
    w.at(2.5);
    await w.watch.check();
    expect(w.find(1).monitored).toBe(false);
    await setSetting(w.handle.db, "crucible", {
      radarr: setupWith({ ...row, lifecycle: undefined }),
    });
    w.at(4);
    const rep = await w.watch.check();
    expect(w.find(1).monitored).toBe(true);
    expect(rep.frozen).toBe(0);
  });

  it("monitored again by hand: left alone from then on", async () => {
    const w = await world();
    w.saw(101, "Jon", 0);
    w.at(1);
    await w.watch.check();
    w.find(1).monitored = true;
    w.at(2.5);
    await w.watch.check();
    w.at(4);
    await w.watch.check();
    expect(w.find(1).monitored).toBe(true);
    expect(await w.title(1)).toMatchObject({ state: "left-alone" });
  });
});

describe("First-Watch Quality: the parts", () => {
  it("first watch: everyone, the requester, one person; unknown when it can't be told", () => {
    const by = new Map([[1, new Map([["jon", T0]])]]);
    const s = DEFAULT_LIFECYCLE_SETTINGS;
    expect(firstWatch(1, by, s, ["jon"], undefined)).toEqual({ done: true, at: T0 });
    expect(firstWatch(1, by, s, ["jon", "sam"], undefined)).toMatchObject({
      done: false,
      seenBy: 1,
      of: 2,
    });
    expect(firstWatch(1, by, s, [], undefined)).toMatchObject({ unknown: true });
    expect(firstWatch(undefined, by, s, ["jon"], undefined)).toMatchObject({ unknown: true });
    expect(
      firstWatch(1, by, { ...s, watchedBy: "person", person: "Jon" }, [], undefined),
    ).toMatchObject({ done: true });
    expect(firstWatch(1, by, { ...s, watchedBy: "person" }, [], undefined)).toMatchObject({
      unknown: true,
    });
    expect(firstWatch(1, by, { ...s, watchedBy: "requester" }, [], undefined)).toMatchObject({
      unknown: true,
    });
  });

  it("checks the replacement: quality, size, running time and audio", () => {
    const keep = { quality: "1080p" as const, maxGB: 5 };
    expect(checkReplacement({ runtime: 112, movieFile: file(1080, 4.5, T0) }, keep)).toEqual({
      ok: true,
    });
    expect(
      checkReplacement({ runtime: 112, movieFile: file(1080, 4.5, T0, { minutes: 12 }) }, keep),
    ).toEqual({ bad: "the new copy plays 12 minutes of 112" });
    expect(checkReplacement({ runtime: 112, movieFile: file(2160, 4.5, T0) }, keep)).toEqual({
      bad: "the new copy is 4K",
    });
    expect(
      checkReplacement({ runtime: 112, movieFile: file(1080, 4.5, T0) }, keep, "atmos"),
    ).toEqual({ bad: "the new copy has no Atmos" });
    const unread = { ...file(1080, 4.5, T0), mediaInfo: {} };
    expect(checkReplacement({ runtime: 112, movieFile: unread }, keep)).toMatchObject({
      wait: expect.any(String),
    });
  });

  it("a rule needs a second step; the lifecycle reads as plain lines", () => {
    expect(() =>
      parseSetup(
        JSON.stringify({ ...setupWith(row), movies: [{ ...row, ladder: [row.ladder[0]] }] }),
      ),
    ).toThrow(/needs a second step/);
    const s = parseSetup(JSON.stringify(setupWith({ ...row, upgrade: false })));
    expect(s.movies[0]).toMatchObject({ upgrade: true, lifecycle: row.lifecycle });
    expect(
      lifecycleLines({
        ...row,
        lifecycle: { ...row.lifecycle!, preferHdr: true, keepAudio: "surround" },
      }),
    ).toEqual([
      "First watch: 4K up to 15 GB, preferring HDR (Dolby Vision, HDR10).",
      "Not there yet: 1080p up to 5 GB so it can be watched now; upgraded when a 4K that fits turns up, until it's watched.",
      "If it's still not 4K after 30 days, Hearth searches for one (then every 30 days).",
      "After it's watched: 1080p up to 5 GB, 14 days after the last watch, with 7 days' notice.",
      "Only when it saves at least 2 GB; the smaller copy must keep surround sound.",
      "The bigger copy goes only once the smaller one is in and checked; a watched copy isn't upgraded again.",
    ]);
  });

  it("first-watch extras: Hearth's HDR format, scored only in the rule that asks", async () => {
    const app = fakeRadarr();
    const arr: Arr = async (method, p, _purpose, body) => {
      const res = await app.fetch(`http://10.0.0.5:7879${p}`, {
        method,
        headers: { "X-Api-Key": "key", "Content-Type": "application/json" },
        signal: AbortSignal.timeout(5000),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return {
        ok: res.ok,
        status: res.status,
        data: (await res.json().catch(() => undefined)) as never,
      };
    };
    const rules = [
      { ...row, lifecycle: { ...row.lifecycle!, preferHdr: true } },
      { ...row, id: "rest", name: "Everything else", group: {}, lifecycle: undefined },
    ];
    const [plan, params] = await planCrucible(
      arr,
      "Radarr",
      { setup: JSON.stringify({ preset: "custom", movies: rules, shows: [] }) },
      2026,
    );
    expect(JSON.stringify(plan)).toContain("Prefer HDR (Dolby Vision, HDR10) for a first watch");
    expect(await runCrucible(arr, "Radarr", params)).toMatchObject({ ok: true });
    const profiles = (await arr<Record<string, unknown>[]>("GET", "/api/v3/qualityprofile", "t"))
      .data;
    const scoreIn = (name: string) =>
      (
        (profiles.find((p) => p.name === name)!.formatItems as { name: string; score: number }[]) ??
        []
      ).find((f) => f.name === "Hearth · HDR")?.score;
    expect(scoreIn("Hearth · New releases")).toBe(20);
    expect(scoreIn("Hearth · Everything else")).toBe(0);
    expect(
      Number(profiles.find((p) => p.name === "Hearth · New releases")!.cutoffFormatScore),
    ).toBeGreaterThanOrEqual(20);
  });

  it("reads watching per person from Plex (accounts) and Jellyfin (users), and favourites", async () => {
    const plex = async (_id: string, p: string) => {
      if (p === "/library/sections")
        return {
          MediaContainer: {
            Directory: [
              { key: "1", type: "movie" },
              { key: "2", type: "show" },
            ],
          },
        };
      if (p.startsWith("/library/sections/1/all"))
        return {
          MediaContainer: {
            Metadata: [
              { ratingKey: "50", userRating: 9, Guid: [{ id: "tmdb://101" }] },
              { ratingKey: "51", Guid: [{ id: "imdb://tt1" }] },
            ],
          },
        };
      if (p === "/accounts")
        return {
          MediaContainer: {
            Account: [
              { id: 1, name: "Jon" },
              { id: 7, name: "Sam" },
            ],
          },
        };
      if (p.startsWith("/status/sessions/history/all"))
        return {
          MediaContainer: {
            Metadata: [
              { ratingKey: "50", type: "movie", viewedAt: 1_800_000_000, accountID: 7 },
              { ratingKey: "50", type: "movie", viewedAt: 1_700_000_000 }, // no account: not counted
              { ratingKey: "99", type: "episode", viewedAt: 1, accountID: 1 },
            ],
          },
        };
      throw new Error(p);
    };
    const jf = async (_id: string, p: string) => {
      if (p === "/Users") return [{ Id: "u1", Name: "jon" }];
      if (p.includes("UserId=u1&") && p.includes("IsPlayed"))
        return {
          Items: [
            {
              ProviderIds: { Tmdb: "101" },
              UserData: { Played: true, LastPlayedDate: "2027-12-01T00:00:00Z" },
            },
          ],
        };
      return { Items: [{ ProviderIds: { Tmdb: "202" } }] };
    };
    const w = await readWatched(
      {
        servers: async () => [
          { id: "p", name: "Plex", app: "plex" },
          { id: "j", name: "Jellyfin", app: "jellyfin" },
        ],
        plexGet: plex as never,
        jellyfinGet: jf as never,
      },
      T0,
    );
    expect(w.sources).toEqual(["Plex", "Jellyfin"]);
    expect([...w.byMovie.get(101)!]).toEqual([
      ["sam", 1_800_000_000_000],
      ["jon", Date.parse("2027-12-01T00:00:00Z")],
    ]);
    expect([...w.favorites].sort()).toEqual([101, 202]);
  });

  it("each Hearth starts from a fresh empty state (never a shared one)", async () => {
    const a = await world();
    a.saw(101, "Jon", 0);
    a.at(1);
    await a.watch.check();
    const b = await world();
    const rep = await b.watch.report();
    expect(rep.titles).toEqual([]);
    expect(rep.frozen).toBe(0);
  });
});
