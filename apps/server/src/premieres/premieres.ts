import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  POSTER_STYLE_IDS,
  PREMIERE_VIDEO_EXTENSIONS,
  dateFromFile,
  premiereProfile,
  titleFromFile,
  type PremiereCredit,
  type PremiereDetails,
  type PremiereFolder,
  type PremiereFrames,
  type PremierePerson,
  type PremiereVideo,
  type PremieresView,
} from "@dragon-control/core";
import { ForbiddenAuthError } from "../auth/service";
import type { Database } from "../db/client";
import { ConflictError, NotFoundError } from "../store/errors";
import { inside, type FileManager } from "../storage/files";
import { getSetting, setSetting } from "../store/settings";

/**
 * Premieres (12-07, the owner): personal videos presented like films. The owner adds folders of
 * their own videos, picks one, and builds its premiere: frames to choose a poster from, the
 * details, and the people in it, named once from a face cropped out of a frame and offered in
 * every video after. Videos are only read (ffmpeg pulls stills); nothing in the folders changes.
 * Stills and faces are kept in Hearth's data folder, under premieres/.
 */

export interface PremieresStore {
  folders: PremiereFolder[];
  people: PremierePerson[];
  videos: Record<string, PremiereDetails>;
  /** When each video was last published, and where. */
  published?: Record<string, { at: string; server: string }>;
}

const EMPTY: PremieresStore = { folders: [], people: [], videos: {} };
/** Stills pulled from each video, spread evenly from start to end. */
export const FRAME_COUNT = 16;
/** How deep a folder is searched for videos. */
const DEPTH = 4;
const MAX_VIDEOS = 2000;

/** Runs a tool and returns what it printed (stdout, or stderr when asked: ffmpeg's filters log there). */
type Run = (
  bin: string,
  args: string[],
  timeoutMs: number,
  opts?: { stderr?: boolean },
) => Promise<string>;
const run: Run = (bin, args, timeoutMs, opts) =>
  new Promise((resolve, reject) =>
    execFile(
      bin,
      args,
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) =>
        err ? reject(err) : resolve(String(opts?.stderr ? stderr : stdout)),
    ),
  );

/**
 * Models that run in the browser on this device, downloaded once on first use (pinned versions,
 * checked by size) and kept in Hearth's data folder. All under permissive licenses.
 */
export const MODELS = {
  // Lifts the person out of a still for the poster designs (MediaPipe, Apache 2.0).
  cutout: {
    file: "person-cutout.tflite",
    url: "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/1/selfie_multiclass_256x256.tflite",
    bytes: 16_371_837,
  },
  // Finds faces in a still (MediaPipe BlazeFace, Apache 2.0).
  faces: {
    file: "face-finder.tflite",
    url: "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
    bytes: 229_746,
  },
  // Tells faces apart, so the same person is grouped and recognized later (OpenCV SFace, Apache 2.0).
  faceprint: {
    file: "face-print.onnx",
    url: "https://github.com/opencv/opencv_zoo/raw/ba91a3b91d00d76e86540d4013f944bd6b514e39/models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
    bytes: 38_696_353,
  },
} as const;
export type ModelName = keyof typeof MODELS;

/** Stills pulled for finding people: one every few seconds, at most this many. */
const SCAN_MAX = 240;

/**
 * The picture area inside black bars (a film cropped to a wide screen), from ffmpeg's cropdetect,
 * so stills and posters show the picture, not the bars. Undefined when there are no bars.
 */
export function barsCrop(log: string): string | undefined {
  const counts = new Map<string, number>();
  for (const m of log.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g))
    counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!best) return undefined;
  const [, w, h, x, y] = /crop=(\d+):(\d+):(\d+):(\d+)/.exec(best)!.map(Number);
  // Only clear bars (8 pixels or more each side); never a slice of a dark picture.
  if ((x! < 8 && y! < 8) || w! < 64 || h! < 64) return undefined;
  return best;
}

export interface PremieresDeps {
  db: Database;
  files: Pick<FileManager, "absolute">;
  /** Where stills and faces are kept. */
  dataDir: string;
  /** Tests: a stand-in for running ffmpeg and ffprobe. */
  run?: Run;
  /** Ember, for drafting a story; absent when no AI is connected. */
  ask?: (system: string, prompt: string) => Promise<string>;
  /** The media servers Hearth watches, for publishing a premiere (Jellyfin and Emby). */
  media?: {
    servers: () => Promise<{ serviceId: string; server: string; name: string }[]>;
    change: <T>(
      serviceId: string,
      purpose: string,
      work: (
        call: <R>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown) => Promise<R>,
        upload: (path: string, jpeg: Buffer) => Promise<void>,
      ) => Promise<T>,
    ) => Promise<T>;
  };
}

