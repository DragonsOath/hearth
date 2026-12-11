import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  POSTER_STYLE_IDS,
  PREMIERE_VIDEO_EXTENSIONS,
  TRAILER_LENGTHS,
  TRAILER_NARRATORS,
  ELEVEN_NARRATOR,
  elevenVoiceOf,
  dateFromFile,
  narratorOf,
  premiereProfile,
  titleFromFile,
  type PremiereCredit,
  EMBER_POSTER_FONTS,
  EMBER_POSTER_GRADES,
  EMBER_POSTER_LAYOUTS,
  EMBER_POSTER_TEXTURES,
  type EmberPoster,
  type PremiereDetails,
  type PremiereSuggestions,
  type PremiereWatched,
  type PremiereFolder,
  type PremiereFrames,
  type PremierePerson,
  type PremiereVideo,
  type PremieresView,
  type PremiereTrailer,
  type TrailerLength,
  type TrailerNarrator,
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
 * every video after. Videos are only read (ffmpeg pulls stills); the videos themselves never change.
 * Stills, faces and trailers are kept in Hearth's data folder, under premieres/. The one exception
 * is a trailer sent to Jellyfin when the owner ticks it: saved next to the video, as Jellyfin
 * expects a film's trailer.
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
  /**
   * Ember, for drafting a story; absent when no AI is connected. With a video, she can look at its
   * stills (and read what was heard) before answering, and nothing else.
   */
  ask?: (system: string, prompt: string, video?: VideoForEmber) => Promise<string>;
  /** Hearth's voice turning speech into words (16-bit mono PCM); absent when there is no voice here. */
  hear?: (pcm: Buffer, rate: number) => Promise<string>;
  /** A narrator's voice (the built-in voice's, at a speed): text to a WAV file, for a trailer's voiceover; absent when there is no voice here. */
  speak?: (text: string, voice: string, speed: number) => Promise<Buffer>;
  /** ElevenLabs, when the owner connected it: one line in one of its voices, as MP3 bytes. */
  eleven?: { speak: (text: string, voiceId: string, speed: number) => Promise<Buffer> };
  /** The media servers Hearth watches, for publishing a premiere (Plex, Jellyfin and Emby). */
  media?: {
    servers: () => Promise<{ serviceId: string; server: string; name: string }[]>;
    /** Changes to one item in Plex (12-09): a JSON call and a picture upload, the token brokered. */
    plexChange?: <T>(
      serviceId: string,
      purpose: string,
      work: (
        call: <R>(method: "GET" | "PUT" | "POST", path: string) => Promise<R>,
        upload: (path: string, jpeg: Buffer) => Promise<void>,
      ) => Promise<T>,
    ) => Promise<T>;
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

/** A Plex item, the parts publishing reads (as Plex answers with Accept: application/json). */
interface PlexMeta {
  ratingKey: string;
  type?: string;
  Media?: { Part?: { file?: string }[] }[];
  Role?: { tag: string }[];
  Director?: { tag: string }[];
  Genre?: { tag: string }[];
}

/** Where a premiere can go: the Plex, Jellyfin and Emby servers Hearth watches. */
export interface PublishTarget {
  serviceId: string;
  name: string;
  server: "plex" | "jellyfin";
}

export interface PublishResult {
  server: string;
  /** What was sent, in plain words. */
  sent: string[];
  /** Anything that didn't go (a picture refused), so nothing is claimed that didn't happen. */
  missed: string[];
}

/** A video shown to Ember: what it is and what was heard in it, and stills from start to end. */
export interface VideoForEmber {
  about: string;
  stills: { atSec: number; jpeg: Buffer }[];
}

/** Stills Ember looks at when she watches a video (fewer for a very short one). */
const WATCH_STILLS = 12;
/** What Ember hears: up to this many stretches of this many seconds, spread through the video. */
const LISTEN_STRETCHES = 6;
const LISTEN_SEC = 40;

/** A time in a video, as people read it: 1:05, 1:02:30. */
export function clock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/** Where Ember listens: the whole video in stretches when it's short, else stretches spread through it. */
export function listenAt(durationSec: number): number[] {
  const whole = Math.ceil(durationSec / LISTEN_SEC);
  if (whole <= LISTEN_STRETCHES) return Array.from({ length: whole }, (_, i) => i * LISTEN_SEC);
  return Array.from({ length: LISTEN_STRETCHES }, (_, i) =>
    Math.max(0, Math.round((durationSec * (i + 0.5)) / LISTEN_STRETCHES - LISTEN_SEC / 2)),
  );
}

const WATCH_SYSTEM = `You help the owner present a personal video (a family video, a wedding, a game, an event, a business or creator video) in their media library (Plex, Jellyfin, Emby), the way a streaming service presents a film. First call watch_video once: it shows stills from the start of the video to the end, in order, each with its time, and what was heard in it. Then suggest titles, taglines and the story from what you actually saw and heard, and the facts the owner entered.

Rules:
- Ground everything in what is visible or audible, or in the owner's facts. Describe what you see (a beach at sunset, a packed gym, a cake being cut). Never guess what isn't shown, said or given: no names, places, dates, results, ages or relationships from nowhere. If you aren't sure what something is, leave it out.
- The owner's facts win over your reading of the pictures. Use the people's names and roles they gave, and no other names unless they are clearly said or written in the video.
- What was heard was transcribed by machine: it can mishear, and words over music or silence may be wrong. Use something heard only when it clearly fits what you see.
- Titles: like a film's, at most six words. Taglines: one line for the poster, at most twelve words, specific and evocative, never generic ("Three generations, one very long table" beats "A fun family video"). The story: in the voice asked for.
- No hashtags, emoji or em dashes.

Then design this video's poster, as an art director would for a real film: one poster that could only belong to this video, not a template.
- atSec: the time of the one still that makes the best poster (a clear subject, a striking moment; never a blurry or in-between frame). Use a time shown in watch_video.
- focus: where the main subject is in that still, x and y from 0 to 1 (0,0 is the top left), so the crop keeps them (their face, not their feet).
- layout: "full" (the still fills the poster, the title over it), "hero" (the person lifted out and standing large over a blurred backdrop; only when one person is clearly the subject), "framed" (the still inside a border on a solid color, gallery or festival style), or "type" (a huge title is the poster, the still in a band).
- font: "Anton" or "Bebas Neue" (blockbuster, sports), "Playfair Display" (elegant, weddings, heartfelt), "Permanent Marker" (playful, kids, funny), "Archivo Black" (bold, modern), "Oswald" (clean, documentary).
- grade: "natural", "warm", "cool", "mono", "vivid", "faded" or "duotone", for the mood.
- texture: "clean", "grain" or "halftone".
- titleAt: "top", "middle" or "bottom": wherever the still has calm space, never over a face.
- colors: bg, accent and text as #rrggbb, taken from the still's own palette, with the text easy to read on the background.
- idea: one short line on the idea behind the design.
Match the design to the video and the voice asked for: a funny video can be loud and playful, a wedding quiet and elegant.

Reply with only this JSON, nothing before or after it:
{"saw": "two or three plain sentences on what the video shows and what is said in it", "titles": ["three different titles"], "taglines": ["three different taglines"], "stories": ["two different versions of the story"], "poster": {"atSec": 0, "focus": {"x": 0.5, "y": 0.4}, "layout": "full", "font": "Anton", "grade": "warm", "texture": "grain", "titleAt": "top", "colors": {"bg": "#101010", "accent": "#e0782a", "text": "#fff4e0"}, "idea": "one line"}}`;

const pick = <T extends string>(v: unknown, from: readonly T[], or: T): T =>
  typeof v === "string" && (from as readonly string[]).includes(v) ? (v as T) : or;
const hex = (v: unknown, or: string) =>
  typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toLowerCase() : or;
const unit = (v: unknown, or: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : or;

/** Ember's poster design, every value checked against what Studio can draw; undefined if none. */
export function parsePoster(v: unknown): EmberPoster | undefined {
  if (!v || typeof v !== "object") return undefined;
  const p = v as Record<string, unknown>;
  const colors = (p.colors ?? {}) as Record<string, unknown>;
  const focus = (p.focus ?? {}) as Record<string, unknown>;
  const at = typeof p.atSec === "number" && Number.isFinite(p.atSec) ? Math.max(0, p.atSec) : 0;
  return {
    atSec: Math.round(at),
    idea:
      typeof p.idea === "string"
        ? p.idea
            .replace(/\s*—\s*/g, ", ")
            .trim()
            .slice(0, 200)
        : "",
    layout: pick(p.layout, EMBER_POSTER_LAYOUTS, "full"),
    font: pick(p.font, EMBER_POSTER_FONTS, "Anton"),
    grade: pick(p.grade, EMBER_POSTER_GRADES, "natural"),
    texture: pick(p.texture, EMBER_POSTER_TEXTURES, "grain"),
    titleAt: pick(p.titleAt, ["top", "middle", "bottom"] as const, "top"),
    colors: {
      bg: hex(colors.bg, "#0e0c0a"),
      accent: hex(colors.accent, "#e0782a"),
      text: hex(colors.text, "#fff4e0"),
    },
    focus: { x: unit(focus.x, 0.5), y: unit(focus.y, 0.4) },
  };
}

/** Ember's answer after watching, read leniently (a sentence around the JSON, curly quotes). */
export function parseWatch(reply: string): Omit<PremiereSuggestions, "heard" | "listenNote"> {
  const from = reply.indexOf("{"),
    to = reply.lastIndexOf("}");
  let j: Record<string, unknown> | undefined;
  try {
    j =
      from >= 0 && to > from
        ? (JSON.parse(reply.slice(from, to + 1)) as Record<string, unknown>)
        : undefined;
  } catch {
    j = undefined;
  }
  const clean = (t: string) =>
    t
      .replace(/\s*—\s*/g, ", ")
      .replace(/^["“]+|["”]+$/g, "")
      .trim();
  const list = (v: unknown, n: number) =>
    Array.isArray(v)
      ? v
          .filter((x): x is string => typeof x === "string")
          .map(clean)
          .filter((x) => x.length > 0)
          .slice(0, n)
      : [];
  const out = {
    saw: typeof j?.saw === "string" ? clean(j.saw) : "",
    titles: list(j?.titles, 3),
    taglines: list(j?.taglines, 3),
    stories: list(j?.stories, 2),
    ...(parsePoster(j?.poster) ? { poster: parsePoster(j?.poster)! } : {}),
  };
  if (!out.titles.length && !out.taglines.length && !out.stories.length)
    throw new ConflictError("Ember's answer didn't come back in a form Studio can use. Try again.");
  return out;
}

/** How Ember writes a video's story. */
export const STORY_VOICES = ["short", "trailer", "personal", "funny"] as const;
export type StoryVoice = (typeof STORY_VOICES)[number];
const VOICE_WORDS: Record<StoryVoice, string> = {
  short: "Short and plain: two or three sentences that say what it is and who is in it.",
  trailer:
    "Like a movie trailer's voice: punchy, a little dramatic, present tense, two to four short sentences.",
  personal:
    "Warm and personal, the way a family member would describe it to someone who wasn't there: two to four sentences.",
  funny:
    "Funny and goofy: playful, a little over the top, like a fond friend introducing it with a grin. Mock-epic drama, gentle teasing and silly exaggeration are welcome; meanness is not. The jokes come from what is really in the video and the details, never from made-up events. Two to four sentences.",
};

const STORY_SYSTEM = `You write the short description shown on a personal video's page in a media library (Plex, Jellyfin, Emby), the way a streaming service describes a film. You are given only the facts the owner entered and, when Ember has watched the video, a note on what it shows and what is said in it. Rules:
- Use only those facts. Never invent places, dates, events, results, relationships, ages or anything that happens in the video. If a fact isn't given, leave it out; a short honest description is better than a rich made-up one.
- Name the people given, with their role when it reads naturally.
- No hashtags, no emoji, no quotation marks around the whole thing, no em dashes.
- Reply with exactly two different versions, separated by a line holding only ---, and nothing else.`;

/* ---------- trailers (12-08) ---------- */

/** Where the picture changes (a cut, a new scene), from ffmpeg's showinfo after a scene filter. */
export function sceneTimes(log: string): number[] {
  const out: number[] = [];
  for (const m of log.matchAll(/pts_time:\s*([\d.]+)/g)) {
    const t = Number(m[1]);
    if (Number.isFinite(t)) out.push(t);
  }
  return out.sort((a, b) => a - b);
}

/** How many moments a trailer of this length cuts together, and how long each is. */
export function trailerShape(lengthSec: TrailerLength, durationSec: number) {
  const clipSec = lengthSec === 10 ? 2 : lengthSec === 30 ? 2.8 : 3.2;
  const want = lengthSec === 10 ? 3 : lengthSec === 30 ? 8 : 15;
  // A short video can't give many different moments: at most one per few seconds of it.
  const fits = Math.floor((durationSec * 0.8) / (clipSec * 1.6));
  return { clipSec, count: Math.max(1, Math.min(want, fits)) };
}

/**
 * The moments: the video split into as many stretches as clips (skipping the very start and
 * end), and in each the cut nearest its middle, starting just after the cut so a clip opens on a
 * fresh picture; a stretch with no cut uses its middle. In order, never overlapping.
 */
export function pickMoments(
  durationSec: number,
  cuts: number[],
  count: number,
  clipSec: number,
): number[] {
  const from = durationSec * 0.04,
    to = durationSec * 0.94 - clipSec;
  if (to <= from) return [Math.max(0, (durationSec - clipSec) / 2)];
  const span = (to - from) / count;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const lo = from + i * span,
      hi = lo + span,
      mid = (lo + hi) / 2;
    const inside = cuts.filter((c) => c + 0.3 >= lo && c + 0.3 <= hi);
    const best = inside.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))[0];
    let at = best !== undefined ? best + 0.3 : mid;
    const prev = out[out.length - 1];
    if (prev !== undefined && at < prev + clipSec) at = prev + clipSec;
    if (at > durationSec - clipSec) break;
    out.push(Math.round(at * 100) / 100);
  }
  return out;
}

