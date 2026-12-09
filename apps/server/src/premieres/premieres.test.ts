import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dateFromFile, titleFromFile } from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations } from "../db/client";
import { Premieres, barsCrop, scan, videoId } from "./premieres";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

async function setup() {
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
});