/** A Jellyfin item, the parts publishing reads and changes (the rest is sent back as it was). */
interface JfItem {
  Id: string;
  Name?: string;
  Path?: string;
  People?: { Name: string; Id?: string; Role?: string; Type?: string }[];
  [k: string]: unknown;
}

export interface PublishResult {
  server: string;
  /** What was sent, in plain words. */
  sent: string[];
  /** Anything that didn't go (a picture refused), so nothing is claimed that didn't happen. */
  missed: string[];
}

/** How Ember writes a video's story. */
export const STORY_VOICES = ["short", "trailer", "personal"] as const;
export type StoryVoice = (typeof STORY_VOICES)[number];
const VOICE_WORDS: Record<StoryVoice, string> = {
  short: "Short and plain: two or three sentences that say what it is and who is in it.",
  trailer:
    "Like a movie trailer's voice: punchy, a little dramatic, present tense, two to four short sentences.",
  personal:
    "Warm and personal, the way a family member would describe it to someone who wasn't there: two to four sentences.",
};

const STORY_SYSTEM = `You write the short description shown on a personal video's page in a media library (Plex, Jellyfin, Emby), the way a streaming service describes a film. You are given only the facts the owner entered. Rules:
- Use only those facts. Never invent places, dates, events, results, relationships, ages or anything that happens in the video. If a fact isn't given, leave it out; a short honest description is better than a rich made-up one.
- Name the people given, with their role when it reads naturally.
- No hashtags, no emoji, no quotation marks around the whole thing, no em dashes.
- Reply with exactly two different versions, separated by a line holding only ---, and nothing else.`;

export const videoId = (folderId: string, file: string) =>
  createHash("sha1").update(`${folderId}\n${file}`).digest("hex").slice(0, 16);

export class Premieres {
  private readonly run: Run;
  private ffmpegKnown: boolean | undefined;
  /** One frame job per video at a time. */
  private readonly framing = new Map<string, Promise<PremiereFrames>>();
  private readonly scanning = new Map<string, Promise<PremiereFrames>>();
  private readonly fetching = new Map<string, Promise<string>>();

  constructor(private readonly deps: PremieresDeps) {
    this.run = deps.run ?? run;
  }

  private dir(...parts: string[]) {
    return path.join(this.deps.dataDir, "premieres", ...parts);
  }

  async store(): Promise<PremieresStore> {
    const s = await getSetting(this.deps.db, "premieres");
    return { ...EMPTY, ...(s ?? {}) };
  }

  private async save(next: PremieresStore) {
    await setSetting(this.deps.db, "premieres", next);
  }

  async ffmpeg(): Promise<boolean> {
    if (this.ffmpegKnown !== undefined) return this.ffmpegKnown;
    try {
      await this.run("ffmpeg", ["-version"], 10_000);
      await this.run("ffprobe", ["-version"], 10_000);
      this.ffmpegKnown = true;
    } catch {
      this.ffmpegKnown = false;
    }
    return this.ffmpegKnown;
  }

  /** Every video in the folders, with what was set for it. */
  async view(): Promise<PremieresView> {
    const s = await this.store();
    const videos: PremiereVideo[] = [];
    for (const f of s.folders) {
      let base: string;
      try {
        base = await this.deps.files.absolute(f.rootId, f.path);
      } catch {
        continue;
      }
      for (const v of await scan(base, DEPTH, MAX_VIDEOS - videos.length)) {
        const id = videoId(f.id, v.file);
        const details = s.videos[id];
        videos.push({
          id,
          folderId: f.id,
          file: v.file,
          name: v.name,
          sizeBytes: v.sizeBytes,
          ...(details ? { details } : {}),
          ...(s.published?.[id] ? { published: s.published[id] } : {}),
        });
      }
    }
    return { folders: s.folders, videos, people: s.people, ffmpeg: await this.ffmpeg() };
  }

  async addFolder(rootId: string, folderPath: string, name: string): Promise<PremiereFolder> {
    const abs = await this.deps.files.absolute(rootId, folderPath);
    const st = await stat(abs).catch(() => undefined);
    if (!st?.isDirectory()) throw new NotFoundError("That folder isn't there any more.");
    const s = await this.store();
    const same = s.folders.find((f) => f.rootId === rootId && f.path === folderPath);
    if (same) return same;
    const folder: PremiereFolder = { id: randomUUID().slice(0, 8), rootId, path: folderPath, name };
    await this.save({ ...s, folders: [...s.folders, folder] });
    return folder;
  }

