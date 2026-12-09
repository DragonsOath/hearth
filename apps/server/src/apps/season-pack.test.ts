import { describe, expect, it } from "vitest";
import {
  grabSeasonPacks,
  packSeason,
  pickPack,
  seasonPackChange,
  seasonPackParams,
  type PackCall,
} from "./season-pack";

/** A scripted Sonarr: the show turns up on the second look; season 1 has a pack it takes. */
function sonarr(
  opts: { arrivesAfter?: number; queued?: { id: number; title: string; season: number }[] } = {},
) {
  let looks = 0;
  const grabbed: string[] = [];
  const queue: { id: number; title: string; episode?: { seasonNumber: number } }[] = (
    opts.queued ?? []
  ).map((q) => ({
    id: q.id,
    title: q.title,
    episode: { seasonNumber: q.season },
  }));
  const cancelled: number[] = [];
  const releases: Record<number, unknown[]> = {
    1: [
      { guid: "ep", indexerId: 1, title: "Ghosts.S01E01.1080p", approved: true, fullSeason: false },
      {
        guid: "pack1",
        indexerId: 1,
        title: "Ghosts.S01.1080p",
        approved: true,
        fullSeason: true,
        size: 20e9,
      },
    ],
    // Season 2's pack breaks a rule (over the cap): turned down, so no pack.
    2: [
      {
        guid: "pack2",
        indexerId: 1,
        title: "Ghosts.S02.2160p",
        approved: false,
        fullSeason: true,
        rejections: ["Too big"],
      },
    ],
    3: [],
  };
  const call: PackCall = async (method, path, body) => {
    const ok = <T>(data: T) => ({ ok: true, status: 200, data: data as never });
    if (path === "/api/v3/series") {
      looks++;
      return ok(
        looks > (opts.arrivesAfter ?? 1)
          ? [
              {
                id: 7,
                tmdbId: 100,
                title: "Ghosts",
                seasons: [
                  { seasonNumber: 0 },
                  { seasonNumber: 1 },
                  { seasonNumber: 2 },
                  { seasonNumber: 3, monitored: false },
                ],
              },
            ]
          : [],
      );
    }
    const m = /seasonNumber=(\d+)/.exec(path);
    if (method === "GET" && path.startsWith("/api/v3/release?") && m)
      return ok(releases[Number(m[1])]);
    if (method === "POST" && path === "/api/v3/release") {
      const r = Object.values(releases)
        .flat()
        .find((x) => (x as { guid: string }).guid === (body as { guid: string }).guid) as {
        title: string;
      };
      grabbed.push(r.title);
      queue.push({ id: 900 + queue.length, title: r.title });
      return ok({});
    }
    if (method === "DELETE" && path.startsWith("/api/v3/queue/bulk")) {
      const ids = (body as { ids: number[] }).ids;
      cancelled.push(...ids);
      for (const id of ids)
        queue.splice(
          queue.findIndex((q) => q.id === id),
          1,
        );
      return ok({});
    }
    if (path.startsWith("/api/v3/queue")) return ok({ records: queue });
    return { ok: false, status: 404, data: undefined as never };
  };
  return { call, grabbed, cancelled, releases };
}
const wait = async () => {};

