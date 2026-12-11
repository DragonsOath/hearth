import path from "node:path";
import { describe, expect, it } from "vitest";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations } from "../db/client";
import {
  covers,
  judge,
  nextLook,
  queriesFor,
  resolutionOf,
  PaidIndexers,
  type PaidPort,
} from "./paid-indexers";

const ep = { kind: "episode", name: "Tracker", season: 1, episode: 5 } as const;

describe("matching a release to a download", () => {
  it("knows an episode, its season pack and a range of seasons", () => {
    expect(covers(ep, "Tracker.S01E05.1080p.WEB.h264-ETHEL")).toBe(true);
    expect(covers(ep, "Tracker S01E04E05 720p")).toBe(true);
    expect(covers(ep, "Tracker.S01E04-E05.1080p")).toBe(true);
    expect(covers(ep, "Tracker S01 COMPLETE 1080p WEBRip")).toBe(true);
    expect(covers(ep, "Tracker S01-S02 1080p")).toBe(true);
    expect(covers(ep, "Tracker Season 1 1080p")).toBe(true);
    expect(covers(ep, "Tracker S01E06 1080p")).toBe(false);
    expect(covers(ep, "Tracker S02 1080p")).toBe(false);
    // Another show whose name starts the same way isn't this one.
    expect(covers(ep, "Trackers Down S01E05 1080p")).toBe(false);
  });

  it("wants a whole season for a season pack", () => {
    const season = { kind: "season", name: "Tracker", season: 2 } as const;
    expect(covers(season, "Tracker.S02.1080p.AMZN.WEB-DL")).toBe(true);
    expect(covers(season, "Tracker S02E01 1080p")).toBe(false);
  });

  it("checks a movie's year, not another number in its title", () => {
    const m = { kind: "movie", name: "Blade Runner 2049", year: 2017 } as const;
    expect(covers(m, "Blade.Runner.2049.2017.2160p.UHD.BluRay")).toBe(true);
    expect(covers(m, "Blade Runner 2049 (2017) 1080p")).toBe(true);
    expect(covers({ kind: "movie", name: "Dune", year: 2021 }, "Dune 1984 1080p")).toBe(false);
    expect(covers({ kind: "movie", name: "The Batman", year: 2022 }, "Batman 2022 1080p")).toBe(
      true,
    );
    expect(
      covers({ kind: "movie", name: "Grey's Fable", year: 2020 }, "Greys.Fable.2020.720p"),
    ).toBe(true);
  });

  it("reads quality from the title", () => {
    expect(resolutionOf("x 2160p HDR")).toBe(2160);
    expect(resolutionOf("x 1080p")).toBe(1080);
    expect(resolutionOf("x 720p")).toBe(720);
    expect(resolutionOf("x DVDRip XviD")).toBe(480);
    expect(resolutionOf("x WEB")).toBeUndefined();
  });

  it("searches an episode and its season's pack", () => {
    expect(queriesFor(ep)).toEqual(["tracker S01E05", "tracker S01"]);
    expect(queriesFor({ kind: "movie", name: "Dune: Part Two", year: 2024 })).toEqual([
      "dune part two 2024",
    ]);
  });
});

