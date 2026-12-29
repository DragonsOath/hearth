import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AppKind } from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations, type DbHandle } from "../db/client";
import type * as t from "../db/schema";
import { fakeMedia, SHOW_TVDB } from "../watches/fake-media";
import { readQueues, readSeerrRequests, type AppReads } from "./grab-reads";
import {
  GrabWatch,
  MOVIE_REPEAT_MS,
  SEASON_REPEAT_MS,
  sameTitle,
  type AppQueue,
  type OpenRequest,
  type QueuedDownload,
} from "./grabs";

/**
 * "Titles grabbed": one notice when a requested title starts downloading, never a second for
 * the same download, and nothing at all for what nobody asked for or what was already under way.
 */

const handles: DbHandle[] = [];
afterEach(() => {
  for (const h of handles.splice(0)) h.close();
});

const movie = (downloadId: string, over: Partial<QueuedDownload> = {}): QueuedDownload => ({
  downloadId,
  mediaType: "movie",
  tmdbId: 9001,
  title: "Harbor Lights",
  year: 2019,
  ...over,
});
const episode = (downloadId: string, season: number): QueuedDownload => ({
  downloadId,
  mediaType: "tv",
  tvdbId: 371980,
  title: "Signal Hill",
  year: 2018,
  season,
});
const MARY: OpenRequest = { mediaType: "movie", tmdbId: 9001, who: "Mary" };
const SAM: OpenRequest = { mediaType: "tv", tvdbId: 371980, who: "Sam" };

async function watch(requests: OpenRequest[] = [MARY, SAM]) {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  handles.push(handle);
  const state = {
    queues: [{ serviceId: "radarr", downloads: [] }] as AppQueue[],
    requests,
    requestsDown: false,
    now: new Date("2026-12-28T15:00:00Z"),
  };
  const told: { key: string; title: string; who?: string }[] = [];
  const make = () =>
    new GrabWatch({
      handle,
      queues: async () => state.queues,
      requests: async () => {
        if (state.requestsDown) throw new Error("database is busy");
        return state.requests;
      },
      announce: async (g) => {
        told.push(g);
        return true;
      },
      now: () => state.now,
    });
  return { state, told, grabs: make(), restart: make };
}