describe("a season pack for one request", () => {
  it("waits for the show, grabs only a pack Sonarr would take, leaves the rest to episodes", async () => {
    const s = sonarr({ arrivesAfter: 2 });
    const out = await grabSeasonPacks(s.call, { tmdbId: 100, title: "Ghosts" }, wait);
    expect(s.grabbed).toEqual(["Ghosts.S01.1080p"]);
    expect(out.ok).toBe(true);
    expect(out.result).toContain("Downloading 1 season pack.");
    expect(out.result).toContain("Season 1: Ghosts.S01.1080p (18.63 GB)");
    expect(out.result).toContain(
      "Season 2: no pack fits your quality and size rules; episode by episode.",
    );
    // Specials and unmonitored seasons are not tried.
    expect(out.result).not.toContain("Season 0");
    expect(out.result).not.toContain("Season 3");
  });

  it("only the seasons asked for; a show that never arrives downloads nothing", async () => {
    const s = sonarr();
    const out = await grabSeasonPacks(s.call, { tmdbId: 100, title: "Ghosts", seasons: [2] }, wait);
    expect(s.grabbed).toEqual([]);
    expect(out.result).toContain("No season pack downloaded.");
    const never = sonarr({ arrivesAfter: 99 });
    const none = await grabSeasonPacks(never.call, { tmdbId: 100, title: "Ghosts" }, wait, 3);
    expect(never.grabbed).toEqual([]);
    expect(none.result).toContain("has not reached Sonarr yet");
  });

  it("checks its params and says what it will do in the plan", () => {
    expect(seasonPackParams({})).toBe("Say which show (params.tmdbId).");
    expect(seasonPackParams({ tmdbId: 5, seasons: "0" })).toContain("season numbers");
    expect(seasonPackParams({ tmdbId: 5, title: "X", seasons: "1,2,2" })).toEqual({
      tmdbId: 5,
      title: "X",
      seasons: [1, 2],
    });
    const c = seasonPackChange("Sonarr", { tmdbId: 5, title: "X", seasons: [1, 2] });
    expect(c.summary).toBe("Try a season pack for X in Sonarr");
    expect(c.settings[0]!.name).toBe("Seasons 1, 2");
    expect(c.settings[0]!.after).toContain("else episode by episode");
  });

  it("puts the pack first: the season's queued single episodes are cancelled for it (12-08)", async () => {
    const s = sonarr({
      queued: [
        { id: 1, title: "Ghosts.S01E01.1080p.WEB-DL", season: 1 },
        { id: 2, title: "Ghosts.S01E02.1080p.WEB-DL", season: 1 },
        { id: 3, title: "Ghosts.S02E01.1080p.WEB-DL", season: 2 }, // another season: left alone
      ],
    });
    // Sonarr turned the pack down only because the season is already queued.
    s.releases[1] = [
      {
        guid: "pack1",
        indexerId: 1,
        title: "Ghosts.S01.1080p.x265",
        approved: false,
        fullSeason: true,
        size: 7e9,
        rejections: ["Release in queue already meets cutoff: WEBDL-1080p v1"],
      },
    ];
    const out = await grabSeasonPacks(s.call, { tmdbId: 100, title: "Ghosts", seasons: [1] }, wait);
    expect(s.cancelled).toEqual([1, 2]);
    expect(s.grabbed).toEqual(["Ghosts.S01.1080p.x265"]);
    expect(out.result).toContain("in place of 2 queued episodes");
  });

  it("picks a fitting pack for that season, never one its rules refuse", () => {
    const base = { indexerId: 1, approved: false, rejections: [] as string[] };
    const pick = pickPack(
      [
        { ...base, guid: "a", title: "Show.S02.1080p", fullSeason: true, approved: true }, // wrong season
        {
          ...base,
          guid: "b",
          title: "Show.S01.2160p",
          fullSeason: true,
          rejections: ["WEBDL-2160p is not wanted in profile"],
        },
        {
          ...base,
          guid: "c",
          title: "Show.S01.1080p.big",
          fullSeason: true,
          approved: true,
          sizeGB: 20,
          resolution: "1080p",
          protocol: "usenet",
        },
        {
          ...base,
          guid: "d",
          title: "Show.S01.1080p.x265",
          fullSeason: true,
          approved: true,
          sizeGB: 7,
          resolution: "1080p",
          protocol: "torrent",
          seeders: 40,
        },
        {
          ...base,
          guid: "e",
          title: "Show.S01.1080p.dead",
          fullSeason: true,
          approved: true,
          sizeGB: 5,
          resolution: "1080p",
          protocol: "torrent",
          seeders: 0,
        },
        { ...base, guid: "f", title: "Show.S01E01.1080p", approved: true, sizeGB: 1 },
      ],
      1,
    );
    expect(pick?.guid).toBe("d"); // fits, can download, the smaller of the two 1080p packs
    expect(packSeason("Tracker (2024) Season 1 S01 (1080p")).toBe(1);
    expect(packSeason("Tracker.S04E05.1080p")).toBeUndefined();
    expect(packSeason("Tracker.2024.S03E01E02.1080p")).toBeUndefined();
  });
});