/** The shortest the poster at the end stays up. */
const END_CARD_SEC = 4.5;

/**
 * When each voiceover line starts, and how long the poster at the end stays up. Lines start on a
 * cut (a fresh picture), spread through the trailer, never on top of each other; the last one
 * (the title) is read over the poster, and the poster stays until it has finished and a beat
 * more, so no line is ever cut off (12-09: the last line was, on a fixed 4.5 s poster).
 */
export function planVoice(
  bodySec: number,
  clipSec: number,
  lineSecs: number[],
): { starts: number[]; endCardSec: number } {
  const n = lineSecs.length;
  if (!n) return { starts: [], endCardSec: END_CARD_SEC };
  const starts: number[] = [];
  const gap = 0.45;
  let free = 0.3;
  const body = n > 1 ? lineSecs.slice(0, -1) : [];
  const cut = (k: number) => k * clipSec + 0.3;
  for (let i = 0; i < body.length; i++) {
    // Spread evenly, then onto the nearest cut; if that's taken, the next free cut (or straight
    // after the line before, when the next cut is too far off).
    const wanted = 0.3 + (i * Math.max(0, bodySec - 1.5)) / Math.max(1, body.length);
    let at = cut(Math.round((wanted - 0.3) / clipSec));
    if (at < free) {
      const next = cut(Math.ceil((free - 0.3) / clipSec));
      at = next - free <= 1.2 ? next : free;
    }
    starts.push(Math.round(at * 100) / 100);
    free = at + body[i]! + gap;
  }
  const last = Math.max(bodySec + 0.6, free);
  starts.push(Math.round(last * 100) / 100);
  const endCardSec = Math.max(END_CARD_SEC, last + lineSecs[n - 1]! + 1.4 - bodySec);
  return { starts, endCardSec: Math.round(endCardSec * 100) / 100 };
}

