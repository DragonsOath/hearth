import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import type { ImportFormat, ImporterView, TrackTags } from "@dragon-control/core";

/**
 * The importer's tools (Media Importer, 12-14): yt-dlp, FFmpeg and Node (yt-dlp's JavaScript
 * runtime for sites that need one) in one container Hearth installs, "hearth-importer". Hearth
 * runs them with `docker exec`, as the owner's own account, never through a shell, so no
 * title or link is ever read as a command.
 *
 * The container sees two folders only: its tools (./tools beside its Compose file, where yt-dlp
 * lives in its own Python environment so it can be updated on its own, without a Hearth release)
 * and the importer's working folder, a hidden ".hearth-importer" inside the music folder, so a
 * finished song moves into the library in one rename on the same drive. It runs read-only, with
 * no added privileges, and never sees the rest of the library.
 */

export const CONTAINER = "hearth-importer";
/** The image is built here from the Compose file's own recipe (no registry). */
export const IMAGE = "hearth-importer:1";
/** The container's view of the working folder. */
export const WORK_IN = "/work";
/** The hidden working folder Hearth keeps inside the music folder. */
export const WORK_DIR = ".hearth-importer";
/**
 * yt-dlp is installed from PyPI (its official channel) into the tools folder, the newest release
 * at setup; after that it changes only when the owner presses Update (never on its own).
 */

export interface Entry {
  /** extractor:id, lowercased ("youtube:dqw4w9wgxcq"): the song's identity across playlists. */
  key: string;
  url: string;
  title: string;
  channel?: string;
  /** Seconds. */
  duration?: number;
}

export interface Listing {
  kind: "playlist" | "single";
  title: string;
  entries: Entry[];
}

/** What the source says about a song (YouTube Music's song pages name the artist and album). */
export interface SourceInfo {
  title: string;
  channel?: string;
  duration?: number;
  artist?: string;
  track?: string;
  album?: string;
  year?: number;
}

export interface Downloaded {
  /** The file on this machine (inside the working folder). */
  file: string;
  ext: string;
  info: SourceInfo;
}

export interface DownloadOptions {
  /** A folder of its own inside the working folder, on this machine. */
  dir: string;
  format: ImportFormat;
  quality: number;
  bandwidthKBs: number;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

export class Unavailable extends Error {}
export class EngineMissing extends Error {}

export interface ImporterTools {
  status(): Promise<ImporterView["engine"]>;
  /** Writes the Compose file for this music folder, builds and starts the container, installs yt-dlp. */
  install(library: string): Promise<void>;
  /** Updates yt-dlp to the newest release (sites change often). The version after. */
  updateYtdlp(): Promise<string>;
  list(url: string, signal?: AbortSignal): Promise<Listing>;
  download(entry: Entry, opts: DownloadOptions): Promise<Downloaded>;
  /** Writes the tags (and the cover, where the format holds one) into a new file beside it. */
  tag(file: string, tags: TrackTags, cover?: string): Promise<string>;
}

/* ---------- The real tools: the container ---------- */

export interface Run {
  (
    cmd: string,
    args: string[],
    opts?: { timeoutMs?: number; signal?: AbortSignal; onLine?: (line: string) => void },
  ): Promise<{ code: number; out: string; err: string }>;
}

/** Runs a program (never through a shell), with its output, a time limit and a stop signal. */
export const runProgram: Run = (cmd, args, opts = {}) =>
  new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let err = "";
    let partial = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), opts.timeoutMs ?? 120_000);
    const stop = () => p.kill("SIGKILL");
    opts.signal?.addEventListener("abort", stop, { once: true });
    p.stdout.on("data", (b: Buffer) => {
      const s = b.toString();
      if (out.length < 64 * 1024 * 1024) out += s;
      if (opts.onLine) {
        partial += s;
        const lines = partial.split(/\r?\n|\r/);
        partial = lines.pop() ?? "";
        for (const l of lines) opts.onLine(l);
      }
    });
    p.stderr.on("data", (b: Buffer) => {
      if (err.length < 256 * 1024) err += b.toString();
    });
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", stop);
      resolve({ code: code ?? 1, out, err });
    });
  });