  /** Forgets a folder (its videos stay where they are; what was set for them is kept). */
  async removeFolder(id: string) {
    const s = await this.store();
    await this.save({ ...s, folders: s.folders.filter((f) => f.id !== id) });
  }

  /** The video's file on this machine, only inside a folder the owner added. */
  private async fileOf(id: string): Promise<{ abs: string; video: PremiereVideo }> {
    const s = await this.store();
    const view = await this.view();
    const video = view.videos.find((v) => v.id === id);
    const folder = video && s.folders.find((f) => f.id === video.folderId);
    if (!video || !folder) throw new NotFoundError("That video isn't in your folders any more.");
    const base = await this.deps.files.absolute(folder.rootId, folder.path);
    const abs = path.join(base, ...video.file.split("/"));
    if (!inside(abs, base)) throw new NotFoundError("That video isn't in your folders any more.");
    return { abs, video };
  }

  async video(id: string): Promise<PremiereVideo & { details: PremiereDetails }> {
    const { video } = await this.fileOf(id);
    return { ...video, details: video.details ?? defaults(video.name) };
  }

  async saveDetails(id: string, details: PremiereDetails): Promise<PremiereDetails> {
    await this.fileOf(id);
    const s = await this.store();
    const known = new Set(s.people.map((p) => p.id));
    const clean: PremiereDetails = {
      ...details,
      cast: details.cast.filter((c) => known.has(c.personId)),
      updatedAt: new Date().toISOString(),
    };
    await this.save({ ...s, videos: { ...s.videos, [id]: clean } });
    return clean;
  }

  /** Stills spread across the video, pulled once and kept. */
  async frames(id: string): Promise<PremiereFrames> {
    const busy = this.framing.get(id);
    if (busy) return busy;
    const job = this.pullFrames(id).finally(() => this.framing.delete(id));
    this.framing.set(id, job);
    return job;
  }

  private async pullFrames(id: string): Promise<PremiereFrames> {
    const dir = this.dir("frames", id);
    const index = path.join(dir, "frames.json");
    const kept = await readFile(index, "utf8").catch(() => undefined);
    if (kept) return JSON.parse(kept) as PremiereFrames;
    if (!(await this.ffmpeg()))
      throw new FfmpegMissing("Pulling stills from a video needs ffmpeg on this computer.");
    const { abs } = await this.fileOf(id);
    const durationSec = await this.duration(abs);
    await mkdir(dir, { recursive: true });
    const crop = await this.bars(abs, durationSec);
    const frames: PremiereFrames["frames"] = [];
    for (let n = 0; n < FRAME_COUNT; n++) {
      // Not the very first or last instant (black frames, fades).
      const atSec = Math.round(durationSec * ((n + 0.5) / FRAME_COUNT) * 10) / 10;
      const out = path.join(dir, `${n}.jpg`);
      await this.run(
        "ffmpeg",
        [
          "-y",
          "-ss",
          String(atSec),
          "-i",
          abs,
          "-frames:v",
          "1",
          "-vf",
          crop ? `${crop},scale=1280:-2` : "scale=1280:-2",
          "-q:v",
          "3",
          out,
        ],
        60_000,
      ).catch(() => undefined);
      if (existsSync(out)) frames.push({ n, atSec });
    }
    if (!frames.length) throw new Error("ffmpeg couldn't read a still from this video.");
    const result: PremiereFrames = { durationSec, frames };
    await writeFile(index, JSON.stringify(result));
    return result;
  }

  /** Black bars around the picture, looked for in a stretch from the middle of the video. */
  private async bars(abs: string, durationSec: number): Promise<string | undefined> {
    const from = Math.max(0, durationSec * 0.3),
      span = Math.min(20, Math.max(2, durationSec * 0.4));
    const log = await this.run(
      "ffmpeg",
      [
        "-hide_banner",
        "-ss",
        String(from),
        "-t",
        String(span),
        "-i",
        abs,
        "-vf",
        "cropdetect=24:2:0",
        "-f",
        "null",
        "-",
      ],
      60_000,
      { stderr: true },
    ).catch(() => "");
    return barsCrop(log);
  }

