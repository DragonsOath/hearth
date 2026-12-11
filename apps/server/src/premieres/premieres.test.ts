import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dateFromFile, titleFromFile } from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations } from "../db/client";
import { Premieres, barsCrop, scan, videoId, type PremieresDeps } from "./premieres";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

async function setup(extra: Partial<PremieresDeps> = {}) {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  const root = mkdtempSync(path.join(tmpdir(), "hearth-premieres-"));
  const videos = path.join(root, "videos");
  mkdirSync(path.join(videos, "2024", ".hidden"), { recursive: true });
  const premieres = new Premieres({
    db: handle.db,
    files: {
      absolute: async (_root: string, rel?: string) =>
        path.join(videos, ...(rel ?? "").split("/").filter(Boolean)),
    },
    dataDir: path.join(root, "data"),
    ...extra,
  });
  return { premieres, videos };
}

describe("Premieres (12-07)", () => {
  it("reads a title and a date from a file name", () => {
    expect(titleFromFile("2024-06-01 Sam & Alex wedding.mp4")).toBe("Sam & Alex wedding");
    expect(titleFromFile("championship_game.final.mov")).toBe("championship game final");
    expect(dateFromFile("2024-06-01 Sam & Alex wedding.mp4")).toBe("2024-06-01");
    expect(dateFromFile("VID_20231105_1830.mp4")).toBe("2023-11-05");
    expect(dateFromFile("holiday.mp4")).toBeUndefined();
    // A full-width colon (what a downloader puts in place of ":") reads as an ordinary one.
    expect(titleFromFile("Andy Anderson： a Short Skate Film.webm")).toBe(
      "Andy Anderson: a Short Skate Film",
    );
  });

  it("finds the black bars around a film's picture, and only clear ones", () => {
    const log = [
      "[Parsed_cropdetect_0] x1:0 x2:1919 y1:132 y2:947 w:1920 h:816 x:0 y:132 crop=1920:816:0:132",
      "[Parsed_cropdetect_0] crop=1920:816:0:132",
      "[Parsed_cropdetect_0] crop=1920:800:0:140",
    ].join("\n");
    expect(barsCrop(log)).toBe("crop=1920:816:0:132");
    expect(barsCrop("crop=1920:1080:0:0\ncrop=1920:1076:0:2")).toBeUndefined();
    expect(barsCrop("")).toBeUndefined();
  });

  it("finds videos in the folders, skipping hidden folders and other files", async () => {
    const { videos } = await setup();
    writeFileSync(path.join(videos, "2024", "game.mp4"), "x");
    writeFileSync(path.join(videos, "2024", ".hidden", "secret.mp4"), "x");
    writeFileSync(path.join(videos, "notes.txt"), "x");
    writeFileSync(path.join(videos, "Party.MOV"), "x");
    const found = await scan(videos, 4, 100);
    expect(found.map((f) => f.file)).toEqual(["2024/game.mp4", "Party.MOV"]);
  });

  it.skipIf(!hasFfmpeg)(
    "pulls stills, names a person from a face, and keeps the details",
    async () => {
      const { premieres, videos } = await setup();
      execFileSync(
        "ffmpeg",
        [
          "-y",
          "-f",
          "lavfi",
          "-i",
          "testsrc=duration=4:size=320x240:rate=10",
          "-pix_fmt",
          "yuv420p",
          path.join(videos, "2024-06-01 Game day.mp4"),
        ],
        { stdio: "ignore" },
      );
      const folder = await premieres.addFolder("vol-1", "", "Home videos");
      const view = await premieres.view();
      expect(view.ffmpeg).toBe(true);
      expect(view.videos).toHaveLength(1);
      const id = videoId(folder.id, "2024-06-01 Game day.mp4");
      expect(view.videos[0]!.id).toBe(id);

      const v = await premieres.video(id);
      expect(v.details).toMatchObject({
        title: "Game day",
        date: "2024-06-01",
        profile: "family",
        cast: [],
      });

      const frames = await premieres.frames(id);
      expect(frames.durationSec).toBeCloseTo(4, 0);
      expect(frames.frames.length).toBeGreaterThan(10);
      expect(existsSync(premieres.framePath(id, frames.frames[0]!.n))).toBe(true);

      const coach = await premieres.addPerson("Coach Dana", {
        videoId: id,
        frame: frames.frames[2]!.n,
        box: { x: 0.25, y: 0.2, w: 0.3, h: 0.4 },
      });
      expect(coach.photo).toBe(true);
      expect(existsSync(premieres.personPath(coach.id))).toBe(true);

      const saved = await premieres.saveDetails(id, {
        title: "Championship day",
        profile: "sports",
        cast: [
          { personId: coach.id, role: "Captain" },
          { personId: "nobody", role: "Player" },
        ],
        maker: "Coach Dana",
        posterFrame: 3,
      });
      // Only people in the people list stay in the cast.
      expect(saved.cast).toEqual([{ personId: coach.id, role: "Captain" }]);
      expect((await premieres.video(id)).details.title).toBe("Championship day");

      // Removing a person takes them out of every cast and deletes their photo.
      await premieres.removePerson(coach.id);
      expect((await premieres.video(id)).details.cast).toEqual([]);
      expect(existsSync(premieres.personPath(coach.id))).toBe(false);
    },
    60_000,
  );

  it("publishes one video's details, cast and poster to Jellyfin, matched by its file name", async () => {
    const calls: { method: string; path: string; body?: unknown }[] = [];
    const uploads: string[] = [];
    const item = {
      Id: "jf1",
      Name: "skate",
      Path: "/mnt/e/Personal Videos/skate film.mp4",
      Extra: "kept",
    };
    const { premieres, videos } = await setup({
      media: {
        servers: async () => [{ serviceId: "svc", server: "jellyfin", name: "Jellyfin" }],
        change: async (_id, _purpose, work) =>
          work(
            async <R>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown) => {
              calls.push({ method, path, body });
              if (path.startsWith("/Items?"))
                return { Items: [{ ...item, Path: "/other/skate.mp4" }, item] } as R;
              if (path === "/Users") return [{ Id: "u1", Policy: { IsAdministrator: true } }] as R;
              if (path.startsWith("/Users/u1/Items/"))
                return { ...item, People: [{ Name: "Andy Anderson", Id: "p9" }] } as R;
              return undefined as R;
            },
            async (path) => {
              uploads.push(path);
            },
          ),
      },
    });
    writeFileSync(path.join(videos, "skate film.mp4"), "x");
    const folder = await premieres.addFolder("root", "", "Personal Videos");
    const id = videoId(folder.id, "skate film.mp4");
    const andy = await premieres.addPerson("Andy Anderson");
    await premieres.saveDetails(id, {
      title: "Andy Anderson",
      tagline: "A short skate film",
      description: "Five minutes. One board.",
      date: "2024-06-01",
      profile: "sports",
      cast: [{ personId: andy.id, role: "Pro skater" }],
      maker: "Sam",
    });
    const r = await premieres.publish(id, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    const update = calls.find((c) => c.method === "POST" && c.path === "/Items/jf1");
    expect(update?.body).toMatchObject({
      Extra: "kept", // everything else on the item is sent back as it was
      Name: "Andy Anderson",
      Overview: "Five minutes. One board.",
      Taglines: ["A short skate film"],
      PremiereDate: "2024-06-01T00:00:00.000Z",
      ProductionYear: 2024,
      Genres: ["Sports"],
      LockData: true,
      People: [
        { Name: "Andy Anderson", Role: "Pro skater", Type: "Actor" },
        { Name: "Sam", Role: "Head coach", Type: "Director" },
      ],
    });
    // Only that item changes: no other POST, no DELETE.
    expect(calls.filter((c) => c.method !== "GET").map((c) => c.path)).toEqual(["/Items/jf1"]);
    expect(uploads).toEqual(["/Items/jf1/Images/Primary"]); // no stills pulled, no photos: just the poster
    expect(r).toMatchObject({ server: "Jellyfin", missed: [] });
    expect((await premieres.view()).videos[0]?.published?.server).toBe("Jellyfin");
  });

  it("publishes to Plex with Plex's own edit calls, picked from the servers Hearth watches", async () => {
    const calls: { method: string; path: string }[] = [];
    const uploads: string[] = [];
    const { premieres, videos } = await setup({
      media: {
        servers: async () => [
          { serviceId: "jf", server: "jellyfin", name: "Jellyfin" },
          { serviceId: "px", server: "plex", name: "Plex" },
        ],
        change: async () => {
          throw new Error("not Jellyfin");
        },
        plexChange: async (_id, _purpose, work) =>
          work(
            async <R>(method: "GET" | "PUT" | "POST", path: string) => {
              calls.push({ method, path });
              // As Plex answers with Accept: application/json.
              if (path === "/library/sections")
                return {
                  MediaContainer: {
                    Directory: [
                      { key: "2", type: "show" },
                      { key: "7", type: "movie" },
                    ],
                  },
                } as R;
              if (path.startsWith("/library/sections/7/all?type=1&X-Plex-Container-Start=0"))
                return {
                  MediaContainer: {
                    Metadata: [
                      { ratingKey: "40", Media: [{ Part: [{ file: "/data/other.mp4" }] }] },
                      {
                        ratingKey: "41",
                        type: "movie",
                        Media: [{ Part: [{ file: "/data/home/skate film.mp4" }] }],
                      },
                    ],
                  },
                } as R;
              if (path === "/library/metadata/41")
                return {
                  MediaContainer: {
                    Metadata: [
                      {
                        ratingKey: "41",
                        Genre: [{ tag: "Home Video" }],
                        Role: [{ tag: "Andy Anderson" }, { tag: "Old Name" }],
                      },
                    ],
                  },
                } as R;
              return {} as R;
            },
            async (path) => {
              uploads.push(path);
            },
          ),
      },
    });
    expect((await premieres.targets()).map((t) => t.server)).toEqual(["jellyfin", "plex"]);
    writeFileSync(path.join(videos, "skate film.mp4"), "x");
    const folder = await premieres.addFolder("root", "", "Personal Videos");
    const id = videoId(folder.id, "skate film.mp4");
    const andy = await premieres.addPerson("Andy Anderson");
    await premieres.saveDetails(id, {
      title: "Andy Anderson",
      tagline: "A short skate film",
      description: "Five minutes. One board.",
      date: "2024-06-01",
      profile: "sports",
      cast: [{ personId: andy.id, role: "Pro skater" }],
      maker: "Sam",
    });
    const r = await premieres.publish(id, Buffer.from([0xff, 0xd8, 0xff, 0xe0]), {
      serviceId: "px",
    });
    const edits = calls.filter((c) => c.method !== "GET").map((c) => new URL(c.path, "http://p"));
    // Only that one item: the old tags come off, then the fields and tags go on, all locked.
    expect(edits.map((u) => u.pathname)).toEqual([
      "/library/sections/7/all",
      "/library/sections/7/all",
    ]);
    const [drop, set] = edits.map((u) => u.searchParams);
    expect(drop!.get("id")).toBe("41");
    expect(drop!.get("genre[].tag.tag-")).toBe("Home%20Video");
    expect(drop!.get("actor[].tag.tag-")).toBe("Old%20Name");
    expect(Object.fromEntries(set!)).toMatchObject({
      type: "1",
      id: "41",
      "title.value": "Andy Anderson",
      "title.locked": "1",
      "summary.value": "Five minutes. One board.",
      "tagline.value": "A short skate film",
      "originallyAvailableAt.value": "2024-06-01",
      "year.value": "2024",
      "genre[0].tag.tag": "Sports",
      "actor[0].tag.tag": "Andy Anderson",
      "director[0].tag.tag": "Sam",
      "actor.locked": "1",
    });
    expect(uploads).toEqual(["/library/metadata/41/posters"]);
    expect(r).toMatchObject({ server: "Plex", missed: [] });
    expect(r.sent.join(" ")).toMatch(/names only/);
    expect((await premieres.view()).videos[0]?.published?.server).toBe("Plex");
  });

  it("says plainly when there's no Jellyfin, or the video isn't in it yet", async () => {
    const none = await setup({
      media: { servers: async () => [], change: async () => undefined as never },
    });
    writeFileSync(path.join(none.videos, "a.mp4"), "x");
    const f = await none.premieres.addFolder("root", "", "V");
    await expect(
      none.premieres.publish(videoId(f.id, "a.mp4"), Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
    ).rejects.toThrow(/isn't connected to Plex or Jellyfin/);
    const missing = await setup({
      media: {
        servers: async () => [{ serviceId: "s", server: "jellyfin", name: "Jellyfin" }],
        change: async (_i, _p, work) =>
          work(
            async <R>() => ({ Items: [] }) as R,
            async () => undefined,
          ),
      },
    });
    writeFileSync(path.join(missing.videos, "a.mp4"), "x");
    const g = await missing.premieres.addFolder("root", "", "V");
    await expect(
      missing.premieres.publish(videoId(g.id, "a.mp4"), Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
    ).rejects.toThrow(/doesn't have "a.mp4" yet/);
  });
});