/** Seconds of audio in a WAV file, from its header. */
export function wavSeconds(wav: Buffer): number {
  if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF") return 0;
  const rate = wav.readUInt32LE(24),
    block = wav.readUInt16LE(32);
  let at = 12;
  while (at + 8 <= wav.length) {
    const id = wav.toString("ascii", at, at + 4),
      size = wav.readUInt32LE(at + 4);
    if (id === "data")
      return rate && block ? Math.min(size, wav.length - at - 8) / (rate * block) : 0;
    at += 8 + size + (size % 2);
  }
  return 0;
}

const TRAILER_SYSTEM = `You write the voiceover for a short trailer of a personal video (a family video, a wedding, a game, an event). A narrator with a film-trailer voice reads it over the video's best moments, one line at a time with the picture in between. You are given only the facts the owner entered and, when Ember has watched the video, a note on what it shows and what is said in it.

How a good trailer voiceover sounds:
- It builds. The first line sets the scene, the middle lines raise the stakes or the feeling, the last line lands the title.
- Each line is one whole, natural spoken sentence of 6 to 14 words, with commas where a narrator would breathe. Never a lone fragment like "One board." or "Five minutes."; fold those into a sentence ("Five minutes, one board, and nowhere to hide.").
- Present tense, vivid, confident. Specific beats generic: use the names, the place, the date, the occasion when they are given.
- The last line is the title said like a trailer ends: the title, then a few words on what it is ("Andy Anderson... a short skate film."). Use three dots before the description so the narrator pauses.

Rules:
- Use only the facts given. Never invent places, events, results, ages or anything that happens. A little drama in the wording is fine; made-up facts are not.
- No hashtags, emoji, quotation marks, stage directions, all-caps or em dashes.
- Reply with only the lines, one per line, nothing else.`;

const TRAILER_SIZE = "1920:1080";
/**
 * The narrator's sound, per line: rumble cut, a little warmth low down, evened out (compressed
 * first, so its sharp peaks don't stop it being lifted) and brought to one clear level.
 */
const NARRATOR_VOICE =
  "highpass=f=70,bass=g=3:f=140,acompressor=threshold=-26dB:ratio=4:attack=3:release=120:makeup=4,alimiter=limit=0.7,loudnorm=I=-14:TP=-1.5:LRA=5";
/** Over the whole voiceover: a touch of room, so it sits in the picture instead of on top of it. */
const NARRATOR_CHAIN = "aecho=0.9:0.95:45|90:0.12|0.06";

export const videoId = (folderId: string, file: string) =>
  createHash("sha1").update(`${folderId}\n${file}`).digest("hex").slice(0, 16);