  /** A model's file, fetched once into Hearth's data folder. */
  async model(name: ModelName): Promise<string> {
    const m = MODELS[name];
    const file = this.dir("models", m.file);
    const have = await stat(file).catch(() => undefined);
    if (have?.size === m.bytes) return file;
    const busy = this.fetching.get(name);
    if (busy) return busy;
    const job = (async () => {
      // Two more tries after a short wait: one slow download server shouldn't stop the owner.
      let res: Response | undefined;
      for (let attempt = 0; attempt < 3 && !res?.ok; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 1500 * attempt));
        res = await fetch(m.url).catch(() => undefined);
      }
      if (!res?.ok)
        throw new Error(
          "Hearth couldn't download what it needs for this. Check the internet connection and try again.",
        );
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length !== m.bytes) throw new Error("The download didn't finish. Try again.");
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, bytes);
      return file;
    })().finally(() => this.fetching.delete(name));
    this.fetching.set(name, job);
    return job;
  }

  /**
   * Stills for finding the people in a video: one every couple of seconds (further apart for a
   * long video), pulled once and kept. Smaller than the poster stills; only faces are looked for.
   */
  async scanFrames(id: string): Promise<PremiereFrames> {
    const busy = this.scanning.get(id);
    if (busy) return busy;
    const job = this.pullScan(id).finally(() => this.scanning.delete(id));
    this.scanning.set(id, job);
    return job;
  }

  private async pullScan(id: string): Promise<PremiereFrames> {
    const dir = this.dir("scan", id);
    const index = path.join(dir, "frames.json");
    const kept = await readFile(index, "utf8").catch(() => undefined);
    if (kept) return JSON.parse(kept) as PremiereFrames;
    if (!(await this.ffmpeg()))
      throw new FfmpegMissing("Finding people in a video needs ffmpeg on this computer.");
    const { abs } = await this.fileOf(id);
    const durationSec = await this.duration(abs);
    const every = Math.max(2, durationSec / SCAN_MAX);
    await mkdir(dir, { recursive: true });
    const crop = await this.bars(abs, durationSec);
    // One pass through the video is far quicker than a seek per still.
    await this.run(
      "ffmpeg",
      [
        "-y",
        "-i",
        abs,
        "-vf",
        `fps=1/${every.toFixed(3)},${crop ? `${crop},` : ""}scale=960:-2`,
        "-q:v",
        "4",
        path.join(dir, "%d.jpg"),
      ],
      15 * 60_000,
    );
    const frames: PremiereFrames["frames"] = [];
    for (let n = 1; existsSync(path.join(dir, `${n}.jpg`)); n++)
      frames.push({ n, atSec: Math.round((n - 1) * every * 10) / 10 });
    if (!frames.length) throw new Error("ffmpeg couldn't read stills from this video.");
    const result: PremiereFrames = { durationSec, frames };
    await writeFile(index, JSON.stringify(result));
    return result;
  }

  scanPath(id: string, n: number): string {
    return this.dir("scan", id, `${n}.jpg`);
  }

  private async duration(abs: string): Promise<number> {
    const out = await this.run(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", abs],
      30_000,
    );
    const d = Number(out.trim());
    if (!Number.isFinite(d) || d <= 0)
      throw new Error("ffprobe couldn't read this video's length.");
    return d;
  }

  framePath(id: string, n: number): string {
    return this.dir("frames", id, `${n}.jpg`);
  }

  /** Two drafts of the video's story from Ember, written only from what the owner entered. */
  async story(id: string, voice: StoryVoice, details: PremiereDetails): Promise<string[]> {
    if (!this.deps.ask)
      throw new NotConnected(
        "Ember needs an AI connected to write this. Connect one on the AI Agent page, or write the story yourself.",
      );
    const { video, abs } = await this.fileOf(id);
    const s = await this.store();
    const durationSec = await this.duration(abs).catch(() => undefined);
    const people = details.cast
      .map((c) => {
        const p = s.people.find((x) => x.id === c.personId);
        return p ? `${p.name}${c.role ? ` (${c.role})` : ""}` : undefined;
      })
      .filter(Boolean);
    const profile = premiereProfile(details.profile);
    const facts = [
      `Title: ${details.title}`,
      `Kind of video: ${profile.name}`,
      details.tagline ? `Tagline: ${details.tagline}` : "",
      details.date ? `Date: ${details.date}` : "",
      people.length ? `${profile.cast}: ${people.join(", ")}` : "",
      details.maker ? `${profile.maker}: ${details.maker}` : "",
      durationSec ? `Length: ${Math.round(durationSec / 60) || 1} minutes` : "",
      `File name: ${video.name}`,
    ].filter(Boolean);
    const reply = await this.deps.ask(
      STORY_SYSTEM,
      `Voice: ${VOICE_WORDS[voice]}\n\nThe facts:\n${facts.join("\n")}`,
    );
    return reply
      .split(/^\s*---\s*$/m)
      .map((t) => t.replace(/—/g, ", ").trim())
      .filter((t) => t.length > 0)
      .slice(0, 2);
  }

  /**
   * Publishes the premiere to Jellyfin (12-08): finds this video in the library by its file name,
   * then sets its title, story, tagline, date, kind and cast (locked, so a library scan doesn't
   * put the file name back), and sends the poster, a backdrop and each person's photo. Only that
   * one item's details change; the video file is never touched.
   */
  async publish(id: string, poster: Buffer): Promise<PublishResult> {
    const media = this.deps.media;
    if (!media) throw new NotConnected("Publishing isn't available here.");
    const servers = (await media.servers()).filter(
      (s) => s.server === "jellyfin" || s.server === "emby",
    );
    if (!servers.length)
      throw new NotConnected(
        "Hearth isn't connected to a Jellyfin yet. Add it in Hearth (with its API key) and try again.",
      );
    if (poster.length < 4 || poster[0] !== 0xff || poster[1] !== 0xd8)
      throw new BadPicture("The poster didn't come through. Try again.");
    const { video } = await this.fileOf(id);
    const s = await this.store();
    const details = s.videos[id] ?? defaults(video.name);
    const profile = premiereProfile(details.profile);
    const fileName = path.posix.basename(video.file);
    const stem = fileName.replace(/\.[^.]+$/, "");
    const words = stem
      .normalize("NFKC")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .split(/\s+/);
    const target = servers[0]!;
    return media.change(
      target.serviceId,
      `set "${details.title}"'s details in ${target.name}`,
      async (call, upload) => {
        // The item: searched by the file name's first words, matched on the exact file name.
        const found = await call<{ Items?: JfItem[] }>(
          "GET",
          `/Items?Recursive=true&IncludeItemTypes=Video,Movie&Fields=Path&Limit=50&searchTerm=${encodeURIComponent(words.slice(0, 3).join(" "))}`,
        );
        const item = (found.Items ?? []).find(
          (i) => i.Path && i.Path.replaceAll("\\", "/").split("/").pop() === fileName,
        );
        if (!item)
          throw new ConflictError(
            `${target.name} doesn't have "${fileName}" yet. Let it scan the library (or press Scan in its library), then try again.`,
          );
        const users = await call<{ Id: string; Policy?: { IsAdministrator?: boolean } }[]>(
          "GET",
          "/Users",
        );
        const admin = users.find((u) => u.Policy?.IsAdministrator) ?? users[0];
        if (!admin) throw new ConflictError(`${target.name} has no user to read the item as.`);
        const full = await call<JfItem>("GET", `/Users/${admin.Id}/Items/${item.Id}`);
        const cast = details.cast
          .map((c) => ({ c, p: s.people.find((x) => x.id === c.personId) }))
          .filter((x): x is { c: PremiereCredit; p: PremierePerson } => Boolean(x.p));
        const people = [
          ...cast.map(({ c, p }) => ({
            Name: p.name,
            Role: c.role || profile.cast,
            Type: "Actor",
          })),
          ...(details.maker
            ? [{ Name: details.maker, Role: profile.maker, Type: "Director" }]
            : []),
        ];
        const sent: string[] = [];
        const missed: string[] = [];
        await call("POST", `/Items/${item.Id}`, {
          ...full,
          Name: details.title,
          ...(details.description !== undefined ? { Overview: details.description } : {}),
          Taglines: details.tagline ? [details.tagline] : [],
          ...(details.date
            ? {
                PremiereDate: `${details.date}T00:00:00.000Z`,
                ProductionYear: Number(details.date.slice(0, 4)),
              }
            : {}),
          Genres: [profile.name],
          People: people,
          LockData: true,
        });
        sent.push("title, story, tagline, date and kind");
        if (people.length)
          sent.push(`${people.length === 1 ? "1 person" : `${people.length} people`} in the cast`);
        await upload(`/Items/${item.Id}/Images/Primary`, poster)
          .then(() => sent.push("the poster"))
          .catch(() => missed.push("the poster"));
        if (details.posterFrame !== undefined) {
          const still = await readFile(this.framePath(id, details.posterFrame)).catch(
            () => undefined,
          );
          if (still)
            await upload(`/Items/${item.Id}/Images/Backdrop`, still)
              .then(() => sent.push("a backdrop from the video"))
              .catch(() => missed.push("the backdrop"));
        }
        // Each person's photo, on the person Jellyfin made for them.
        const after = await call<JfItem>("GET", `/Users/${admin.Id}/Items/${item.Id}`);
        let photos = 0;
        for (const { p } of cast) {
          if (!p.photo) continue;
          const person = after.People?.find((x) => x.Name === p.name && x.Id);
          const jpeg = await readFile(this.personPath(p.id)).catch(() => undefined);
          if (!person?.Id || !jpeg) continue;
          await upload(`/Items/${person.Id}/Images/Primary`, jpeg)
            .then(() => photos++)
            .catch(() => missed.push(`${p.name}'s photo`));
        }
        if (photos) sent.push(photos === 1 ? "1 cast photo" : `${photos} cast photos`);
        const result: PublishResult = { server: target.name, sent, missed };
        const latest = await this.store();
        await this.save({
          ...latest,
          published: {
            ...(latest.published ?? {}),
            [id]: { at: new Date().toISOString(), server: target.name },
          },
        });
        return result;
      },
    );
  }

  /** A photo for someone, from a picture the owner chose (already cropped and sized in the browser). */
  async setPhoto(id: string, jpeg: Buffer): Promise<PremierePerson> {
    const s = await this.store();
    const p = s.people.find((x) => x.id === id);
    if (!p) throw new NotFoundError("That person isn't in your people any more.");
    // A JPEG, and a sensible size: what the browser sends after cropping it.
    if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8)
      throw new BadPicture("That picture couldn't be read. Try a JPEG, PNG or WebP photo.");
    await mkdir(this.dir("people"), { recursive: true });
    await writeFile(this.personPath(id), jpeg);
    const next = { ...p, photo: true, photoAt: new Date().toISOString() };
    await this.save({ ...s, people: s.people.map((x) => (x.id === id ? next : x)) });
    return next;
  }

  /** The still a face is cropped from: a poster still, or one pulled for finding people. */
  private stillOf(from: FaceFrom): string {
    const still = from.scan
      ? this.scanPath(from.videoId, from.frame)
      : this.framePath(from.videoId, from.frame);
    if (!existsSync(still)) throw new NotFoundError("That still isn't there any more.");
    return still;
  }

  /** Someone named from a face cropped out of a still (box in fractions of the still). */
  async addPerson(name: string, from?: FaceFrom, face?: number[]): Promise<PremierePerson> {
    const s = await this.store();
    const person: PremierePerson = {
      id: randomUUID().slice(0, 8),
      name,
      photo: false,
      ...(face ? { face } : {}),
    };
    if (from) {
      if (!(await this.ffmpeg()))
        throw new FfmpegMissing("Cropping a face needs ffmpeg on this computer.");
      await this.crop(this.stillOf(from), from.box, person.id);
      person.photo = true;
      person.photoAt = new Date().toISOString();
    }
    await this.save({ ...s, people: [...s.people, person] });
    return person;
  }

  async updatePerson(
    id: string,
    patch: { name?: string; from?: FaceFrom; face?: number[] },
  ): Promise<PremierePerson> {
    const s = await this.store();
    const p = s.people.find((x) => x.id === id);
    if (!p) throw new NotFoundError("That person isn't in your people any more.");
    const next = {
      ...p,
      ...(patch.name ? { name: patch.name } : {}),
      ...(patch.face ? { face: patch.face } : {}),
    };
    if (patch.from) {
      await this.crop(this.stillOf(patch.from), patch.from.box, id);
      next.photo = true;
      next.photoAt = new Date().toISOString();
    }
    await this.save({ ...s, people: s.people.map((x) => (x.id === id ? next : x)) });
    return next;
  }

  /** Removes someone from the people and from every video's cast; their photo is deleted. */
  async removePerson(id: string) {
    const s = await this.store();
    const videos = Object.fromEntries(
      Object.entries(s.videos).map(([k, d]) => [
        k,
        { ...d, cast: d.cast.filter((c) => c.personId !== id) },
      ]),
    );
    await this.save({ ...s, people: s.people.filter((p) => p.id !== id), videos });
    await rm(this.personPath(id), { force: true });
  }

  personPath(id: string): string {
    return this.dir("people", `${id}.jpg`);
  }

  private async crop(
    still: string,
    box: { x: number; y: number; w: number; h: number },
    id: string,
  ) {
    await mkdir(this.dir("people"), { recursive: true });
    const f = (v: number) => Math.min(1, Math.max(0, v)).toFixed(4);
    const vf = `crop=iw*${f(box.w)}:ih*${f(box.h)}:iw*${f(box.x)}:ih*${f(box.y)},scale=320:-2`;
    await this.run(
      "ffmpeg",
      ["-y", "-i", still, "-vf", vf, "-q:v", "3", this.personPath(id)],
      30_000,
    );
  }
}