describe("judging what the other side had", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  const grab = { grabbedAt: "2026-11-01T12:00:00Z", resolution: 1080 };

  it("other first: uploaded before the download (or within a day)", () => {
    const v = judge(
      grab,
      ep,
      [
        {
          title: "Tracker S01E05 1080p",
          indexer: "1337x",
          publishDate: "2026-11-02T06:00:00Z",
          seeders: 40,
        },
      ],
      now,
    );
    expect(v).toMatchObject({ verdict: "other-first", other: { indexer: "1337x" } });
  });

  it("other later: says how long this side was ahead", () => {
    const v = judge(
      grab,
      ep,
      [
        {
          title: "Tracker S01 1080p",
          indexer: "TPB",
          publishDate: "2026-11-22T12:00:00Z",
          seeders: 9,
        },
        {
          title: "Tracker S01E05 2160p",
          indexer: "1337x",
          publishDate: "2026-12-01T12:00:00Z",
          seeders: 3,
        },
      ],
      now,
    );
    expect(v).toMatchObject({ verdict: "other-later", lagDays: 21, other: { indexer: "TPB" } });
  });

  it("a lower quality or unseeded copy doesn't count, but is noted", () => {
    expect(
      judge(
        grab,
        ep,
        [
          {
            title: "Tracker S01E05 720p",
            indexer: "TPB",
            publishDate: "2026-10-01T00:00:00Z",
            seeders: 5,
          },
        ],
        now,
      ),
    ).toMatchObject({ verdict: "only-here", lesser: { why: "quality" } });
    expect(
      judge(
        grab,
        ep,
        [
          {
            title: "Tracker S01E05 1080p",
            indexer: "TPB",
            publishDate: "2026-10-01T00:00:00Z",
            seeders: 0,
          },
        ],
        now,
      ),
    ).toMatchObject({ verdict: "only-here", lesser: { why: "seeders" } });
    expect(judge(grab, ep, [], now)).toEqual({ verdict: "only-here" });
  });

  it("looks again often at first, then less", () => {
    const day = (iso: string) => (Date.parse(iso) - now.getTime()) / 86_400_000;
    expect(day(nextLook("2026-12-05T00:00:00Z", now))).toBe(1);
    expect(day(nextLook("2026-11-01T00:00:00Z", now))).toBe(3);
    expect(day(nextLook("2026-06-01T00:00:00Z", now))).toBe(7);
    expect(day(nextLook("2024-01-01T00:00:00Z", now))).toBe(30);
  });
});

/** Radarr, Sonarr and Prowlarr answering as their APIs do (protocol 1 Usenet, 2 torrent). */
function fakePort(searches: string[], torrents: Record<string, unknown>[]) {
  const sonarrGrabs = [
    // A Usenet episode, imported.
    {
      date: "2026-11-01T12:00:00Z",
      eventType: "grabbed",
      downloadId: "SAB_1",
      sourceTitle: "Tracker.S01E05.1080p.WEB.h264-ETHEL",
      episodeId: 105,
      series: { title: "Tracker (2024)" },
      episode: { seasonNumber: 1, episodeNumber: 5 },
      data: { protocol: "1", indexer: "NZBgeek (Prowlarr)" },
    },
    // A Usenet season pack: one record per episode, one download.
    ...[1, 2, 3].map((n) => ({
      date: "2026-11-10T12:00:00Z",
      eventType: "grabbed",
      downloadId: "SAB_2",
      sourceTitle: "Mayor.of.Kingstown.S03.1080p.AMZN.WEB-DL",
      episodeId: 300 + n,
      series: { title: "Mayor of Kingstown" },
      episode: { seasonNumber: 3, episodeNumber: n },
      data: { protocol: "1", indexer: "NZBgeek (Prowlarr)" },
    })),
    // A free download: Usenet didn't have it yet (it got it three days later).
    {
      date: "2026-11-11T12:00:00Z",
      eventType: "grabbed",
      downloadId: "HASH1",
      sourceTitle: "Tracker.S01E06.1080p",
      episodeId: 106,
      series: { title: "Tracker (2024)" },
      episode: { seasonNumber: 1, episodeNumber: 6 },
      data: { protocol: "2", indexer: "1337x (Prowlarr)" },
    },
    // Grabbed from Usenet but never imported (it failed), then from a free indexer.
    {
      date: "2026-11-13T12:00:00Z",
      eventType: "grabbed",
      downloadId: "HASH2",
      sourceTitle: "Tracker.S01E07.1080p.WEB",
      episodeId: 107,
      series: { title: "Tracker (2024)" },
      episode: { seasonNumber: 1, episodeNumber: 7 },
      data: { protocol: "2", indexer: "TPB (Prowlarr)" },
    },
    {
      date: "2026-11-12T12:00:00Z",
      eventType: "grabbed",
      downloadId: "SAB_3",
      sourceTitle: "Tracker.S01E07.1080p",
      episodeId: 107,
      series: { title: "Tracker (2024)" },
      episode: { seasonNumber: 1, episodeNumber: 7 },
      data: { protocol: "1", indexer: "NZBgeek" },
    },
  ];
  const imports = ["SAB_1", "SAB_2", "HASH1", "HASH2"].map((d) => ({
    downloadId: d,
    date: "2026-11-12T00:00:00Z",
    eventType: "downloadFolderImported",
  }));
  const radarrGrabs = [
    {
      date: "2026-10-01T12:00:00Z",
      eventType: "grabbed",
      downloadId: "SAB_9",
      sourceTitle: "Dune.Part.Two.2024.2160p.UHD.BluRay",
      movie: { title: "Dune: Part Two", year: 2024 },
      data: { protocol: "1", indexer: "NZBgeek" },
    },
  ];
  torrents.push(
    // On Usenet: S01E06 three days after the free download, S01E07 the day before its failed grab.
    {
      title: "Tracker S01E06 1080p WEB-DL",
      indexer: "NZBgeek",
      indexerId: 1,
      protocol: "usenet",
      publishDate: "2026-11-14T12:00:00Z",
    },
    {
      title: "Tracker S01E07 1080p WEB-DL",
      indexer: "NZBgeek",
      indexerId: 1,
      protocol: "usenet",
      publishDate: "2026-11-11T12:00:00Z",
    },
    {
      title: "Tracker S01E05 1080p WEB",
      indexer: "1337x",
      indexerId: 2,
      protocol: "torrent",
      publishDate: "2026-11-23T12:00:00Z",
      seeders: 30,
    },
    {
      title: "Dune Part Two 2024 2160p",
      indexer: "TPB",
      indexerId: 3,
      protocol: "torrent",
      publishDate: "2026-09-01T00:00:00Z",
      seeders: 300,
    },
  );
  const port: PaidPort = {
    services: async () => [
      { id: "son", name: "Sonarr", app: "sonarr" },
      { id: "rad", name: "Radarr", app: "radarr" },
      { id: "pro", name: "Prowlarr", app: "prowlarr" },
    ],
    read: async (id, p) => {
      const u = new URL(p, "http://x");
      if (id === "pro" && u.pathname === "/api/v1/indexer")
        return [
          { id: 1, name: "NZBgeek", protocol: "usenet", enable: true },
          { id: 2, name: "1337x", protocol: "torrent", enable: true },
          { id: 3, name: "TPB", protocol: "torrent", enable: true },
          { id: 4, name: "Paid tracker", protocol: "torrent", enable: true },
        ];
      if (id === "pro" && u.pathname === "/api/v1/search") {
        searches.push(
          `${u.searchParams.get("query")} [${u.searchParams.getAll("indexerIds").join(",")}]`,
        );
        const words = (u.searchParams.get("query") ?? "").toLowerCase().split(" ");
        const ids = u.searchParams.getAll("indexerIds").map(Number);
        return torrents.filter(
          (t) =>
            ids.includes(t.indexerId as number) &&
            words.every((w) => String(t.title).toLowerCase().includes(w)),
        );
      }
      if (u.pathname === "/api/v3/history") {
        const ev = u.searchParams.get("eventType");
        if (u.searchParams.get("page") !== "1") return { records: [] };
        if (id === "son") return { records: ev === "1" ? sonarrGrabs : imports };
        if (id === "rad")
          return {
            records:
              ev === "1" ? radarrGrabs : [{ downloadId: "SAB_9", date: "2026-10-02T00:00:00Z" }],
          };
      }
      throw new Error(`unexpected ${id} ${p}`);
    },
  };
  return port;
}