/** The Compose file: one container, read-only, no added privileges, only its two folders. */
export function importerCompose(input: { library: string; uid: number; gid: number }): string {
  const q = (s: string) => JSON.stringify(s);
  return `# Hearth's Media Importer: yt-dlp, FFmpeg and Node, run by Hearth with docker exec.
# Written by Hearth; changes here are replaced the next time the importer is set up.
name: hearth-importer
services:
  importer:
    container_name: ${CONTAINER}
    image: ${IMAGE}
    build:
      context: .
      dockerfile_inline: |
        FROM alpine:3.21
        RUN apk add --no-cache ffmpeg nodejs python3 ca-certificates
    command: ["sleep", "infinity"]
    init: true
    user: "${input.uid}:${input.gid}"
    environment:
      HOME: /tools
      XDG_CACHE_HOME: /tools/cache
      PYTHONDONTWRITEBYTECODE: "1"
    read_only: true
    tmpfs:
      - /tmp
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    volumes:
      - ./tools:/tools
      - ${q(`${input.library.replace(/\/+$/, "")}/${WORK_DIR}:${WORK_IN}`)}
    restart: unless-stopped
`;
}

/** The container's path for a file inside the working folder on this machine. */
export function inContainer(library: string, file: string): string {
  const work = path.resolve(library, WORK_DIR);
  const rel = path.relative(work, path.resolve(file));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel))
    throw new Error("That file is outside the importer's folder.");
  return `${WORK_IN}/${rel.split(path.sep).join("/")}`;
}

const YTDLP = "/tools/venv/bin/yt-dlp";

/** yt-dlp's arguments shared by every call: be polite to the source, never ask twice as fast. */
const POLITE = [
  "--no-warnings",
  "--sleep-requests",
  "1",
  "--retries",
  "3",
  "--js-runtimes",
  "node",
];

function keyOf(j: { ie_key?: string; extractor_key?: string; extractor?: string; id?: string }) {
  const ex = (j.ie_key ?? j.extractor_key ?? j.extractor ?? "web")
    .toLowerCase()
    .replace(/:.*$/, "");
  return `${ex}:${String(j.id ?? "").toLowerCase()}`;
}