describe("titles grabbed", () => {
  it("says once that a requested movie started downloading, and who asked", async () => {
    const { state, told, grabs } = await watch();
    await grabs.tick(); // the first look at Radarr: nothing downloading
    state.queues = [{ serviceId: "radarr", downloads: [movie("AAA1")] }];
    expect(await grabs.tick()).toBe(1);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ title: "Harbor Lights (2019)", who: "Mary" });

    // Still downloading, look after look: nothing more.
    for (let i = 0; i < 5; i++) expect(await grabs.tick()).toBe(0);
    expect(told).toHaveLength(1);
  });

  it("does not announce what was already downloading when it first looked", async () => {
    const { state, told, grabs } = await watch();
    state.queues = [{ serviceId: "radarr", downloads: [movie("AAA1")] }];
    await grabs.tick();
    await grabs.tick();
    expect(told).toEqual([]);
    // A Sonarr added later starts the same way: what it has under way is not news.
    state.queues = [
      { serviceId: "radarr", downloads: [movie("AAA1")] },
      { serviceId: "sonarr", downloads: [episode("BBB1", 2)] },
    ];
    await grabs.tick();
    expect(told).toEqual([]);
  });

  it("remembers across a restart, so the same download is never announced twice", async () => {
    const { state, told, grabs, restart } = await watch();
    await grabs.tick();
    state.queues = [{ serviceId: "radarr", downloads: [movie("AAA1")] }];
    await grabs.tick();
    expect(told).toHaveLength(1);
    await restart().tick();
    expect(told).toHaveLength(1);
  });

  it("stays quiet about a title nobody asked for", async () => {
    const { state, told, grabs } = await watch();
    await grabs.tick();
    state.queues = [
      {
        serviceId: "radarr",
        downloads: [movie("CCC1", { tmdbId: 4242, title: "Something Else", year: 2001 })],
      },
    ];
    expect(await grabs.tick()).toBe(0);
    expect(told).toEqual([]);
    // Asked for later, while it is still downloading: it is not a new download.
    state.requests = [{ mediaType: "movie", tmdbId: 4242, who: "Mary" }];
    await grabs.tick();
    expect(told).toEqual([]);
  });

  it("announces a season once, not once per episode", async () => {
    const { state, told, grabs } = await watch();
    state.queues = [{ serviceId: "sonarr", downloads: [] }];
    await grabs.tick();
    state.queues = [
      {
        serviceId: "sonarr",
        downloads: [episode("E1", 3), episode("E2", 3), episode("E3", 3)],
      },
    ];
    expect(await grabs.tick()).toBe(1);
    expect(told[0]).toMatchObject({ title: "Signal Hill (2018), season 3", who: "Sam" });
    // Next week's episode of the same season.
    state.now = new Date(state.now.getTime() + 7 * 86_400_000);
    state.queues = [{ serviceId: "sonarr", downloads: [episode("E4", 3)] }];
    expect(await grabs.tick()).toBe(0);
    // Another season is news again.
    state.queues = [{ serviceId: "sonarr", downloads: [episode("E9", 4)] }];
    expect(await grabs.tick()).toBe(1);
    expect(told[1]!.title).toBe("Signal Hill (2018), season 4");
    // And the first season again, a long while later.
    state.now = new Date(state.now.getTime() + SEASON_REPEAT_MS + 86_400_000);
    state.queues = [{ serviceId: "sonarr", downloads: [episode("E10", 3)] }];
    expect(await grabs.tick()).toBe(1);
  });

  it("does not repeat a movie when a failed download is tried again soon after", async () => {
    const { state, told, grabs } = await watch();
    await grabs.tick();
    state.queues = [{ serviceId: "radarr", downloads: [movie("AAA1")] }];
    await grabs.tick();
    // It failed and Radarr grabbed another release ten minutes later.
    state.now = new Date(state.now.getTime() + 10 * 60_000);
    state.queues = [{ serviceId: "radarr", downloads: [movie("AAA2")] }];
    expect(await grabs.tick()).toBe(0);
    expect(told).toHaveLength(1);
    // The next day it is news again.
    state.now = new Date(state.now.getTime() + MOVIE_REPEAT_MS + 60_000);
    state.queues = [{ serviceId: "radarr", downloads: [movie("AAA3")] }];
    expect(await grabs.tick()).toBe(1);
  });

  it("waits when it cannot read who asked, then says it once", async () => {
    const { state, told, grabs } = await watch();
    await grabs.tick();
    state.queues = [{ serviceId: "radarr", downloads: [movie("AAA1")] }];
    state.requestsDown = true;
    expect(await grabs.tick()).toBe(0);
    expect(told).toEqual([]);
    state.requestsDown = false;
    expect(await grabs.tick()).toBe(1);
    expect(await grabs.tick()).toBe(0);
    expect(told).toHaveLength(1);
  });

  it("says nothing when no app answered", async () => {
    const { state, told, grabs } = await watch();
    await grabs.tick();
    state.queues = [];
    expect(await grabs.tick()).toBe(0);
    // Radarr is back with a new download: it was known before, so this one is news.
    state.queues = [{ serviceId: "radarr", downloads: [movie("AAA1")] }];
    expect(await grabs.tick()).toBe(1);
    expect(told).toHaveLength(1);
  });

  it("reads nothing while nobody gets these, and starts over when they are turned on", async () => {
    const handle = openDatabase(":memory:");
    await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
    handles.push(handle);
    let wanted = true;
    let reads = 0;
    let downloads = [movie("AAA1")];
    const told: string[] = [];
    const grabs = new GrabWatch({
      handle,
      wanted: async () => wanted,
      queues: async () => {
        reads += 1;
        return [{ serviceId: "radarr", downloads }];
      },
      requests: async () => [MARY],
      announce: async (g) => {
        told.push(g.title);
        return true;
      },
    });
    await grabs.tick();
    wanted = false;
    downloads = [movie("AAA1"), movie("ZZZ9", { tmdbId: 9001 })];
    await grabs.tick();
    await grabs.tick();
    expect(reads).toBe(1);
    // Turned on again: what started meanwhile is under way already, so it is not announced.
    wanted = true;
    expect(await grabs.tick()).toBe(0);
    expect(told).toEqual([]);
  });

  it("matches a request by its ids, and by name only with the year", () => {
    expect(sameTitle(MARY, movie("x"))).toBe(true);
    expect(sameTitle({ mediaType: "tv", tmdbId: 9001 }, movie("x"))).toBe(false);
    expect(sameTitle({ mediaType: "movie", tmdbId: 1 }, movie("x"))).toBe(false);
    const byName = movie("x", { tmdbId: undefined });
    expect(sameTitle({ mediaType: "movie", title: "Harbor Lights", year: 2019 }, byName)).toBe(
      true,
    );
    expect(sameTitle({ mediaType: "movie", title: "Harbor Lights" }, byName)).toBe(false);
    expect(sameTitle({ mediaType: "movie", title: "Harbor Lights", year: 1984 }, byName)).toBe(
      false,
    );
  });
});