async function setup(searches: string[] = []) {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  let now = new Date("2026-12-09T12:00:00Z");
  const torrents: Record<string, unknown>[] = [];
  const svc = new PaidIndexers(handle.db, fakePort(searches, torrents), () => now);
  return { svc, searches, torrents, at: (iso: string) => (now = new Date(iso)) };
}

describe("PaidIndexers", () => {
  it("does nothing until started", async () => {
    const { svc, searches } = await setup();
    await svc.tick();
    expect(searches).toEqual([]);
    const v = await svc.view();
    expect(v.settings.on).toBe(false);
    expect(v.indexers.map((i) => `${i.name}${i.paid ? " (paid)" : ""}`)).toEqual([
      "NZBgeek (paid)",
      "1337x",
      "TPB",
      "Paid tracker",
    ]);
  });

  it("finds imported downloads from paid indexers and looks for each on the others, one per tick", async () => {
    const { svc, searches } = await setup();
    // The owner pays for a tracker too: it's marked paid, so it isn't searched as an "other".
    await svc.setSettings({ on: true, paid: [1, 4] });
    await svc.idle();
    for (let i = 0; i < 6; i++) await svc.tick();
    const v = await svc.view();
    expect(v.paid).toMatchObject({
      downloads: 3,
      checked: 3,
      otherFirst: 1,
      otherLater: 1,
      onlyHere: 1,
      medianLagDays: 22,
    });
    expect(v.free).toMatchObject({
      downloads: 2,
      checked: 2,
      otherFirst: 1,
      otherLater: 1,
      onlyHere: 0,
      paidFailed: 1,
      medianLagDays: 3,
    });
    expect(v.byIndexer).toEqual([
      expect.objectContaining({ name: "NZBgeek", id: 1, downloads: 3, onlyHere: 1 }),
    ]);
    expect(v.since).toBe("2026-10-01T12:00:00Z");
    const by = Object.fromEntries(v.downloads.map((g) => [g.title, g]));
    expect(by["Tracker S01E05"]).toMatchObject({
      side: "paid",
      verdict: "other-later",
      lagDays: 22,
      indexer: "NZBgeek",
    });
    expect(by["Dune: Part Two (2024)"]).toMatchObject({ verdict: "other-first", resolution: 2160 });
    // Free downloads, looked for on the paid side: Usenet was three days behind on one, and on
    // the other it had a copy that failed.
    expect(by["Tracker S01E06"]).toMatchObject({
      side: "free",
      verdict: "other-later",
      lagDays: 3,
      indexer: "1337x",
    });
    expect(by["Tracker S01E07"]).toMatchObject({
      side: "free",
      verdict: "other-first",
      paidFailed: true,
    });
    expect(by["Mayor of Kingstown season 3"]).toMatchObject({ verdict: "only-here" });
    expect(by["Mayor of Kingstown season 3"]!.nextCheckAt).toBeDefined();
    // Paid downloads were looked for on the free indexers, free ones on the paid; an episode
    // also looked for its season pack.
    expect(searches).toContain("tracker S01E05 [2,3]");
    expect(searches).toContain("tracker S01 [2,3]");
    expect(searches).toContain("mayor of kingstown S03 [2,3]");
    expect(searches).toContain("tracker S01E06 [1,4]");
  });

  it("catches a copy that lands elsewhere later, on the next look", async () => {
    const { svc, at, torrents, searches } = await setup();
    await svc.setSettings({ on: true });
    await svc.idle();
    for (let i = 0; i < 6; i++) await svc.tick();
    const mayor = (await svc.view()).downloads.find((g) => g.title.startsWith("Mayor"))!;
    expect(mayor.verdict).toBe("only-here");
    // A month old: looked at again in three days, not before.
    expect(mayor.nextCheckAt).toBe("2026-12-12T12:00:00.000Z");
    const before = searches.length;
    await svc.tick();
    expect(searches.length).toBe(before);
    torrents.push({
      title: "Mayor.of.Kingstown.S03.1080p.WEB",
      indexer: "1337x",
      indexerId: 2,
      protocol: "torrent",
      publishDate: "2026-12-11T00:00:00Z",
      seeders: 12,
    });
    at("2026-12-12T12:00:00Z");
    await svc.tick();
    const later = (await svc.view()).downloads.find((g) => g.title.startsWith("Mayor"))!;
    expect(later).toMatchObject({ verdict: "other-later", lagDays: 30.5, checks: 2 });
    expect(later.nextCheckAt).toBeUndefined();
  });

  it("a new start day reads everything again", async () => {
    const { svc } = await setup();
    await svc.setSettings({ on: true });
    await svc.idle();
    const v = await svc.setSettings({ since: "2026-11-05" });
    await svc.idle();
    expect(v.settings.since).toBe("2026-11-05");
    const after = await svc.view();
    expect(after.downloads.map((g) => g.title)).toEqual([
      "Tracker S01E07",
      "Tracker S01E06",
      "Mayor of Kingstown season 3",
    ]);
    await expect(svc.setSettings({ since: "last week" })).rejects.toThrow(/start day/);
  });

  it("with nothing marked, Usenet indexers are the paid ones; a yearly cost is kept per indexer", async () => {
    const { svc, searches } = await setup();
    await svc.setSettings({ on: true });
    await svc.idle();
    await svc.tick();
    expect(searches[0]).toMatch(/\[2,3,4\]$/);
    const v = await svc.setSettings({ yearlyCost: { "1": 60 } });
    expect(v.byIndexer[0]).toMatchObject({ name: "NZBgeek", yearlyCost: 60 });
    // A cost doesn't start everything over.
    expect(v.downloads.length).toBe(5);
    await expect(svc.setSettings({ yearlyCost: { "1": -5 } })).rejects.toThrow(/yearly cost/);
  });
});