/** yt-dlp's -J for a link: a playlist's entries (flat), or one song. */
export function listingOf(raw: unknown, url: string): Listing {
  const j = raw as {
    _type?: string;
    title?: string;
    id?: string;
    ie_key?: string;
    extractor_key?: string;
    webpage_url?: string;
    url?: string;
    channel?: string;
    uploader?: string;
    duration?: number;
    entries?: (Record<string, unknown> | null)[];
  };
  const one = (e: Record<string, unknown>): Entry | undefined => {
    const id = e.id ? String(e.id) : undefined;
    if (!id) return undefined;
    const link = String(e.webpage_url ?? e.url ?? "");
    if (!/^https?:\/\//.test(link)) return undefined;
    const channel = (e.channel ?? e.uploader) as string | undefined;
    return {
      key: keyOf(e as never),
      url: link,
      title: String(e.title ?? id),
      ...(channel ? { channel: String(channel) } : {}),
      ...(typeof e.duration === "number" ? { duration: Math.round(e.duration) } : {}),
    };
  };
  if (j._type === "playlist" || Array.isArray(j.entries)) {
    const entries: Entry[] = [];
    const seen = new Set<string>();
    for (const e of j.entries ?? []) {
      if (!e) continue;
      // A channel's tabs (Videos, Shorts) come back as playlists inside the playlist.
      if (Array.isArray((e as { entries?: unknown }).entries)) {
        for (const x of listingOf(e, url).entries)
          if (!seen.has(x.key) && seen.add(x.key)) entries.push(x);
        continue;
      }
      const x = one(e);
      if (x && !seen.has(x.key)) {
        seen.add(x.key);
        entries.push(x);
      }
    }
    return { kind: "playlist", title: j.title ?? "Playlist", entries };
  }
  const x = one({ ...j, webpage_url: j.webpage_url ?? url } as Record<string, unknown>);
  return { kind: "single", title: j.title ?? "Song", entries: x ? [x] : [] };
}

/** A failure yt-dlp reports, in plain words, and whether trying again could help. */
export function ytdlpFailure(
  err: string,
  what: "song" | "link" = "song",
): { message: string; retry: boolean } {
  const e = err.toLowerCase();
  // Reading a link (usually a playlist): YouTube answers "does not exist" for a private one too.
  if (
    what === "link" &&
    /playlist does not exist|this playlist is private|playlist is unavailable/.test(e)
  )
    return {
      message:
        "The source says this playlist doesn't exist. If it's yours, it's probably Private: set it to Unlisted or Public, then paste its Share link again.",
      retry: false,
    };
  if (
    /private video|video unavailable|has been removed|account .* terminated|not available in your country|members-only|join this channel|copyright|this video is no longer available|does not exist/.test(
      e,
    )
  )
    return { message: "The source says this song isn't available.", retry: false };
  if (/sign in to confirm your age|age-restricted|sign in to confirm/.test(e))
    return { message: "The source wants a sign-in for this one, so it's skipped.", retry: false };
  if (/drm|protected/.test(e))
    return { message: "This one is copy-protected, so it can't be imported.", retry: false };
  if (/http error 429|too many requests|rate.?limit/.test(e))
    return {
      message: "The source asked Hearth to slow down; it will try again later.",
      retry: true,
    };
  if (/unsupported url/.test(e))
    return { message: "Hearth can't import from that site.", retry: false };
  const line = err
    .split("\n")
    .find((l) => /ERROR:/.test(l))
    ?.replace(/^.*ERROR:\s*/, "");
  return { message: line?.slice(0, 200) || "The download failed.", retry: true };
}

export class DockerTools implements ImporterTools {
  constructor(
    private readonly d: {
      appsRoot: string;
      uid: number;
      gid: number;
      run?: Run;
      fetch?: typeof fetch;
    },
  ) {}

  private get run(): Run {
    return this.d.run ?? runProgram;
  }

  private get dir() {
    return path.join(this.d.appsRoot, CONTAINER);
  }

  private exec(args: string[], opts?: Parameters<Run>[2]) {
    return this.run(
      "docker",
      ["exec", "-u", `${this.d.uid}:${this.d.gid}`, CONTAINER, ...args],
      opts,
    );
  }

  async status(): Promise<ImporterView["engine"]> {
    const docker = await this.run("docker", ["version", "--format", "{{.Server.Version}}"], {
      timeoutMs: 15_000,
    }).catch(() => ({ code: 127, out: "", err: "" }));
    if (docker.code !== 0)
      return {
        state: "no-docker",
        message: "Docker isn't running on this computer (or Hearth isn't allowed to use it).",
      };
    const state = await this.run("docker", ["inspect", "-f", "{{.State.Running}}", CONTAINER], {
      timeoutMs: 15_000,
    });
    if (state.code !== 0) return { state: "missing" };
    if (state.out.trim() !== "true")
      return { state: "stopped", message: "The importer isn't running." };
    const [y, f] = await Promise.all([
      this.exec([YTDLP, "--version"], { timeoutMs: 30_000 }).catch(() => undefined),
      this.exec(["ffmpeg", "-version"], { timeoutMs: 30_000 }).catch(() => undefined),
    ]);
    if (!y || y.code !== 0) return { state: "installing", message: "yt-dlp isn't installed yet." };
    return {
      state: "ready",
      ytdlp: y.out.trim(),
      ...(f?.code === 0 ? { ffmpeg: /ffmpeg version (\S+)/.exec(f.out)?.[1] ?? "installed" } : {}),
    };
  }

  async install(library: string): Promise<void> {
    if (!path.isAbsolute(library)) throw new Error("The music folder must be a full path.");
    await fs.mkdir(path.join(this.dir, "tools"), { recursive: true });
    await fs.mkdir(path.join(library, WORK_DIR), { recursive: true });
    // Plex and Jellyfin skip a folder holding .plexignore / .ignore: the half-done files in the
    // working folder never show up in a library.
    await fs.writeFile(path.join(library, WORK_DIR, ".plexignore"), "*\n").catch(() => undefined);
    await fs.writeFile(path.join(library, WORK_DIR, ".ignore"), "").catch(() => undefined);
    const file = path.join(this.dir, "compose.yaml");
    await fs.writeFile(file, importerCompose({ library, uid: this.d.uid, gid: this.d.gid }), {
      mode: 0o644,
    });
    const up = await this.run("docker", ["compose", "-f", file, "up", "-d", "--build"], {
      timeoutMs: 10 * 60_000,
    });
    if (up.code !== 0)
      throw new Error(
        `Docker couldn't start the importer: ${up.err.trim().split("\n").pop() ?? ""}`,
      );
    if (!existsSync(path.join(this.dir, "tools", "venv", "bin", "yt-dlp"))) {
      const venv = await this.exec(["python3", "-m", "venv", "/tools/venv"], {
        timeoutMs: 5 * 60_000,
      });
      if (venv.code !== 0)
        throw new Error("The importer couldn't make yt-dlp's Python environment.");
      const pip = await this.exec(
        ["/tools/venv/bin/pip", "install", "--no-cache-dir", "yt-dlp[default]"],
        { timeoutMs: 10 * 60_000 },
      );
      if (pip.code !== 0) throw new Error("The importer couldn't install yt-dlp.");
    }
  }

  async updateYtdlp(): Promise<string> {
    const pip = await this.exec(
      ["/tools/venv/bin/pip", "install", "--no-cache-dir", "-U", "yt-dlp[default]"],
      { timeoutMs: 10 * 60_000 },
    );
    if (pip.code !== 0) throw new Error("yt-dlp couldn't be updated; the one there stays.");
    return (await this.exec([YTDLP, "--version"], { timeoutMs: 30_000 })).out.trim();
  }

  async list(url: string, signal?: AbortSignal): Promise<Listing> {
    const r = await this.exec([YTDLP, ...POLITE, "--flat-playlist", "-J", "--", url], {
      timeoutMs: 10 * 60_000,
      ...(signal ? { signal } : {}),
    });
    if (r.code !== 0) {
      const f = ytdlpFailure(r.err, "link");
      throw f.retry ? new Error(f.message) : new Unavailable(f.message);
    }
    return listingOf(JSON.parse(r.out), url);
  }

  async download(entry: Entry, o: DownloadOptions): Promise<Downloaded> {
    const library = path.resolve(o.dir, "..", "..", "..");
    const dirIn = inContainer(library, o.dir);
    const audio =
      o.format === "original"
        ? ["--audio-format", "best"]
        : [
            "--audio-format",
            o.format,
            ...(o.format === "flac" ? [] : ["--audio-quality", `${o.quality}K`]),
          ];
    const r = await this.exec(
      [
        YTDLP,
        ...POLITE,
        "--no-playlist",
        "--newline",
        "--progress-template",
        "download:HEARTH %(progress._percent_str)s",
        "-f",
        "bestaudio/best",
        "-x",
        ...audio,
        ...(o.bandwidthKBs > 0 ? ["--limit-rate", `${o.bandwidthKBs}K`] : []),
        "--write-info-json",
        "--write-thumbnail",
        "--convert-thumbnails",
        "jpg",
        "-o",
        `${dirIn}/audio.%(ext)s`,
        "-o",
        `thumbnail:${dirIn}/cover.%(ext)s`,
        "-o",
        `infojson:${dirIn}/info`,
        "--",
        entry.url,
      ],
      {
        timeoutMs: 60 * 60_000,
        ...(o.signal ? { signal: o.signal } : {}),
        onLine: (l) => {
          const m = /HEARTH\s+([\d.]+)%/.exec(l);
          if (m) o.onProgress?.(Number(m[1]));
        },
      },
    );
    if (o.signal?.aborted) throw new Error("Cancelled.");
    if (r.code !== 0) {
      const f = ytdlpFailure(r.err);
      throw f.retry ? new Error(f.message) : new Unavailable(f.message);
    }
    const files = await fs.readdir(o.dir);
    const audioFile = files.find((f) => f.startsWith("audio.") && !f.endsWith(".part"));
    if (!audioFile) throw new Error("The download finished without a song file.");
    const info = await fs
      .readFile(path.join(o.dir, "info.info.json"), "utf8")
      .then((s) => JSON.parse(s) as Record<string, unknown>)
      .catch(() => ({}) as Record<string, unknown>);
    return {
      file: path.join(o.dir, audioFile),
      ext: path.extname(audioFile).slice(1),
      info: infoOf(info, entry),
    };
  }

  async tag(file: string, tags: TrackTags, cover?: string): Promise<string> {
    const library = path.resolve(path.dirname(file), "..", "..", "..");
    const ext = path.extname(file).slice(1).toLowerCase();
    const out = path.join(path.dirname(file), `tagged.${ext}`);
    const withCover = Boolean(cover) && ["mp3", "m4a", "flac"].includes(ext);
    const args = [
      "ffmpeg",
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      inContainer(library, file),
      ...(withCover ? ["-i", inContainer(library, cover!)] : []),
      "-map",
      "0:a",
      ...(withCover ? ["-map", "1:v", "-disposition:v:0", "attached_pic"] : []),
      "-c",
      "copy",
      "-map_metadata",
      "-1",
      ...ffmpegTags(tags).flatMap(([k, v]) => ["-metadata", `${k}=${v}`]),
      ...(ext === "mp3" ? ["-id3v2_version", "3"] : []),
      inContainer(library, out),
    ];
    const r = await this.exec(args, { timeoutMs: 5 * 60_000 });
    if (r.code !== 0) throw new Error("FFmpeg couldn't write the song's details.");
    return out;
  }
}

/** The tags, as FFmpeg's names for them (they land as ID3, MP4 atoms or Vorbis comments). */
export function ffmpegTags(t: TrackTags): [string, string][] {
  const out: [string, string][] = [
    ["title", t.title],
    ["artist", t.artist],
    ["album", t.album],
    ["album_artist", t.albumArtist || t.artist],
  ];
  if (t.year) out.push(["date", String(t.year)]);
  if (t.genre) out.push(["genre", t.genre]);
  if (t.track) out.push(["track", t.trackCount ? `${t.track}/${t.trackCount}` : String(t.track)]);
  if (t.disc) out.push(["disc", t.discCount ? `${t.disc}/${t.discCount}` : String(t.disc)]);
  if (t.recordingId) out.push(["MUSICBRAINZ_TRACKID", t.recordingId]);
  if (t.releaseId) out.push(["MUSICBRAINZ_ALBUMID", t.releaseId]);
  // No line breaks or control characters in a tag.
  // eslint-disable-next-line no-control-regex
  return out.map(([k, v]) => [k, v.replace(/[\u0000-\u001f\u007f]/g, " ").trim()]);
}

export function infoOf(j: Record<string, unknown>, entry: Entry): SourceInfo {
  const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const year =
    typeof j.release_year === "number"
      ? j.release_year
      : /^\d{4}/.test(String(j.release_date ?? ""))
        ? Number(String(j.release_date).slice(0, 4))
        : undefined;
  // The main artist: YouTube Music's "artist" joins everyone it credits (songwriters too), so
  // the first of its "artists" list comes first.
  const artist =
    (Array.isArray(j.artists) ? s(j.artists[0]) : undefined) ?? s(j.artist) ?? s(j.creator);
  const channel = s(j.channel) ?? s(j.uploader) ?? entry.channel;
  const duration = typeof j.duration === "number" ? Math.round(j.duration) : entry.duration;
  return {
    title: s(j.title) ?? entry.title,
    ...(channel ? { channel } : {}),
    ...(duration ? { duration } : {}),
    ...(artist ? { artist } : {}),
    ...(s(j.track) ? { track: s(j.track)! } : {}),
    ...(s(j.album) ? { album: s(j.album)! } : {}),
    ...(year ? { year } : {}),
  };
}

/** A file's size and SHA-256. */
export async function digest(file: string): Promise<{ bytes: number; sha256: string }> {
  const buf = await fs.readFile(file);
  return { bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") };
}

/* ---------- Fake tools: tests and the sample Hearth ---------- */

/**
 * Stands in for the container: playlists and songs from a table, a "song" is a small file. A
 * song whose key is in `unavailable` fails as removed; in `flaky`, it fails once then works.
 */
export class FakeTools implements ImporterTools {
  installed = false;
  listings = new Map<string, Listing>();
  info = new Map<string, Partial<SourceInfo>>();
  unavailable = new Set<string>();
  flaky = new Set<string>();
  calls: string[] = [];
  /** Downloads wait for this (tests hold songs "downloading"). */
  gate?: Promise<void>;
  ytdlp = "2026.11.29";

  async status(): Promise<ImporterView["engine"]> {
    return this.installed
      ? { state: "ready", ytdlp: this.ytdlp, ffmpeg: "7.1" }
      : { state: "missing" };
  }
  async install(library: string) {
    this.calls.push(`install ${library}`);
    await fs.mkdir(path.join(library, WORK_DIR), { recursive: true });
    this.installed = true;
  }
  async updateYtdlp() {
    this.ytdlp = "2026.12.10";
    return this.ytdlp;
  }
  async list(url: string): Promise<Listing> {
    this.calls.push(`list ${url}`);
    const l = this.listings.get(url);
    if (!l) throw new Unavailable("Hearth can't import from that site.");
    return structuredClone(l);
  }
  async download(entry: Entry, o: DownloadOptions): Promise<Downloaded> {
    this.calls.push(`download ${entry.key}`);
    if (this.gate) await this.gate;
    if (o.signal?.aborted) throw new Error("Cancelled.");
    if (this.unavailable.has(entry.key))
      throw new Unavailable("The source says this song isn't available.");
    if (this.flaky.delete(entry.key)) throw new Error("The connection dropped.");
    o.onProgress?.(50);
    await fs.mkdir(o.dir, { recursive: true });
    const ext = o.format === "original" ? "opus" : o.format;
    const file = path.join(o.dir, `audio.${ext}`);
    await fs.writeFile(file, `audio:${entry.key}`);
    o.onProgress?.(100);
    return {
      file,
      ext,
      info: {
        title: entry.title,
        ...(entry.channel ? { channel: entry.channel } : {}),
        ...(entry.duration ? { duration: entry.duration } : {}),
        ...this.info.get(entry.key),
      },
    };
  }
  async tag(file: string, tags: TrackTags): Promise<string> {
    const out = path.join(path.dirname(file), `tagged${path.extname(file)}`);
    await fs.copyFile(file, out);
    await fs.writeFile(`${out}.tags.json`, JSON.stringify(tags));
    return out;
  }
}