describe("what it reads from the apps", () => {
  type ServiceRow = typeof t.services.$inferSelect;
  const service = (id: string, port: number) =>
    ({ id, name: id, localUrl: `http://10.0.0.5:${port}` }) as ServiceRow;

  /** The stand-in Seerr (5055) and Radarr (7878), and a Sonarr that answers as Sonarr does. */
  function reads(opts: { sonarrDown?: boolean } = {}) {
    const media = fakeMedia();
    const asked: string[] = [];
    const sonarrQueue = {
      page: 1,
      pageSize: 500,
      totalRecords: 3,
      records: [
        {
          id: 11,
          seriesId: 7,
          episodeId: 701,
          seasonNumber: 2,
          downloadId: "SONARRDOWNLOAD0001",
          status: "downloading",
          series: { id: 7, title: "Ghosts (US)", year: 2021, tvdbId: SHOW_TVDB, tmdbId: 9101 },
        },
        {
          id: 12,
          seriesId: 7,
          episodeId: 702,
          seasonNumber: 2,
          downloadId: "SONARRDOWNLOAD0001",
          status: "downloading",
          series: { id: 7, title: "Ghosts (US)", year: 2021, tvdbId: SHOW_TVDB, tmdbId: 9101 },
        },
        // Held back by a delay profile: not grabbed yet, so it has no download id.
        {
          id: 13,
          seriesId: 8,
          episodeId: 801,
          seasonNumber: 1,
          status: "delay",
          series: { id: 8, title: "Not Yet", year: 2026, tvdbId: 555 },
        },
      ],
    };
    const r: AppReads = {
      services: async (app: AppKind) =>
        app === "radarr"
          ? [service("radarr", 7878)]
          : app === "sonarr"
            ? [service("sonarr", 8989)]
            : app === "seerr"
              ? [service("seerr", 5055)]
              : [],
      read: async <T>(s: ServiceRow, p: string) => {
        asked.push(`${s.id} ${p}`);
        if (s.id === "sonarr") {
          if (opts.sonarrDown) throw new Error("Sonarr did not answer");
          return { status: 200, data: sonarrQueue as T };
        }
        const res = await media.fetch(`${s.localUrl}${p}`, {
          method: "GET",
          headers: {},
          signal: AbortSignal.timeout(5000),
        });
        return { status: res.status, data: (await res.json()) as T };
      },
    };
    return { media, reads: r, asked };
  }

  it("lists what Radarr and Sonarr are downloading, each download by its own id", async () => {
    const { reads: r } = reads();
    const queues = await readQueues(r);
    expect(queues.map((q) => q.serviceId)).toEqual(["radarr", "sonarr"]);
    // The stand-in Radarr is downloading Paper Moons.
    expect(queues[0]!.downloads).toEqual([
      expect.objectContaining({ mediaType: "movie", title: "Paper Moons", tmdbId: 9004 }),
    ]);
    expect(queues[0]!.downloads[0]!.downloadId).toBeTruthy();
    // Sonarr: the two episodes of one grab, and not the one that is only waiting.
    expect(queues[1]!.downloads).toHaveLength(2);
    expect(queues[1]!.downloads[0]).toMatchObject({
      mediaType: "tv",
      title: "Ghosts (US)",
      tvdbId: SHOW_TVDB,
      season: 2,
      downloadId: "SONARRDOWNLOAD0001",
    });
  });

  it("leaves out an app that did not answer", async () => {
    const { reads: r } = reads({ sonarrDown: true });
    expect((await readQueues(r)).map((q) => q.serviceId)).toEqual(["radarr"]);
  });

  it("reads who asked from Seerr, without titles already in the library", async () => {
    const { reads: r, media, asked } = reads();
    media.control({ pending: 9002 }); // Quiet Harbor waits for approval: not approved yet
    const requests = await readSeerrRequests(r);
    // Only parameters Overseerr knows: it refuses any other with a 400.
    expect(asked.filter((a) => a.startsWith("seerr"))).toEqual([
      "seerr /api/v1/request?take=100&skip=0&filter=all&sort=added",
    ]);
    expect(requests.find((x) => x.tmdbId === 9004)).toMatchObject({
      mediaType: "movie",
      who: "Alex",
    });
    expect(requests.find((x) => x.tmdbId === 9002)).toBeUndefined();
    expect(requests.find((x) => x.mediaType === "tv")).toMatchObject({
      tvdbId: SHOW_TVDB,
      who: "Alex",
    });
  });

  it("end to end: a requested movie that Radarr grabs is announced once", async () => {
    const { reads: r, media } = reads();
    const handle = openDatabase(":memory:");
    await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
    handles.push(handle);
    const told: { title: string; who?: string }[] = [];
    const grabs = new GrabWatch({
      handle,
      queues: () => readQueues(r),
      // A Request line text first (Mary asked for it), then Seerr's own list.
      requests: async () => [
        { mediaType: "movie", tmdbId: 9001, title: "The Long Road", who: "Mary" },
        ...(await readSeerrRequests(r)),
      ],
      announce: async (g) => {
        told.push(g);
        return true;
      },
    });
    // Paper Moons and the show were downloading already: not news.
    expect(await grabs.tick()).toBe(0);
    media.control({
      grab: { tmdbId: 9001, downloadId: "F00DFACE0000000000000000000000000000BEEF" },
    });
    expect(await grabs.tick()).toBe(1);
    expect(told).toEqual([expect.objectContaining({ title: "The Long Road (2026)", who: "Mary" })]);
    expect(await grabs.tick()).toBe(0);
    expect(told).toHaveLength(1);
  });
});