export class FfmpegMissing extends Error {}
export class NotConnected extends Error {}
export class BadPicture extends Error {}

/** Where a face was cropped from; scan = one of the stills pulled for finding people. */
interface FaceFrom {
  videoId: string;
  frame: number;
  box: { x: number; y: number; w: number; h: number };
  scan?: boolean;
}

export function defaults(fileName: string): PremiereDetails {
  const date = dateFromFile(fileName);
  return { title: titleFromFile(fileName), ...(date ? { date } : {}), profile: "family", cast: [] };
}

/** Video files under a folder, a few levels deep, hidden folders skipped. */
export async function scan(
  base: string,
  depth: number,
  limit: number,
): Promise<{ file: string; name: string; sizeBytes: number }[]> {
  const out: { file: string; name: string; sizeBytes: number }[] = [];
  const walk = async (rel: string[], left: number) => {
    if (out.length >= limit) return;
    const entries = await readdir(path.join(base, ...rel), { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= limit) return;
      if (e.name.startsWith(".")) continue;
      if (e.isDirectory()) {
        if (left > 0) await walk([...rel, e.name], left - 1);
      } else if (PREMIERE_VIDEO_EXTENSIONS.includes(path.extname(e.name).toLowerCase())) {
        const st = await stat(path.join(base, ...rel, e.name)).catch(() => undefined);
        out.push({ file: [...rel, e.name].join("/"), name: e.name, sizeBytes: st?.size ?? 0 });
      }
    }
  };
  await walk([], depth);
  return out;
}

