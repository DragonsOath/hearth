import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dateFromFile, titleFromFile } from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations } from "../db/client";
import {
  Premieres,
  barsCrop,
  clock,
  listenAt,
  parsePoster,
  parseWatch,
  scan,
  videoId,
  type PremieresDeps,
  type VideoForEmber,
} from "./premieres";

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
    "makes a 10-second teaser: three quick moments, then the poster",
    async () => {
      const { premieres, videos } = await setup();
      const make = (args: string[]) => execFileSync("ffmpeg", ["-y", ...args], { stdio: "ignore" });
      make([
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=60:size=320x240:rate=15",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=330:duration=60",
        "-pix_fmt",
        "yuv420p",
        "-shortest",
        path.join(videos, "teaser.mp4"),
      ]);
      const posterFile = path.join(videos, "..", "poster.jpg");
      make(["-f", "lavfi", "-i", "color=c=orange:size=400x600", "-frames:v", "1", posterFile]);
      const folder = await premieres.addFolder("root", "", "V");
      const id = videoId(folder.id, "teaser.mp4");
      await premieres.makeTrailer(id, readFileSync(posterFile), {
        lengthSec: 10,
        voice: false,
        lines: [],
      });
      let t = await premieres.trailer(id);
      for (let i = 0; i < 240 && t.state === "making"; i++) {
        await new Promise((r) => setTimeout(r, 500));
        t = await premieres.trailer(id);
      }
      expect(t.state).toBe("ready");
      const length = Number(
        execFileSync("ffprobe", [
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-of",
          "default=nw=1:nk=1",
          premieres.trailerPath(id),
        ]).toString(),
      );
      expect(length).toBeGreaterThan(8.5);
      expect(length).toBeLessThan(12);
    },
    150_000,
  );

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
    // Only that item and its own people change (kept private): no other POST, no DELETE.
    expect(calls.filter((c) => c.method !== "GET").map((c) => c.path)).toEqual([
      "/Items/jf1",
      "/Items/p9",
    ]);
    expect(calls.find((c) => c.path === "/Items/p9")?.body).toMatchObject({
      Overview: "",
      ProviderIds: {},
      LockData: true,
    });
    expect(uploads).toEqual(["/Items/jf1/Images/Primary"]); // no stills pulled, no photos: just the poster
    expect(r).toMatchObject({ server: "Jellyfin", missed: [] });
    expect((await premieres.view()).videos[0]?.published?.server).toBe("Jellyfin");
  });

  it("keeps the people private: what Jellyfin looked up online for a name is cleared", async () => {
    const calls: { method: string; path: string; body?: unknown }[] = [];
    const item = { Id: "jf1", Name: "trip", Path: "/v/Trip/trip.mp4" };
    const { premieres, videos } = await setup({
      media: {
        servers: async () => [{ serviceId: "svc", server: "jellyfin", name: "Jellyfin" }],
        change: async (_id, _purpose, work) =>
          work(
            async <R>(method: "GET" | "POST" | "DELETE", p: string, body?: unknown) => {
              calls.push({ method, path: p, body });
              if (p.startsWith("/Items?")) return { Items: [item] } as R;
              if (p === "/Users") return [{ Id: "u1", Policy: { IsAdministrator: true } }] as R;
              // Jellyfin matched "Jon" to a famous actor online.
              if (p === "/Users/u1/Items/p1")
                return {
                  Id: "p1",
                  Name: "Jon",
                  Overview: "Jonathan Edward Bernthal is an American actor.",
                  PremiereDate: "1976-09-20T00:00:00Z",
                  ProviderIds: { Tmdb: "19498", Imdb: "nm1256532" },
                } as R;
              if (p.startsWith("/Users/u1/Items/"))
                return { ...item, People: [{ Name: "Jon", Id: "p1" }] } as R;
              return undefined as R;
            },
            async () => undefined,
          ),
      },
    });
    mkdirSync(path.join(videos, "Trip"));
    writeFileSync(path.join(videos, "Trip", "trip.mp4"), "x");
    const folder = await premieres.addFolder("root", "", "V");
    const id = videoId(folder.id, "Trip/trip.mp4");
    const jon = await premieres.addPerson("Jon");
    await premieres.saveDetails(id, {
      title: "Trip",
      profile: "family",
      cast: [{ personId: jon.id, role: "The Instigator" }],
    });
    await premieres.publish(id, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    const cleared = calls.find((c) => c.method === "POST" && c.path === "/Items/p1");
    expect(cleared?.body).toMatchObject({
      Name: "Jon",
      Overview: "",
      PremiereDate: null,
      ProviderIds: {},
      LockData: true,
    });
    // No photo in Studio and the picture was the stranger's: it goes.
    expect(calls.some((c) => c.method === "DELETE" && c.path === "/Items/p1/Images/Primary")).toBe(
      true,
    );
  });

  it("keeps everything when a video is moved into its own folder, and skips its trailer", async () => {
    const { premieres, videos } = await setup();
    writeFileSync(path.join(videos, "Kaboom.mp4"), "x");
    const folder = await premieres.addFolder("root", "", "V");
    const before = videoId(folder.id, "Kaboom.mp4");
    await premieres.saveDetails(before, {
      title: "Lights, Camera, Kaboom",
      profile: "family",
      cast: [],
    });
    // The owner moves it into its own folder, with its trailer beside it.
    mkdirSync(path.join(videos, "Kaboom"));
    renameSync(path.join(videos, "Kaboom.mp4"), path.join(videos, "Kaboom", "Kaboom.mp4"));
    writeFileSync(path.join(videos, "Kaboom", "Kaboom-trailer.mp4"), "x");
    const view = await premieres.view();
    expect(view.videos.map((v) => v.file)).toEqual(["Kaboom/Kaboom.mp4"]);
    expect(view.videos[0]?.details?.title).toBe("Lights, Camera, Kaboom");
    expect(view.videos[0]?.id).toBe(videoId(folder.id, "Kaboom/Kaboom.mp4"));
  });

  it("sends the Filmed by photo to Jellyfin like the cast's", async () => {
    const uploads: string[] = [];
    const item = { Id: "jf1", Name: "trip", Path: "/v/trip.mp4" };
    const { premieres, videos } = await setup({
      media: {
        servers: async () => [{ serviceId: "svc", server: "jellyfin", name: "Jellyfin" }],
        change: async (_id, _purpose, work) =>
          work(
            async <R>(_method: "GET" | "POST" | "DELETE", p: string) => {
              if (p.startsWith("/Items?")) return { Items: [item] } as R;
              if (p === "/Users") return [{ Id: "u1", Policy: { IsAdministrator: true } }] as R;
              if (p.startsWith("/Users/u1/Items/"))
                return { ...item, People: [{ Name: "Dragon's Vault Productions", Id: "p7" }] } as R;
              return undefined as R;
            },
            async (p) => {
              uploads.push(p);
            },
          ),
      },
    });
    writeFileSync(path.join(videos, "trip.mp4"), "x");
    const folder = await premieres.addFolder("root", "", "V");
    const id = videoId(folder.id, "trip.mp4");
    const maker = await premieres.addPerson("Dragon's Vault Productions");
    await premieres.setPhoto(maker.id, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]));
    await premieres.saveDetails(id, {
      title: "Trip",
      profile: "family",
      cast: [],
      maker: "dragon's vault productions",
    });
    const r = await premieres.publish(id, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    expect(uploads).toEqual(["/Items/jf1/Images/Primary", "/Items/p7/Images/Primary"]);
    expect(r.sent).toContain("1 cast photo");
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

  it("reads Ember's suggestions after watching, leniently, and refuses an answer with none", () => {
    const got = parseWatch(
      'Here you go:\n{"saw": "A family at a long table.", "titles": ["“The Long Table”", "Sunday", "", "A", "B"], "taglines": ["Three generations — one table"], "stories": ["One", "Two", "Three"]}',
    );
    expect(got).toEqual({
      saw: "A family at a long table.",
      titles: ["The Long Table", "Sunday", "A"],
      taglines: ["Three generations, one table"],
      stories: ["One", "Two"],
    });
    expect(() => parseWatch("I couldn't see it.")).toThrow(/form Studio can use/);
    expect(clock(65)).toBe("1:05");
    expect(clock(3750)).toBe("1:02:30");
    // A short video is heard whole; a long one in six stretches spread through it.
    expect(listenAt(100)).toEqual([0, 40, 80]);
    const long = listenAt(3600);
    expect(long).toHaveLength(6);
    expect(long[0]).toBe(280);
    expect(long[5]).toBe(3280);
    // Her poster design: anything Studio can't draw falls back to something it can.
    expect(
      parsePoster({
        atSec: 21.6,
        layout: "hero",
        font: "Comic Sans",
        grade: "vivid",
        texture: "halftone",
        titleAt: "bottom",
        colors: { bg: "#112233", accent: "red", text: "#FFEEDD" },
        focus: { x: 1.4, y: 0.3 },
        idea: "Kaboom — but make it cute",
      }),
    ).toEqual({
      atSec: 22,
      layout: "hero",
      font: "Anton",
      grade: "vivid",
      texture: "halftone",
      titleAt: "bottom",
      colors: { bg: "#112233", accent: "#e0782a", text: "#ffeedd" },
      focus: { x: 1, y: 0.3 },
      idea: "Kaboom, but make it cute",
    });
    expect(parsePoster("nope")).toBeUndefined();
  });

  it("watches a video: stills from start to end and what was heard, then keeps what she saw", async () => {
    let shown: VideoForEmber | undefined;
    let system = "";
    const heard: number[] = [];
    const { premieres, videos } = await setup({
      // ffprobe says 90 seconds; ffmpeg writes a still or a stretch of sound where asked.
      run: async (bin, args) => {
        if (bin === "ffprobe") return args.includes("-version") ? "ok" : "90";
        if (args.includes("-version")) return "ok";
        const out = args[args.length - 1]!;
        if (out === "-") return ""; // the black-bars check writes nothing
        if (args.includes("-frames:v"))
          writeFileSync(out, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]));
        else if (args.includes("s16le")) writeFileSync(out, Buffer.alloc(32_000));
        return "";
      },
      hear: async (pcm) => {
        heard.push(pcm.length);
        return heard.length === 1 ? "Happy birthday, Grandma" : "";
      },
      ask: async (sys, _prompt, video) => {
        system = sys;
        shown = video;
        return JSON.stringify({
          saw: "A birthday dinner; everyone sings to Grandma.",
          titles: ["Ninety Candles"],
          taglines: ["She asked for no fuss. She didn't get it."],
          stories: ["A", "B"],
          poster: { atSec: 40, layout: "framed", font: "Playfair Display", idea: "Candlelight" },
        });
      },
    });
    writeFileSync(path.join(videos, "bday.mp4"), "x");
    const f = await premieres.addFolder("root", "", "V");
    const id = videoId(f.id, "bday.mp4");
    const r = await premieres.watch(id, "short", { title: "", profile: "family", cast: [] });
    expect(r).toMatchObject({ titles: ["Ninety Candles"], heard: true, stories: ["A", "B"] });
    expect(system).toMatch(/First call watch_video once/);
    expect(shown?.stills).toHaveLength(12);
    expect(shown?.stills[0]?.atSec).toBe(4);
    expect(shown?.about).toMatch(/1:30 long/);
    expect(shown?.about).toMatch(/\[0:00\] Happy birthday, Grandma/);
    expect(heard).toHaveLength(3);
    // Kept, so the story's redrafts use what she saw.
    expect((await premieres.watched(id))?.saw).toMatch(/birthday dinner/);
    expect((await premieres.watched(id))?.poster).toMatchObject({
      atSec: 40,
      layout: "framed",
      font: "Playfair Display",
      idea: "Candlelight",
    });
    let storyPrompt = "";
    (premieres as unknown as { deps: PremieresDeps }).deps.ask = async (_s, p) => {
      storyPrompt = p;
      return "One\n---\nTwo";
    };
    await premieres.story(id, "short", { title: "Ninety Candles", profile: "family", cast: [] });
    expect(storyPrompt).toMatch(/Ember watched it\): A birthday dinner/);
  });

  it("watches without listening when Hearth's voice can't hear, and says why", async () => {
    const { premieres, videos } = await setup({
      run: async (bin, args) => {
        if (bin === "ffprobe") return args.includes("-version") ? "ok" : "20";
        if (args.includes("-version")) return "ok";
        const out = args[args.length - 1]!;
        if (out === "-") return ""; // the black-bars check writes nothing
        writeFileSync(
          out,
          args.includes("-frames:v") ? Buffer.from([0xff, 0xd8]) : Buffer.alloc(32_000),
        );
        return "";
      },
      hear: async () => {
        throw new Error("Voice is not set up yet: Settings > Ember > Voice.");
      },
      ask: async () =>
        '{"saw":"A dog on a beach.","titles":["Good Boy"],"taglines":[],"stories":[]}',
    });
    writeFileSync(path.join(videos, "dog.mp4"), "x");
    const f = await premieres.addFolder("root", "", "V");
    const r = await premieres.watch(videoId(f.id, "dog.mp4"), "short", {
      title: "",
      profile: "family",
      cast: [],
    });
    expect(r.heard).toBe(false);
    expect(r.listenNote).toMatch(/couldn't listen: Voice is not set up/);
    // Without an AI, it says so plainly.
    const none = await setup();
    writeFileSync(path.join(none.videos, "dog.mp4"), "x");
    const g = await none.premieres.addFolder("root", "", "V");
    await expect(
      none.premieres.watch(videoId(g.id, "dog.mp4"), "short", {
        title: "",
        profile: "family",
        cast: [],
      }),
    ).rejects.toThrow(/needs an AI connected/);
  });
});