export class Premieres {
  private readonly run: Run;
  private ffmpegKnown: boolean | undefined;
  /** One frame job per video at a time. */
  private readonly framing = new Map<string, Promise<PremiereFrames>>();
  private readonly scanning = new Map<string, Promise<PremiereFrames>>();
  private readonly fetching = new Map<string, Promise<string>>();
  /** Trailers being made now, with where they are. */
  private readonly making = new Map<string, PremiereTrailer>();
  /** Ember watching a video now (one at a time per video). */
  private readonly watching = new Map<string, Promise<PremiereSuggestions>>();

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
    const moved = await this.followMoves(s, videos);
    if (moved) return this.view();
    return { folders: s.folders, videos, people: s.people, ffmpeg: await this.ffmpeg() };
  }

  /**
   * A video moved into its own folder (12-11, the owner did, so Jellyfin finds its trailer): its
   * file name is the same, the old place is gone, and a video by that name is now inside the
   * folder. What was made for it (details, stills, people found, trailer, what Ember saw) goes
   * with it, so nothing is lost. Only a sure match: one video by that name, nothing at the old
   * place, and nothing already set for the new one. Returns whether anything moved.
   */
  private async followMoves(s: PremieresStore, found: PremiereVideo[]): Promise<boolean> {
    const here = new Set(found.map((v) => v.id));
    const orphans = new Set(Object.keys(s.videos).filter((id) => !here.has(id)));
    if (!orphans.size) return false;
    const moves: [string, string][] = [];
    for (const v of found) {
      if (s.videos[v.id] || !v.file.includes("/")) continue;
      const name = path.posix.basename(v.file);
      // Where it would have been before: loose in the added folder.
      const before = videoId(v.folderId, name);
      if (!orphans.has(before)) continue;
      // Only when that name is unique among the videos now (two copies: not sure, so leave it).
      if (found.filter((x) => path.posix.basename(x.file) === name).length !== 1) continue;
      moves.push([before, v.id]);
      orphans.delete(before);
    }
    if (!moves.length) return false;
    const next: PremieresStore = { ...s, videos: { ...s.videos } };
    if (s.published) next.published = { ...s.published };
    for (const [from, to] of moves) {
      next.videos[to] = next.videos[from]!;
      delete next.videos[from];
      if (next.published?.[from]) {
        next.published[to] = next.published[from]!;
        delete next.published[from];
      }
      // Hearth's own files for it (never the video's folder): renamed, not copied.
      for (const [dir, suffix] of [
        ["frames", ""],
        ["scan", ""],
        ["watch", ""],
        ["trailers", ".mp4"],
        ["trailers", ".json"],
        ["watched", ".json"],
      ] as const) {
        const a = this.dir(dir, `${from}${suffix}`),
          b = this.dir(dir, `${to}${suffix}`);
        if (existsSync(a) && !existsSync(b)) await rename(a, b).catch(() => undefined);
      }
    }
    await this.save(next);
    return true;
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

  /** What Ember noted when she last watched this video, if she has. */
  async watched(id: string): Promise<PremiereWatched | undefined> {
    if (!/^[\w-]{1,80}$/.test(id)) return undefined;
    const kept = await readFile(this.dir("watched", `${id}.json`), "utf8").catch(() => undefined);
    return kept ? (JSON.parse(kept) as PremiereWatched) : undefined;
  }

  /** The watch note as a line of facts for a draft ("" when she hasn't watched it). */
  private async sawLine(id: string): Promise<string> {
    const w = await this.watched(id).catch(() => undefined);
    return w?.saw ? `What the video shows (Ember watched it): ${w.saw}` : "";
  }

  /**
   * Ember watches the video (12-10): stills from start to end and, when Hearth's voice is set up,
   * what's said in it; then she suggests titles, taglines and two versions of the story. What she
   * saw is kept, so redrafting the story and the trailer's lines use it too. One at a time per video.
   */
  async watch(
    id: string,
    voice: StoryVoice,
    details: PremiereDetails,
  ): Promise<PremiereSuggestions> {
    const busy = this.watching.get(id);
    if (busy) return busy;
    const job = this.watchNow(id, voice, details).finally(() => this.watching.delete(id));
    this.watching.set(id, job);
    return job;
  }

  private async watchNow(
    id: string,
    voice: StoryVoice,
    details: PremiereDetails,
  ): Promise<PremiereSuggestions> {
    const ask = this.deps.ask;
    if (!ask)
      throw new NotConnected(
        "Ember needs an AI connected to watch it. Connect one on the AI Agent page, or fill these in yourself.",
      );
    if (!(await this.ffmpeg()))
      throw new FfmpegMissing("Ember watching a video needs ffmpeg on this computer.");
    const { video, abs } = await this.fileOf(id);
    const durationSec = await this.duration(abs);
    const stills = await this.watchStills(id, abs, durationSec);
    const listened = await this.listen(id, abs, durationSec);
    const s = await this.store();
    const profile = premiereProfile(details.profile);
    const people = details.cast
      .map((c) => {
        const p = s.people.find((x) => x.id === c.personId);
        return p ? `${p.name}${c.role ? ` (${c.role})` : ""}` : undefined;
      })
      .filter(Boolean);
    const facts = [
      details.title ? `Title so far: ${details.title}` : "",
      `Kind of video: ${profile.name}`,
      details.tagline ? `Tagline so far: ${details.tagline}` : "",
      details.date ? `Date: ${details.date}` : "",
      people.length ? `${profile.cast}: ${people.join(", ")}` : "",
      details.maker ? `${profile.maker}: ${details.maker}` : "",
      `File name: ${video.name}`,
    ].filter(Boolean);
    const about = [
      `The video "${video.name}", ${clock(durationSec)} long: ${stills.length} stills from start to end, each after its time.`,
      listened.text
        ? `What was heard in it (machine-transcribed, by time; may contain mistakes):\n${listened.text}`
        : `Nothing was heard: ${listened.note ?? "no one speaks in the stretches listened to"}.`,
    ].join("\n");
    const reply = await ask(
      WATCH_SYSTEM,
      `Voice for the story: ${VOICE_WORDS[voice]}\n\nThe owner's facts:\n${facts.join("\n")}`,
      { about, stills },
    );
    const out = parseWatch(reply);
    if (out.saw) {
      const kept: PremiereWatched = {
        saw: out.saw,
        ...(out.poster ? { poster: out.poster } : {}),
        ...(listened.text ? { heard: listened.text } : {}),
        at: new Date().toISOString(),
      };
      await mkdir(this.dir("watched"), { recursive: true });
      await writeFile(this.dir("watched", `${id}.json`), JSON.stringify(kept));
    }
    return {
      ...out,
      heard: Boolean(listened.text),
      ...(listened.text ? {} : { listenNote: listened.note ?? "No one speaks in it." }),
    };
  }

  /** Stills for Ember to watch, spread from start to end; pulled once and kept. */
  private async watchStills(id: string, abs: string, durationSec: number) {
    const dir = this.dir("watch", id);
    await mkdir(dir, { recursive: true });
    const count = Math.max(1, Math.min(WATCH_STILLS, Math.round(durationSec / 5)));
    const crop = await this.bars(abs, durationSec);
    const out: { atSec: number; jpeg: Buffer }[] = [];
    for (let i = 0; i < count; i++) {
      const at = (durationSec * (i + 0.5)) / count;
      const file = path.join(dir, `${count}-${i + 1}.jpg`);
      if (!existsSync(file))
        await this.run(
          "ffmpeg",
          [
            "-y",
            "-ss",
            at.toFixed(2),
            "-i",
            abs,
            "-frames:v",
            "1",
            "-vf",
            `${crop ? `${crop},` : ""}scale=w=768:h=768:force_original_aspect_ratio=decrease`,
            "-q:v",
            "5",
            file,
          ],
          60_000,
        ).catch(() => "");
      const jpeg = await readFile(file).catch(() => undefined);
      if (jpeg?.length) out.push({ atSec: Math.round(at), jpeg });
    }
    if (!out.length) throw new Error("ffmpeg couldn't read stills from this video.");
    return out;
  }

  /** What's said in the video, heard with Hearth's voice; a plain reason when nothing could be. */
  private async listen(
    id: string,
    abs: string,
    durationSec: number,
  ): Promise<{ text?: string; note?: string }> {
    const hear = this.deps.hear;
    if (!hear) return { note: "Hearth's voice isn't set up here, so Ember only looked" };
    const dir = this.dir("watch", id);
    await mkdir(dir, { recursive: true });
    const parts: string[] = [];
    let note: string | undefined;
    for (const at of listenAt(durationSec)) {
      const file = path.join(dir, `heard-${at}.pcm`);
      await this.run(
        "ffmpeg",
        [
          "-y",
          "-ss",
          String(at),
          "-t",
          String(LISTEN_SEC),
          "-i",
          abs,
          "-vn",
          "-ac",
          "1",
          "-ar",
          "16000",
          "-f",
          "s16le",
          file,
        ],
        120_000,
      ).catch(() => "");
      const pcm = await readFile(file).catch(() => undefined);
      await rm(file, { force: true }).catch(() => undefined);
      // Under half a second of sound: nothing to hear (or the video has no sound at all).
      if (!pcm || pcm.length < 16_000) continue;
      try {
        const words = (await hear(pcm, 16_000)).trim();
        if (words) parts.push(`[${clock(at)}] ${words}`);
      } catch (e) {
        // Voice not set up, or still getting ready: she watches without listening.
        note = `Ember couldn't listen: ${e instanceof Error ? e.message.replace(/\.$/, "") : String(e)}`;
        break;
      }
    }
    return parts.length ? { text: parts.join("\n") } : { ...(note ? { note } : {}) };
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
      await this.sawLine(id),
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

  /** A video's trailer: being made, ready (and how), failed, or none yet. */
  async trailer(id: string): Promise<PremiereTrailer> {
    const busy = this.making.get(id);
    if (busy) return busy;
    const kept = await readFile(this.dir("trailers", `${id}.json`), "utf8").catch(() => undefined);
    if (!kept) return { state: "none" };
    const t = JSON.parse(kept) as PremiereTrailer;
    if (t.state === "ready" && !existsSync(this.trailerPath(id))) return { state: "none" };
    // Made in a run that stopped part way (Hearth restarted): it isn't being made any more.
    if (t.state === "making")
      return { state: "failed", error: "Making it was interrupted. Make it again." };
    return t;
  }

  trailerPath(id: string): string {
    return this.dir("trailers", `${id}.mp4`);
  }

  /** The lines Ember reads over the trailer, written only from what the owner entered. */
  async trailerScript(id: string, details: PremiereDetails, lengthSec: TrailerLength) {
    if (!this.deps.ask)
      throw new NotConnected(
        "Ember needs an AI connected to write this. Connect one on the AI Agent page, or write the lines yourself.",
      );
    const { video } = await this.fileOf(id);
    const s = await this.store();
    const profile = premiereProfile(details.profile);
    const people = details.cast
      .map((c) => {
        const p = s.people.find((x) => x.id === c.personId);
        return p ? `${p.name}${c.role ? ` (${c.role})` : ""}` : undefined;
      })
      .filter(Boolean);
    const facts = [
      `Title: ${details.title}`,
      `Kind of video: ${profile.name}`,
      details.tagline ? `Tagline: ${details.tagline}` : "",
      details.description ? `Its story: ${details.description}` : "",
      details.date ? `Date: ${details.date}` : "",
      people.length ? `${profile.cast}: ${people.join(", ")}` : "",
      details.maker ? `${profile.maker}: ${details.maker}` : "",
      `File name: ${video.name}`,
      await this.sawLine(id),
    ].filter(Boolean);
    // A 10-second teaser has room for one line: the one that lands the title.
    const ask =
      lengthSec === 10
        ? "Write one line for a 10-second teaser: it is the last line, so it lands the title."
        : `Write ${lengthSec === 30 ? "three" : "five"} lines for a ${lengthSec}-second trailer.`;
    const reply = await this.deps.ask(TRAILER_SYSTEM, `${ask}\n\nThe facts:\n${facts.join("\n")}`);
    return reply
      .split(/\r?\n/)
      .map((l) =>
        l
          .replace(/—/g, ", ")
          .replace(/^[\s\-*•\d.)]+/, "")
          .replace(/^["“]|["”]$/g, "")
          .trim(),
      )
      .filter((l) => l.length > 1)
      .slice(0, 8);
  }

  /**
   * Starts making the trailer (it takes a minute or two) and returns at once; trailer() says how
   * it's going. One at a time per video. The poster (a JPEG, as drawn in Studio) is the end card.
   */
  async makeTrailer(
    id: string,
    poster: Buffer,
    opts: {
      lengthSec: TrailerLength;
      voice: boolean;
      lines: string[];
      narrator?: string;
      narratorName?: string;
    },
  ): Promise<PremiereTrailer> {
    if (this.making.has(id)) return this.making.get(id)!;
    if (!(await this.ffmpeg()))
      throw new FfmpegMissing("Making a trailer needs ffmpeg on this computer.");
    if (poster.length < 4 || poster[0] !== 0xff || poster[1] !== 0xd8)
      throw new BadPicture("The poster didn't come through. Try again.");
    const eleven = opts.voice ? elevenVoiceOf(opts.narrator) : undefined;
    if (eleven && !this.deps.eleven)
      throw new NotConnected("Connect ElevenLabs first, or pick a built-in narrator.");
    if (opts.voice && !eleven && !this.deps.speak)
      throw new NotConnected(
        "The voice isn't available on this Hearth, so make the trailer without a voiceover.",
      );
    const lines = opts.voice
      ? opts.lines
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 8)
      : [];
    if (opts.voice && !lines.length)
      throw new BadPicture("Write the lines for Ember to read first, or turn her voice off.");
    const { abs } = await this.fileOf(id);
    const status: PremiereTrailer = {
      state: "making",
      step: "Finding the best moments",
      progress: 2,
      lengthSec: opts.lengthSec,
      voice: opts.voice,
      ...(opts.voice
        ? eleven
          ? {
              narrator: `el:${eleven}`,
              narratorName: (opts.narratorName ?? "ElevenLabs").trim().slice(0, 60) || "ElevenLabs",
            }
          : { narrator: narratorOf(opts.narrator).id }
        : {}),
      ...(lines.length ? { lines } : {}),
    };
    this.making.set(id, status);
    await mkdir(this.dir("trailers"), { recursive: true });
    await writeFile(this.dir("trailers", `${id}.json`), JSON.stringify(status));
    void this.buildTrailer(id, abs, poster, opts.lengthSec, lines, status)
      .then(async (done) => {
        await writeFile(this.dir("trailers", `${id}.json`), JSON.stringify(done));
      })
      .catch(async (e: unknown) => {
        const failed: PremiereTrailer = {
          state: "failed",
          error:
            e instanceof Error && e.message.length < 300
              ? e.message
              : "ffmpeg couldn't make the trailer from this video.",
        };
        await writeFile(this.dir("trailers", `${id}.json`), JSON.stringify(failed)).catch(
          () => undefined,
        );
      })
      .finally(() => this.making.delete(id));
    return status;
  }

  /** Ember's voice for one line, waiting (up to 15 minutes) while her voice first downloads. */
  private async speakWhenReady(
    text: string,
    narrator: { voice: string; speed: number },
    waiting: (words: string) => void,
  ): Promise<Buffer> {
    const until = Date.now() + 15 * 60_000;
    for (;;) {
      try {
        return await this.deps.speak!(text, narrator.voice, narrator.speed);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!/getting ready/i.test(msg) || Date.now() > until) throw e;
        const pct = /\((\d+)%\)/.exec(msg)?.[1];
        waiting(`Getting the voice ready${pct ? `, ${pct}%` : ""} (only the first time)`);
        await new Promise((r) => setTimeout(r, 4000));
      }
    }
  }

  private async buildTrailer(
    id: string,
    abs: string,
    poster: Buffer,
    lengthSec: TrailerLength,
    lines: string[],
    status: PremiereTrailer,
  ): Promise<PremiereTrailer> {
    const work = this.dir("trailers", `${id}-work`);
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true });
    const step = (words: string, progress: number) => {
      status.step = words;
      status.progress = progress;
    };
    try {
      // 0. Ember's lines first: if her voice can't speak, say so before any cutting. The built-in
      // voice downloads itself the first time it's used; that's waited for, not a failure.
      const voices: { file: string; sec: number }[] = [];
      const narrator = narratorOf(status.narrator);
      const eleven = elevenVoiceOf(status.narrator);
      for (const [i, line] of lines.entries()) {
        step(
          `Recording the voiceover${eleven ? " with ElevenLabs" : ""}, line ${i + 1} of ${lines.length}`,
          2,
        );
        // ElevenLabs sends MP3; the built-in voice a WAV. Either is made the same below.
        const wav = eleven
          ? await this.deps.eleven!.speak(line, eleven, 0.95)
          : await this.speakWhenReady(line, narrator, (words) => step(words, 2));
        const raw = path.join(work, `line${i}-raw.${eleven ? "mp3" : "wav"}`);
        await writeFile(raw, wav);
        // Silence trimmed from both ends (it was read as dead air between lines), a soft tail so
        // a line never ends on a click, and every line at the same clear level (12-09: the first
        // mix had her about 10 dB under the video's own sound).
        const file = path.join(work, `line${i}.wav`);
        await this.run(
          "ffmpeg",
          [
            "-y",
            "-i",
            raw,
            "-af",
            `silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,afade=in:st=0:d=0.08,areverse,apad=pad_dur=0.25,${NARRATOR_VOICE}`,
            "-ar",
            "48000",
            "-ac",
            "1",
            "-c:a",
            "pcm_s16le",
            file,
          ],
          60_000,
        ).catch(async (e: unknown) => {
          // A WAV can be used as it came; an MP3 can't be measured or mixed without ffmpeg.
          if (eleven) throw e;
          await writeFile(file, wav);
        });
        voices.push({ file, sec: wavSeconds(await readFile(file)) || wavSeconds(wav) || 2.5 });
      }
      step("Finding the best moments", 5);
      const durationSec = await this.duration(abs);
      const crop = await this.bars(abs, durationSec);
      const audio =
        (
          await this.run(
            "ffprobe",
            [
              "-v",
              "error",
              "-select_streams",
              "a",
              "-show_entries",
              "stream=index",
              "-of",
              "csv=p=0",
              abs,
            ],
            30_000,
          ).catch(() => "")
        ).trim().length > 0;
      // 1. Where the picture changes: one quick pass over a small copy of the picture.
      const log = await this.run(
        "ffmpeg",
        [
          "-hide_banner",
          "-i",
          abs,
          "-an",
          "-vf",
          "scale=320:-2,select='gt(scene,0.28)',showinfo",
          "-f",
          "null",
          "-",
        ],
        30 * 60_000,
        { stderr: true },
      ).catch(() => "");
      const { clipSec, count } = trailerShape(lengthSec, durationSec);
      const starts = pickMoments(durationSec, sceneTimes(log), count, clipSec);
      // 2. Each moment as its own short clip, fading in and out, the same size and sound.
      const fit = `scale=${TRAILER_SIZE}:force_original_aspect_ratio=decrease,pad=${TRAILER_SIZE}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30`;
      const parts: string[] = [];
      for (const [i, at] of starts.entries()) {
        step(
          `Cutting moment ${i + 1} of ${starts.length}`,
          8 + Math.round((i / starts.length) * 62),
        );
        const out = path.join(work, `clip${i}.mp4`);
        const fade = `fade=in:st=0:d=0.25,fade=out:st=${(clipSec - 0.3).toFixed(2)}:d=0.3`;
        const afade = `afade=in:st=0:d=0.2,afade=out:st=${(clipSec - 0.3).toFixed(2)}:d=0.3`;
        await this.run(
          "ffmpeg",
          [
            "-y",
            "-ss",
            String(at),
            "-t",
            String(clipSec),
            "-i",
            abs,
            "-f",
            "lavfi",
            "-t",
            String(clipSec),
            "-i",
            "anullsrc=r=48000:cl=stereo",
            "-filter_complex",
            `[0:v]${crop ? `${crop},` : ""}${fit},${fade}[v];${audio ? `[0:a]aresample=48000,aformat=channel_layouts=stereo,${afade}[a]` : "[1:a]anull[a]"}`,
            "-map",
            "[v]",
            "-map",
            "[a]",
            "-t",
            String(clipSec),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "21",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-ar",
            "48000",
            out,
          ],
          5 * 60_000,
        );
        parts.push(out);
      }
      if (!parts.length) throw new Error("ffmpeg couldn't cut any moments from this video.");
      // The voiceover's timing decides how long the poster stays up.
      const plan = planVoice(
        starts.length * clipSec,
        clipSec,
        voices.map((v) => v.sec),
      );
      const cardSec = plan.endCardSec;
      // 3. The poster to end on, over a blurred copy of itself.
      step("Adding the poster at the end", 74);
      const posterFile = path.join(work, "poster.jpg");
      await writeFile(posterFile, poster);
      const card = path.join(work, "card.mp4");
      await this.run(
        "ffmpeg",
        [
          "-y",
          "-loop",
          "1",
          "-t",
          String(cardSec),
          "-i",
          posterFile,
          "-f",
          "lavfi",
          "-t",
          String(cardSec),
          "-i",
          "anullsrc=r=48000:cl=stereo",
          "-filter_complex",
          `[0:v]split[a][b];[a]scale=${TRAILER_SIZE}:force_original_aspect_ratio=increase,crop=${TRAILER_SIZE},boxblur=24:2,eq=brightness=-0.18[bg];[b]scale=-2:1000[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30,fade=in:st=0:d=0.6,fade=out:st=${(cardSec - 0.7).toFixed(2)}:d=0.7[v]`,
          "-map",
          "[v]",
          "-map",
          "1:a",
          "-t",
          String(cardSec),
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-crf",
          "20",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          "-b:a",
          "160k",
          "-ar",
          "48000",
          card,
        ],
        2 * 60_000,
      );
      parts.push(card);
      // 4. Joined into one.
      step("Joining it together", 80);
      const list = path.join(work, "list.txt");
      await writeFile(
        list,
        parts.map((f) => `file '${f.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n"),
      );
      const joined = path.join(work, "joined.mp4");
      await this.run(
        "ffmpeg",
        ["-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", joined],
        2 * 60_000,
      );
      let final = joined;
      // 5. The voiceover over it (padded with silence to the end: the ducking stops when either
      // sound does, and it took the trailer's last seconds and the last line's tail with it).
      // loudnorm works at 192 kHz; back to 48 kHz after each, or the ducking ends early too. The video's own sound is evened out a little under her level,
      // stays up between lines and only dips while the narrator speaks (12-09: it was turned
      // down for the whole trailer, so it sounded muted).
      if (voices.length) {
        const at = plan.starts;
        step("Mixing the voiceover in", 93);
        const mixed = path.join(work, "mixed.mp4");
        const inputs = voices.flatMap((v) => ["-i", v.file]);
        const delays = voices
          .map(
            (_, i) =>
              `[${i + 1}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${Math.round(at[i]! * 1000)}|${Math.round(at[i]! * 1000)}[v${i}]`,
          )
          .join(";");
        await this.run(
          "ffmpeg",
          [
            "-y",
            "-i",
            joined,
            ...inputs,
            "-filter_complex",
            `${delays};${voices.map((_, i) => `[v${i}]`).join("")}amix=inputs=${voices.length}:normalize=0,${NARRATOR_CHAIN},apad,asplit[voice][key];[0:a]aresample=48000,loudnorm=I=-21:TP=-3:LRA=11,aresample=48000[raw];[raw][key]sidechaincompress=threshold=0.05:ratio=2:attack=40:release=600[bed];[bed][voice]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[a]`,
            "-map",
            "0:v",
            "-map",
            "[a]",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-shortest",
            mixed,
          ],
          3 * 60_000,
        );
        final = mixed;
      }
      step("Finishing", 97);
      const done = path.join(work, "done.mp4");
      await this.run(
        "ffmpeg",
        ["-y", "-i", final, "-c", "copy", "-movflags", "+faststart", done],
        60_000,
      );
      await rename(done, this.trailerPath(id));
      const size = (await stat(this.trailerPath(id))).size;
      return {
        state: "ready",
        lengthSec,
        voice: lines.length > 0,
        ...(lines.length
          ? {
              lines,
              narrator: status.narrator ?? narratorOf(undefined).id,
              ...(status.narratorName ? { narratorName: status.narratorName } : {}),
            }
          : {}),
        madeAt: new Date().toISOString(),
        sizeBytes: size,
      };
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * Publishes the premiere to Jellyfin (12-08): finds this video in the library by its file name,
   * then sets its title, story, tagline, date, kind and cast (locked, so a library scan doesn't
   * put the file name back), and sends the poster, a backdrop and each person's photo. Only that
   * one item's details change; the video file is never touched.
   */
  /** The servers a premiere can be sent to (Plex only when this Hearth can change it). */
  async targets(): Promise<PublishTarget[]> {
    const media = this.deps.media;
    if (!media) return [];
    return (await media.servers()).flatMap((s): PublishTarget[] =>
      s.server === "plex" && media.plexChange
        ? [{ serviceId: s.serviceId, name: s.name, server: "plex" }]
        : s.server === "jellyfin" || s.server === "emby"
          ? [{ serviceId: s.serviceId, name: s.name, server: "jellyfin" }]
          : [],
    );
  }

  async publish(
    id: string,
    poster: Buffer,
    opts: { trailer?: boolean; serviceId?: string } = {},
  ): Promise<PublishResult> {
    const media = this.deps.media;
    if (!media) throw new NotConnected("Publishing isn't available here.");
    const servers = await this.targets();
    if (!servers.length)
      throw new NotConnected(
        "Hearth isn't connected to Plex or Jellyfin yet. Add one in Hearth and try again.",
      );
    const chosen = opts.serviceId
      ? servers.find((x) => x.serviceId === opts.serviceId)
      : servers[0];
    if (!chosen) throw new NotFoundError("That server isn't one Hearth watches any more.");
    if (poster.length < 4 || poster[0] !== 0xff || poster[1] !== 0xd8)
      throw new BadPicture("The poster didn't come through. Try again.");
    const { video, abs } = await this.fileOf(id);
    const s = await this.store();
    const details = s.videos[id] ?? defaults(video.name);
    const profile = premiereProfile(details.profile);
    const fileName = path.posix.basename(video.file);
    const withTrailer = opts.trailer === true && (await this.trailer(id)).state === "ready";
    const stem = fileName.replace(/\.[^.]+$/, "");
    const words = stem
      .normalize("NFKC")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .split(/\s+/);
    const target = chosen;
    if (target.server === "plex" && media.plexChange) {
      const result = await media.plexChange(
        target.serviceId,
        `set "${details.title}"'s details in ${target.name}`,
        (call, upload) =>
          this.toPlex(call, upload, {
            id,
            name: target.name,
            details,
            profile,
            people: details.cast
              .map((c) => s.people.find((x) => x.id === c.personId)?.name)
              .filter((n): n is string => Boolean(n)),
            fileName,
            trailerDest: withTrailer
              ? path.join(path.dirname(abs), `${stem}-trailer.mp4`)
              : undefined,
            poster,
          }),
      );
      await this.markPublished(id, target.name);
      return result;
    }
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
        // The maker (Filmed by) too, when that name is in People with a photo.
        const maker = details.maker
          ? s.people.find(
              (x) => x.name.trim().toLowerCase() === details.maker!.trim().toLowerCase(),
            )
          : undefined;
        const pictured = [
          ...cast.map(({ p }) => p),
          ...(maker && !cast.some(({ p }) => p.id === maker.id)
            ? [{ ...maker, name: details.maker! }]
            : []),
        ];
        // The people (12-11): Jellyfin looks every cast name up online and took a famous actor's
        // biography, birthday and links for "Jon". These are private people: whatever it looked
        // up is cleared, and each one is locked so a scan never looks them up again.
        const named = [
          ...cast.map(({ p }) => p.name),
          ...(details.maker && !cast.some(({ p }) => p.id === maker?.id) ? [details.maker] : []),
        ];
        const lookedUp = new Set<string>();
        for (const name of named) {
          const person = after.People?.find(
            (x) => x.Name?.trim().toLowerCase() === name.trim().toLowerCase() && x.Id,
          );
          if (!person?.Id) continue;
          try {
            const full = await call<JfItem>("GET", `/Users/${admin.Id}/Items/${person.Id}`);
            const ids = full.ProviderIds as Record<string, string> | undefined;
            if (ids && Object.values(ids).some(Boolean)) lookedUp.add(person.Id);
            await call("POST", `/Items/${person.Id}`, {
              ...full,
              Overview: "",
              PremiereDate: null,
              EndDate: null,
              ProductionYear: null,
              ProductionLocations: [],
              ProviderIds: {},
              LockData: true,
            });
          } catch {
            missed.push(`keeping ${name} private (Jellyfin may show details it looked up)`);
          }
        }
        for (const p of pictured) {
          const person = after.People?.find(
            (x) => x.Name?.trim().toLowerCase() === p.name.trim().toLowerCase() && x.Id,
          );
          if (!person?.Id) continue;
          if (!p.photo) {
            // No photo in Studio, and Jellyfin had matched the name online: its picture is that
            // stranger's, so it goes. A picture set by hand in Jellyfin (no match) stays.
            if (lookedUp.has(person.Id))
              await call("DELETE", `/Items/${person.Id}/Images/Primary`).catch(() => undefined);
            continue;
          }
          const jpeg = await readFile(this.personPath(p.id)).catch(() => undefined);
          if (!jpeg) continue;
          await upload(`/Items/${person.Id}/Images/Primary`, jpeg)
            .then(() => photos++)
            .catch(() => missed.push(`${p.name}'s photo`));
        }
        if (photos) sent.push(photos === 1 ? "1 cast photo" : `${photos} cast photos`);
        // The trailer (12-08): saved next to the video as "<name>-trailer.mp4", the way Jellyfin
        // finds a film's own trailer, then that one item is looked at again. Only when asked; it's
        // the one file Studio ever puts in a video folder, and it's checked, not assumed.
        if (withTrailer) {
          const dest = path.join(path.dirname(abs), `${stem}-trailer.mp4`);
          try {
            await copyFile(this.trailerPath(id), dest);
            await call(
              "POST",
              `/Items/${item.Id}/Refresh?Recursive=false&MetadataRefreshMode=Default&ImageRefreshMode=None&ReplaceAllMetadata=false`,
            );
            let seen = 0;
            for (let i = 0; i < 6 && !seen; i++) {
              await new Promise((r) => setTimeout(r, i ? 2000 : 1000));
              seen = (
                await call<unknown[]>("GET", `/Users/${admin.Id}/Items/${item.Id}/LocalTrailers`)
              ).length;
            }
            if (seen) sent.push("the trailer");
            else
              missed.push(
                `the trailer (it's saved next to the video as ${path.basename(dest)}, but this library doesn't show it yet: a library scan may pick it up, and home video libraries may not show trailers at all)`,
              );
          } catch {
            missed.push("the trailer");
          }
        }
        const result: PublishResult = { server: target.name, sent, missed };
        await this.markPublished(id, target.name);
        return result;
      },
    );
  }

  private async markPublished(id: string, server: string): Promise<void> {
    const latest = await this.store();
    await this.save({
      ...latest,
      published: {
        ...(latest.published ?? {}),
        [id]: { at: new Date().toISOString(), server },
      },
    });
  }

  /**
   * Publishing to Plex (12-09), with the calls python-plexapi makes: finds the video in a film
   * library by its file name, sets its title, story, tagline, date and kind and the cast's names
   * (locked, so Plex's own matching doesn't put the file name back), then uploads the poster and
   * a backdrop. Plex doesn't take a cast member's role or photo this way, and says so.
   */
  private async toPlex(
    call: <R>(method: "GET" | "PUT" | "POST", path: string) => Promise<R>,
    upload: (path: string, jpeg: Buffer) => Promise<void>,
    o: {
      id: string;
      name: string;
      details: PremiereDetails;
      profile: ReturnType<typeof premiereProfile>;
      people: string[];
      fileName: string;
      trailerDest?: string;
      poster: Buffer;
    },
  ): Promise<PublishResult> {
    const { details } = o;
    const base = (f: string) => f.replaceAll("\\", "/").split("/").pop();
    const libs = await call<{ MediaContainer?: { Directory?: { key: string; type: string }[] } }>(
      "GET",
      "/library/sections",
    );
    let item: PlexMeta | undefined;
    let section: string | undefined;
    const PAGE = 500;
    find: for (const lib of (libs.MediaContainer?.Directory ?? []).filter(
      (d) => d.type === "movie",
    )) {
      for (let start = 0; start < 50_000; start += PAGE) {
        const page = await call<{ MediaContainer?: { Metadata?: PlexMeta[] } }>(
          "GET",
          `/library/sections/${encodeURIComponent(lib.key)}/all?type=1&X-Plex-Container-Start=${start}&X-Plex-Container-Size=${PAGE}`,
        );
        const list = page.MediaContainer?.Metadata ?? [];
        item = list.find((m) =>
          m.Media?.some((md) => md.Part?.some((pt) => pt.file && base(pt.file) === o.fileName)),
        );
        if (item) {
          section = lib.key;
          break find;
        }
        if (list.length < PAGE) break;
      }
    }
    if (!item || !section)
      throw new ConflictError(
        `${o.name} doesn't have "${o.fileName}" in a movie or other videos library yet. Let it scan the library, then try again.`,
      );
    const key = item.ratingKey;
    const now =
      (
        await call<{ MediaContainer?: { Metadata?: PlexMeta[] } }>(
          "GET",
          `/library/metadata/${encodeURIComponent(key)}`,
        )
      ).MediaContainer?.Metadata?.[0] ?? item;
    const edit = (q: URLSearchParams) =>
      call("PUT", `/library/sections/${encodeURIComponent(section!)}/all?${q.toString()}`);
    const people = [...new Set(o.people)];
    const want = {
      genre: [o.profile.name],
      actor: people,
      director: details.maker ? [details.maker] : [],
    };
    const had = { genre: now.Genre, actor: now.Role, director: now.Director };
    // Old tags that shouldn't stay come off first, then the fields and the new tags go on.
    const drop = new URLSearchParams({ type: "1", id: key });
    for (const tag of ["genre", "actor", "director"] as const) {
      const gone = (had[tag] ?? []).map((t) => t.tag).filter((t) => !want[tag].includes(t));
      if (gone.length) drop.set(`${tag}[].tag.tag-`, gone.map(encodeURIComponent).join(","));
    }
    if ([...drop.keys()].length > 2) await edit(drop);
    const q = new URLSearchParams({ type: "1", id: key });
    const field = (name: string, value: string) => {
      q.set(`${name}.value`, value);
      q.set(`${name}.locked`, "1");
    };
    field("title", details.title);
    if (details.description !== undefined) field("summary", details.description);
    field("tagline", details.tagline ?? "");
    if (details.date) {
      field("originallyAvailableAt", details.date);
      field("year", details.date.slice(0, 4));
    }
    for (const tag of ["genre", "actor", "director"] as const) {
      want[tag].forEach((v, i) => q.set(`${tag}[${i}].tag.tag`, v));
      q.set(`${tag}.locked`, "1");
    }
    await edit(q);
    const sent = ["title, story, tagline, date and kind"];
    const missed: string[] = [];
    const crew = people.length + want.director.length;
    if (crew)
      sent.push(
        `${crew === 1 ? "1 name" : `${crew} names`} in the cast (Plex shows names only: roles and photos stay in Studio)`,
      );
    await upload(`/library/metadata/${encodeURIComponent(key)}/posters`, o.poster)
      .then(() => sent.push("the poster"))
      .catch(() => missed.push("the poster"));
    if (details.posterFrame !== undefined) {
      const still = await readFile(this.framePath(o.id, details.posterFrame)).catch(
        () => undefined,
      );
      if (still)
        await upload(`/library/metadata/${encodeURIComponent(key)}/arts`, still)
          .then(() => sent.push("a backdrop from the video"))
          .catch(() => missed.push("the backdrop"));
    }
    // The trailer: saved next to the video as "<name>-trailer.mp4", Plex's name for a local
    // trailer, then the one item is refreshed and its extras checked, not assumed.
    if (o.trailerDest) {
      try {
        await copyFile(this.trailerPath(o.id), o.trailerDest);
        await call("PUT", `/library/metadata/${encodeURIComponent(key)}/refresh`);
        let seen = 0;
        for (let i = 0; i < 6 && !seen; i++) {
          await new Promise((r) => setTimeout(r, i ? 2000 : 1000));
          seen =
            (
              await call<{ MediaContainer?: { Metadata?: unknown[] } }>(
                "GET",
                `/library/metadata/${encodeURIComponent(key)}/extras`,
              )
            ).MediaContainer?.Metadata?.length ?? 0;
        }
        if (seen) sent.push("the trailer");
        else
          missed.push(
            `the trailer (it's saved next to the video as ${path.basename(o.trailerDest)}, but ${o.name} doesn't show it yet: a library scan may pick it up, and Plex shows local trailers only when the library's "Use local assets" setting is on)`,
          );
      } catch {
        missed.push("the trailer");
      }
    }
    return { server: o.name, sent, missed };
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
/** Plex's and Jellyfin's names for a video's extras: folders, and the end of a file's name. */
const EXTRAS_FOLDER =
  /^(trailers?|extras|behind the scenes|deleted scenes|featurettes|interviews|scenes|shorts|bloopers|other|clips)$/i;
const EXTRA_FILE =
  /-(trailer|behindthescenes|deleted|featurette|interview|scene|short|blooper|other|clip|extra)$/i;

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
        // A video's own extras ("trailers", "behind the scenes"...), the way Plex and Jellyfin
        // keep them, aren't videos to present.
        if (left > 0 && !EXTRAS_FOLDER.test(e.name)) await walk([...rel, e.name], left - 1);
      } else if (
        PREMIERE_VIDEO_EXTENSIONS.includes(path.extname(e.name).toLowerCase()) &&
        // A trailer saved next to its video (Studio's "<name>-trailer.mp4") isn't one either.
        !EXTRA_FILE.test(path.parse(e.name).name)
      ) {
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
  // Ember watches the video (12-10) and suggests titles, taglines and the story from it.
  app.post<{ Params: { id: string } }>(
    "/api/premieres/videos/:id/watch",
    async (request, reply) => {
      owner(request);
      const b = z
        .object({ voice: z.enum(STORY_VOICES), details: Details })
        .strict()
        .parse(request.body);
      try {
        return await premieres.watch(request.params.id, b.voice, b.details);
      } catch (e) {
        return failing(e, reply);
      }
    },
  );
  app.get<{ Params: { id: string } }>("/api/premieres/videos/:id/watched", async (request) => {
    owner(request);
    return { watched: (await premieres.watched(request.params.id)) ?? null };
  });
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
  app.get("/api/premieres/targets", async (request) => {
    owner(request);
    return { targets: await premieres.targets() };
  });
  app.post<{ Params: { id: string } }>(
    "/api/premieres/videos/:id/publish",
    { bodyLimit: 8 * 1024 * 1024 },
    async (request, reply) => {
      owner(request);
      const b = z
        .object({
          poster: z.string().min(8).max(8_000_000),
          trailer: z.boolean().optional(),
          serviceId: z.string().min(1).max(100).optional(),
        })
        .strict()
        .parse(request.body);
      try {
        return await premieres.publish(request.params.id, Buffer.from(b.poster, "base64"), {
          trailer: b.trailer === true,
          ...(b.serviceId ? { serviceId: b.serviceId } : {}),
        });
      } catch (e) {
        return failing(e, reply);
      }
    },
  );

  // Trailers (12-08): the lines Ember reads, making one, how it's going, and the file itself.
  const Length = z.union([
    z.literal(TRAILER_LENGTHS[0]),
    z.literal(TRAILER_LENGTHS[1]),
    z.literal(TRAILER_LENGTHS[2]),
  ]);
  app.post<{ Params: { id: string } }>(
    "/api/premieres/videos/:id/trailer/script",
    async (request, reply) => {
      owner(request);
      const b = z.object({ details: Details, lengthSec: Length }).strict().parse(request.body);
      try {
        return {
          lines: await premieres.trailerScript(request.params.id, b.details, b.lengthSec),
        };
      } catch (e) {
        return failing(e, reply);
      }
    },
  );
  app.get<{ Params: { id: string } }>("/api/premieres/videos/:id/trailer", async (request) => {
    owner(request);
    return premieres.trailer(request.params.id);
  });
  app.post<{ Params: { id: string } }>(
    "/api/premieres/videos/:id/trailer",
    { bodyLimit: 8 * 1024 * 1024 },
    async (request, reply) => {
      owner(request);
      const b = z
        .object({
          poster: z.string().min(8).max(8_000_000),
          lengthSec: Length,
          voice: z.boolean(),
          lines: z.array(z.string().max(300)).max(8),
          narrator: z
            .union([
              z.enum(TRAILER_NARRATORS.map((n) => n.id) as [TrailerNarrator, ...TrailerNarrator[]]),
              z.string().regex(ELEVEN_NARRATOR),
            ])
            .optional(),
          narratorName: z.string().max(60).optional(),
        })
        .strict()
        .parse(request.body);
      try {
        return await premieres.makeTrailer(request.params.id, Buffer.from(b.poster, "base64"), {
          lengthSec: b.lengthSec,
          voice: b.voice,
          lines: b.lines,
          ...(b.narrator ? { narrator: b.narrator } : {}),
          ...(b.narratorName ? { narratorName: b.narratorName } : {}),
        });
      } catch (e) {
        return failing(e, reply);
      }
    },
  );
  // The trailer to play or save, with ranges so the player can skip around.
  app.get<{ Params: { id: string }; Querystring: { download?: string } }>(
    "/api/premieres/videos/:id/trailer.mp4",
    async (request, reply) => {
      owner(request);
      if ((await premieres.trailer(request.params.id)).state !== "ready")
        throw new NotFoundError("There's no trailer for this video yet.");
      const bytes = await readFile(premieres.trailerPath(request.params.id)).catch(() => undefined);
      if (!bytes) throw new NotFoundError("There's no trailer for this video yet.");
      reply
        .type("video/mp4")
        .header("accept-ranges", "bytes")
        .header("cache-control", "private, no-cache");
      if (request.query.download !== undefined)
        reply.header("content-disposition", 'attachment; filename="trailer.mp4"');
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.range ?? ""));
      if (m && (m[1] || m[2])) {
        const size = bytes.length;
        let start = m[1] ? Number(m[1]) : size - Number(m[2]);
        let end = m[1] && m[2] ? Number(m[2]) : size - 1;
        start = Math.max(0, start);
        end = Math.min(size - 1, end);
        if (start > end) return reply.code(416).header("content-range", `bytes */${size}`).send();
        return reply
          .code(206)
          .header("content-range", `bytes ${start}-${end}/${size}`)
          .send(bytes.subarray(start, end + 1));
      }
      return reply.send(bytes);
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