const Box = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().gt(0).max(1),
  h: z.number().gt(0).max(1),
});
const From = z
  .object({
    videoId: z.string().regex(/^[0-9a-f]{16}$/),
    frame: z.number().int().min(0).max(100_000),
    box: Box,
    /** One of the stills pulled for finding people, not a poster still. */
    scan: z.boolean().optional(),
  })
  .refine((f) => f.scan || f.frame < FRAME_COUNT, "No such still.");
const Face = z.array(z.number().finite()).length(128);
const Details = z
  .object({
    title: z.string().trim().min(1).max(200),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    tagline: z.string().max(200).optional(),
    description: z.string().max(4000).optional(),
    profile: z.enum(["family", "wedding", "sports", "business", "creator", "event"]),
    posterFrame: z
      .number()
      .int()
      .min(0)
      .max(FRAME_COUNT - 1)
      .optional(),
    posterStyle: z.enum(POSTER_STYLE_IDS).optional(),
    cast: z.array(z.object({ personId: z.string().max(40), role: z.string().max(80) })).max(60),
    maker: z.string().max(120).optional(),
  })
  .strict();

export function registerPremiereRoutes(app: FastifyInstance, premieres: Premieres) {
  const owner = (request: { session?: unknown }) => {
    if (!request.session) throw new ForbiddenAuthError("Sign in to do this.");
  };
  const image = async (file: string, reply: import("fastify").FastifyReply) => {
    const bytes = await readFile(file).catch(() => undefined);
    if (!bytes) throw new NotFoundError("That picture isn't there.");
    return reply.type("image/jpeg").header("cache-control", "private, max-age=300").send(bytes);
  };
  const failing = (e: unknown, reply: import("fastify").FastifyReply) => {
    if (e instanceof FfmpegMissing || e instanceof NotConnected)
      return reply.code(409).send({ message: e.message });
    if (e instanceof BadPicture) return reply.code(400).send({ message: e.message });
    throw e;
  };
  app.post<{ Params: { id: string } }>(
    "/api/premieres/videos/:id/story",
    async (request, reply) => {
      owner(request);
      const b = z
        .object({ voice: z.enum(STORY_VOICES), details: Details })
        .strict()
        .parse(request.body);
      try {
        return { drafts: await premieres.story(request.params.id, b.voice, b.details) };
      } catch (e) {
        return failing(e, reply);
      }
    },
  );
  app.put<{ Params: { id: string } }>(
    "/api/premieres/people/:id/photo",
    { bodyLimit: 4 * 1024 * 1024 },
    async (request, reply) => {
      owner(request);
      const b = z
        .object({ jpeg: z.string().min(8).max(4_000_000) })
        .strict()
        .parse(request.body);
      try {
        return await premieres.setPhoto(request.params.id, Buffer.from(b.jpeg, "base64"));
      } catch (e) {
        return failing(e, reply);
      }
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/premieres/videos/:id/publish",
    { bodyLimit: 8 * 1024 * 1024 },
    async (request, reply) => {
      owner(request);
      const b = z
        .object({ poster: z.string().min(8).max(8_000_000) })
        .strict()
        .parse(request.body);
      try {
        return await premieres.publish(request.params.id, Buffer.from(b.poster, "base64"));
      } catch (e) {
        return failing(e, reply);
      }
    },
  );

  app.get("/api/premieres", async (request) => {
    owner(request);
    return premieres.view();
  });
  app.get<{ Params: { name: string } }>("/api/premieres/models/:name", async (request, reply) => {
    owner(request);
    const name = z
      .enum(Object.keys(MODELS) as [ModelName, ...ModelName[]])
      .parse(request.params.name);
    const bytes = await readFile(await premieres.model(name));
    return reply
      .type("application/octet-stream")
      .header("cache-control", "private, max-age=86400")
      .send(bytes);
  });
  app.get<{ Params: { id: string } }>("/api/premieres/videos/:id/scan", async (request, reply) => {
    owner(request);
    try {
      return await premieres.scanFrames(request.params.id);
    } catch (e) {
      return failing(e, reply);
    }
  });
  app.get<{ Params: { id: string; n: string } }>(
    "/api/premieres/videos/:id/scan/:n",
    async (request, reply) => {
      owner(request);
      if (!/^[0-9a-f]{16}$/.test(request.params.id)) throw new NotFoundError("No such still.");
      const n = z.coerce.number().int().min(1).max(100_000).parse(request.params.n);
      return image(premieres.scanPath(request.params.id, n), reply);
    },
  );
  app.post("/api/premieres/folders", async (request) => {
    owner(request);
    const b = z
      .object({
        rootId: z.string().min(1).max(200),
        path: z.string().max(2000),
        name: z.string().min(1).max(200),
      })
      .strict()
      .parse(request.body);
    return premieres.addFolder(b.rootId, b.path, b.name);
  });
  app.delete<{ Params: { id: string } }>("/api/premieres/folders/:id", async (request, reply) => {
    owner(request);
    await premieres.removeFolder(request.params.id);
    return reply.code(204).send();
  });
  app.get<{ Params: { id: string } }>("/api/premieres/videos/:id", async (request) => {
    owner(request);
    return premieres.video(request.params.id);
  });
  app.put<{ Params: { id: string } }>("/api/premieres/videos/:id", async (request) => {
    owner(request);
    return premieres.saveDetails(request.params.id, Details.parse(request.body));
  });
  app.get<{ Params: { id: string } }>(
    "/api/premieres/videos/:id/frames",
    async (request, reply) => {
      owner(request);
      try {
        return await premieres.frames(request.params.id);
      } catch (e) {
        return failing(e, reply);
      }
    },
  );
  app.get<{ Params: { id: string; n: string } }>(
    "/api/premieres/videos/:id/frames/:n",
    async (request, reply) => {
      owner(request);
      const n = Number(request.params.n);
      if (
        !/^[0-9a-f]{16}$/.test(request.params.id) ||
        !Number.isInteger(n) ||
        n < 0 ||
        n >= FRAME_COUNT
      )
        throw new NotFoundError("No such still.");
      return image(premieres.framePath(request.params.id, n), reply);
    },
  );
  app.post("/api/premieres/people", async (request, reply) => {
    owner(request);
    const b = z
      .object({
        name: z.string().trim().min(1).max(80),
        from: From.optional(),
        face: Face.optional(),
      })
      .strict()
      .parse(request.body);
    try {
      return await premieres.addPerson(b.name, b.from, b.face);
    } catch (e) {
      return failing(e, reply);
    }
  });
  app.patch<{ Params: { id: string } }>("/api/premieres/people/:id", async (request, reply) => {
    owner(request);
    const b = z
      .object({
        name: z.string().trim().min(1).max(80).optional(),
        from: From.optional(),
        face: Face.optional(),
      })
      .strict()
      .parse(request.body);
    try {
      return await premieres.updatePerson(request.params.id, {
        ...(b.name ? { name: b.name } : {}),
        ...(b.from ? { from: b.from } : {}),
        ...(b.face ? { face: b.face } : {}),
      });
    } catch (e) {
      return failing(e, reply);
    }
  });
  app.delete<{ Params: { id: string } }>("/api/premieres/people/:id", async (request, reply) => {
    owner(request);
    await premieres.removePerson(request.params.id);
    return reply.code(204).send();
  });
  app.get<{ Params: { id: string } }>("/api/premieres/people/:id/photo", async (request, reply) => {
    owner(request);
    if (!/^[0-9a-f-]{1,40}$/.test(request.params.id)) throw new NotFoundError("No such person.");
    return image(premieres.personPath(request.params.id), reply);
  });
}
