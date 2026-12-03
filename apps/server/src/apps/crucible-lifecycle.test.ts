import path from "node:path";
import { describe, expect, it } from "vitest";
import { rowSentence, type CrucibleRow, type CrucibleSetup } from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations } from "../db/client";
import { lifecycleAnalyzer } from "../findings/analyzers/crucible-lifecycle";
import { setSetting } from "../store/settings";
import { parseSetup, type Arr } from "./crucible-apply";
import {
  LifecycleWatch,
  pickSmaller,
  planLifecycle,
  replacementProblem,
  type LifecycleState,
} from "./crucible-lifecycle";
import { readWatched } from "./crucible-watched";

/**
 * Watch-based quality (owner, 12-02): the first step until a movie is watched, a lower step after.
 * The owner's own story: 1080p now, 4K while unwatched, back to 1080p once watched.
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
  lifecycle: { lookAfterDays: 30, watchedStep: 1, shrinkAfterDays: 14, noticeDays: 7 },
};
const setup: CrucibleSetup = { preset: "custom", movies: [row], shows: [] };

const file = (res: number, gb: number, added: number, minutes = 112) => ({
  id: Math.round(gb * 100) + res,
  size: Math.round(gb * GiB),
  dateAdded: new Date(added).toISOString(),
  quality: { quality: { resolution: res, name: `Bluray-${res}p` } },
  mediaInfo: { runTime: `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:00` },
});

/** A small stand-in Radarr with what watch-based quality uses: the real endpoints and shapes. */
function radarr() {
  const movies: Record<string, unknown>[] = [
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
  let queue: Record<string, unknown>[] = [];
  const releases: Record<string, unknown>[] = [
    {
      guid: "a",
      indexerId: 1,
      title: "Lantern.Road.2026.2160p",
      size: 14 * GiB,
      quality: { quality: { resolution: 2160 } },
      rejections: ["Existing file on disk is of equal or higher preference"],
    },
    {
      guid: "b",
      indexerId: 1,
      title: "Lantern.Road.2026.1080p.big",
      size: 9 * GiB,
      quality: { quality: { resolution: 1080 } },
      rejections: [],
    },
    {
      guid: "c",
      indexerId: 1,
      title: "Lantern.Road.2026.1080p.LQ",
      size: 3 * GiB,
      quality: { quality: { resolution: 1080 } },
      rejections: ["Custom Formats LQ have score -10000 below Movie's minimum 0"],
    },
    {
      guid: "d",
      indexerId: 2,
      title: "Lantern.Road.2026.1080p.Good",
      size: 4.5 * GiB,
      customFormatScore: 50,
      quality: { quality: { resolution: 1080 } },
      rejections: ["Existing file on disk is of equal or higher preference: Bluray-2160p"],
    },
    {
      guid: "e",
      indexerId: 2,
      title: "Lantern.Road.2026.CAM.1080p",
      size: 2 * GiB,
      quality: { quality: { resolution: 1080 } },
      rejections: [],
    },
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
    if (route === "/api/v3/config/mediamanagement") return ok({ recycleBin: "/data/recycle" });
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
          size: r.size,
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
      const b = body as { name: string; files?: { path: string; movieId: number }[] };
      if (b.name === "ManualImport") {
        const m = find(b.files![0]!.movieId);
        m.movieFile = file(1080, 4.5, T0, 112);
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
  return { movies, calls, arr, find };
}

async function world() {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  await setSetting(handle.db, "crucible", { radarr: setup });
  const r = radarr();
  let clock = T0;
  const watched = new Map<number, number>();
  const watch = new LifecycleWatch(handle, {
    radarrs: async () => [{ id: "radarr", name: "Radarr", localUrl: "http://10.0.0.5:7878" }],
    arrFor: () => r.arr,
    watched: async () => ({ last: watched, sources: ["Plex"], failed: [] }),
    now: () => clock,
  });
  return { handle, watch, ...r, watched, at: (days: number) => (clock = T0 + days * DAY) };
}

describe("watch-based quality: the owner's story", () => {
  it("1080p now, searched for 4K while unwatched, upgraded, then 1080p again once watched", async () => {
    const w = await world();
    // Day 0: requested; only 1080p fitted, so that's what Radarr got. Nothing to do yet.
    let rep = await w.watch.check();
    expect(rep.shrinks).toEqual([]);
    expect(w.calls.some((c) => c.path === "/api/v3/command")).toBe(false);

    // Day 31: still unwatched, still 1080p: Hearth searches for the 4K it was wanted in.
    w.at(31);
    await w.watch.check();
    const search = w.calls.find((c) => c.method === "POST" && c.path === "/api/v3/command");
    expect(search?.body).toEqual({ name: "MoviesSearch", movieIds: [1] });

    // Day 33: a 4K copy turned up and Radarr upgraded it: said once, "nobody's watched it yet".
    w.at(33);
    Object.assign(w.find(1), {
      movieFile: file(2160, 14.2, T0 + 33 * DAY),
      sizeOnDisk: 14.2 * GiB,
    });
    rep = await w.watch.check();
    expect(rep.events.map((e) => e.sentence)).toEqual([
      "Upgraded Lantern Road (2026) to 4K (14.2 GB): nobody's watched it yet.",
    ]);
    // Not searched again (it's at its first step now).
    expect(w.calls.filter((c) => c.path === "/api/v3/command")).toHaveLength(1);

    // Day 40: watched (and "Kept Forever" too, but it's tagged hearth-protect).
    w.watched.set(101, T0 + 40 * DAY);
    w.watched.set(202, T0 + 40 * DAY);
    w.at(41);
    rep = await w.watch.check();
    expect(rep.shrinks).toEqual([]); // 14 days after watching, not before

    // Day 55: notice, a week before it shrinks. Nothing grabbed yet.
    w.at(55);
    rep = await w.watch.check();
    expect(rep.shrinks).toHaveLength(1);
    expect(rep.shrinks[0]).toMatchObject({
      movieId: 1,
      stage: "notice",
      from: { quality: "2160p", sizeGB: 14.2 },
      to: { quality: "1080p", maxGB: 5 },
    });
    expect(w.calls.some((c) => c.path.startsWith("/api/v3/release"))).toBe(false);
    const finding = await lifecycleAnalyzer().run({ handle: w.handle } as never);
    expect(finding.drafts.map((d) => d.title)).toContain(
      "Lantern Road (2026) shrinks soon: it's been watched",
    );

    // Day 62: notice over. The best smaller copy that fits (not too big, no CAM, no LQ) is grabbed.
    w.at(62);
    await w.watch.progress();
    const grab = w.calls.find((c) => c.method === "POST" && c.path === "/api/v3/release");
    expect(grab?.body).toEqual({ guid: "d", indexerId: 2 });
    // The 4K copy is still there while it downloads.
    expect(w.find(1).movieFile).toMatchObject({ quality: { quality: { resolution: 2160 } } });

    // It finishes; Radarr won't import a smaller copy by itself (import blocked): Hearth checks
    // the file and imports it by hand (the sample is skipped).
    w.at(62.2);
    (w.calls as unknown[]).length = 0;
    const q = await w.arr<Record<string, unknown>[]>("GET", "/api/v3/queue/details?movieId=1", "t");
    Object.assign(q.data[0]!, { status: "completed", trackedDownloadState: "importBlocked" });
    await w.watch.progress();
    const imp = w.calls.find((c) => c.method === "POST" && c.path === "/api/v3/command");
    expect(imp?.body).toMatchObject({
      name: "ManualImport",
      importMode: "auto",
      files: [{ path: "/downloads/Lantern.Road/Lantern.Road.mkv", movieId: 1, downloadId: "DL1" }],
    });

    // Checked after import (1080p, in size, the whole running time): done, and not upgraded back.
    w.at(62.3);
    await w.watch.progress();
    rep = await w.watch.report();
    expect(rep.shrinks[0]).toMatchObject({ stage: "done" });
    expect(rep.events[0]!.sentence).toBe(
      "Shrank Lantern Road (2026) from 4K (14.2 GB) to 1080p (4.5 GB): saved 9.7 GB.",
    );
    expect(w.find(1).monitored).toBe(false);
    expect(rep.frozen).toBe(1);
    // The protected one and the one on another rule were never touched.
    expect(w.find(2)).toMatchObject({ monitored: true });
    expect(w.find(2).movieFile).toMatchObject({ quality: { quality: { resolution: 2160 } } });
    expect(w.find(3)).toMatchObject({ monitored: true });
  });

  it("Protect calls off a shrink on notice; nothing is grabbed", async () => {
    const w = await world();
    Object.assign(w.find(1), { movieFile: file(2160, 14, T0), sizeOnDisk: 14 * GiB });
    w.watched.set(101, T0);
    w.at(20);
    let rep = await w.watch.check();
    expect(rep.shrinks.map((s) => s.stage)).toEqual(["notice"]);
    rep = await w.watch.protect("radarr", 1, "Lantern Road (2026)");
    expect(rep.shrinks).toEqual([]);
    expect(rep.protected).toEqual([
      { serviceId: "radarr", movieId: 1, title: "Lantern Road (2026)" },
    ]);
    w.at(40);
    rep = await w.watch.check();
    expect(rep.shrinks).toEqual([]);
    expect(w.calls.some((c) => c.path.startsWith("/api/v3/release"))).toBe(false);
  });

  it("no copy that fits: the big one stays, and it looks again in a week", async () => {
    const w = await world();
    Object.assign(w.find(1), { movieFile: file(2160, 4.6, T0), sizeOnDisk: 4.6 * GiB });
    w.watched.set(101, T0);
    w.at(30);
    await w.watch.check();
    w.at(37.5);
    await w.watch.progress();
    const rep = await w.watch.report();
    // Every 1080p copy is over 80% of 4.6 GB or turned down: nothing grabbed.
    expect(rep.shrinks[0]).toMatchObject({ stage: "none" });
    expect(rep.shrinks[0]!.note).toContain("Your copy is untouched");
    expect(w.calls.some((c) => c.method === "POST" && c.path === "/api/v3/release")).toBe(false);
  });

  it("switching the rule off lets every held movie upgrade again", async () => {
    const w = await world();
    w.watched.set(101, T0); // watched at 1080p: held there
    w.at(1);
    await w.watch.check();
    expect(w.find(1).monitored).toBe(false);
    await setSetting(w.handle.db, "crucible", {
      radarr: { ...setup, movies: [{ ...row, lifecycle: undefined }] },
    });
    w.at(2.5);
    const rep = await w.watch.check();
    expect(w.find(1).monitored).toBe(true);
    expect(rep.frozen).toBe(0);
  });

  it("monitored again by hand: left alone from then on", async () => {
    const w = await world();
    w.watched.set(101, T0);
    w.at(1);
    await w.watch.check();
    expect(w.find(1).monitored).toBe(false);
    w.find(1).monitored = true;
    w.at(2.5);
    await w.watch.check();
    w.at(4);
    await w.watch.check();
    expect(w.find(1).monitored).toBe(true);
  });
});

describe("watch-based quality: the parts", () => {
  const base = {
    service: { id: "r", name: "Radarr" },
    profileName: new Map([[10, PROFILE]]),
    tagLabel: new Map<number, string>(),
    rows: [row],
    state: {
      frozen: { r: [1] },
      leftAlone: {},
      protected: {},
      looked: {},
      files: {},
      shrinks: [],
      events: [],
      recycleBin: {},
    } as LifecycleState,
    now: T0,
  };
  const movie = {
    id: 1,
    title: "A",
    tmdbId: 9,
    qualityProfileId: 10,
    monitored: false,
    hasFile: true,
    movieFile: file(1080, 4, T0),
  };

  it("a watch server that didn't answer never makes a held movie upgrade again", () => {
    const p = planLifecycle({
      ...base,
      movies: [movie],
      watched: new Map(),
      watchOk: false,
      known: true,
    });
    expect(p.thaw).toEqual([]);
    const p2 = planLifecycle({
      ...base,
      movies: [movie],
      watched: new Map(),
      watchOk: true,
      known: true,
    });
    expect(p2.thaw).toEqual([1]);
  });

  it("nothing known about watching: nothing happens, but movies off the rule are let go", () => {
    const off = { ...movie, qualityProfileId: 4 };
    const p = planLifecycle({
      ...base,
      movies: [off],
      watched: new Map(),
      watchOk: false,
      known: false,
    });
    expect(p).toMatchObject({ freeze: [], look: [], notices: [], thaw: [1] });
  });

  it("picks the best smaller copy that fits", () => {
    const r = (title: string, gbs: number, res: number, extra = {}) => ({
      title,
      size: gbs * GiB,
      quality: { quality: { resolution: res } },
      rejections: [],
      ...extra,
    });
    const keep = { quality: "1080p" as const, maxGB: 5 };
    expect(pickSmaller([r("a", 6, 1080), r("b", 3, 720)], keep, 14)).toBeUndefined();
    expect(pickSmaller([r("small", 2, 1080), r("bigger", 4.8, 1080)], keep, 14)?.title).toBe(
      "bigger",
    );
    expect(
      pickSmaller(
        [r("plain", 4.8, 1080), r("scored", 3, 1080, { customFormatScore: 20 })],
        keep,
        14,
      )?.title,
    ).toBe("scored");
    expect(
      pickSmaller([r("blocked", 3, 1080, { rejections: [{ reason: "Blocklisted" }] })], keep, 14),
    ).toBeUndefined();
    // Not clearly smaller than what it has: not worth replacing.
    expect(pickSmaller([r("same", 4.5, 1080)], keep, 5)).toBeUndefined();
  });

  it("checks the replacement: quality, size and running time", () => {
    const keep = { quality: "1080p" as const, maxGB: 5 };
    expect(
      replacementProblem({ runtime: 112, movieFile: file(1080, 4.5, T0, 112) }, keep),
    ).toBeUndefined();
    expect(replacementProblem({ runtime: 112, movieFile: file(1080, 4.5, T0, 12) }, keep)).toBe(
      "the new copy runs 12 minutes of 112",
    );
    expect(replacementProblem({ runtime: 112, movieFile: file(2160, 4.5, T0) }, keep)).toBe(
      "the new copy is 4K",
    );
  });

  it("a rule needs a second step, and says the lifecycle in words", () => {
    expect(() =>
      parseSetup(JSON.stringify({ ...setup, movies: [{ ...row, ladder: [row.ladder[0]] }] })),
    ).toThrow(/needs a second step/);
    const s = parseSetup(JSON.stringify({ ...setup, movies: [{ ...row, upgrade: false }] }));
    expect(s.movies[0]).toMatchObject({ upgrade: true, lifecycle: row.lifecycle });
    expect(rowSentence(row, "movie", false)).toBe(
      "Movies out on digital less than 6 months ago get 4K up to 15 GB, else 1080p up to 5 GB (4K up to 15 GB until it's watched (searched for after 30 days if it isn't there yet), then 1080p up to 5 GB 14 days after it's watched with 7 days' notice).",
    );
  });

  it("reads watching from Plex (every account) and Jellyfin (every user), by TMDB id", async () => {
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
              { ratingKey: "50", Guid: [{ id: "tmdb://101" }] },
              { ratingKey: "51", Guid: [{ id: "imdb://tt1" }] },
            ],
          },
        };
      if (p.startsWith("/status/sessions/history/all"))
        return {
          MediaContainer: {
            Metadata: [
              { ratingKey: "50", type: "movie", viewedAt: 1_800_000_000 },
              { ratingKey: "99", type: "episode", viewedAt: 1 },
            ],
          },
        };
      throw new Error(p);
    };
    const jf = async (_id: string, p: string) => {
      if (p === "/Users") return [{ Id: "u1" }, { Id: "u2" }];
      if (p.includes("UserId=u1&"))
        return {
          Items: [
            {
              ProviderIds: { Tmdb: "101" },
              UserData: { Played: true, LastPlayedDate: "2027-12-01T00:00:00Z" },
            },
          ],
        };
      return { Items: [{ ProviderIds: { Tmdb: "202" }, UserData: { Played: true } }] };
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
    expect(w.last.get(101)).toBe(Date.parse("2027-12-01T00:00:00Z")); // the latest of the two
    expect(w.last.get(202)).toBe(T0); // marked played by hand: as of now
    expect(w.last.size).toBe(2);
  });
});
