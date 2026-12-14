/**
 * Media Importer (the owner's spec, 2026-12-14; SIDELINED: on its own branch until he has tested
 * it). Songs from links and whole playlists the person is allowed to download are fetched by an
 * importer container Hearth installs (yt-dlp, FFmpeg), identified against MusicBrainz, tagged,
 * filed as Artist/Album/01 - Title, and the playlists made again in Plex for Plexamp. Subscribed
 * playlists are checked on a schedule and only new songs are fetched. Nothing in the library is
 * ever deleted by the importer.
 *
 * This file holds the shared shapes and the pure rules (title cleanup, version flags, match
 * scoring, safe names and the folder layout), so the server and the panel agree and they are
 * tested on their own.
 */

// core has neither the DOM nor Node typings; both runtimes have URL (as embed.ts does).
declare const URL: new (input: string) => {
  protocol: string;
  hostname: string;
  port: string;
  username: string;
  password: string;
};

/** Output formats. "original" keeps the source's own audio (no re-encoding). */
export const IMPORT_FORMATS = ["original", "mp3", "m4a", "opus", "flac"] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

/** How often a subscribed playlist is checked for new songs. */
export const SYNC_INTERVALS = ["1h", "6h", "12h", "1d", "1w", "manual"] as const;
export type SyncInterval = (typeof SYNC_INTERVALS)[number];

export const SYNC_INTERVAL_MS: Record<SyncInterval, number | undefined> = {
  "1h": 60 * 60_000,
  "6h": 6 * 60 * 60_000,
  "12h": 12 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
  "1w": 7 * 24 * 60 * 60_000,
  manual: undefined,
};

export const SYNC_INTERVAL_LABEL: Record<SyncInterval, string> = {
  "1h": "Every hour",
  "6h": "Every six hours",
  "12h": "Every twelve hours",
  "1d": "Daily",
  "1w": "Weekly",
  manual: "Only when I ask",
};

export interface ImporterSettings {
  /** The music folder on this machine the songs are filed into. */
  library?: string;
  /** The Plex (its service id) and its music library (section key) that reads that folder. */
  plex?: { serviceId: string; section: string; name: string };
  format: ImportFormat;
  /** Lossy formats' bitrate in kbit/s (mp3, m4a, opus); ignored for original and flac. */
  quality: 128 | 192 | 256 | 320;
  /** Songs fetched at the same time (1 to 4). */
  concurrency: number;
  /** A cap on download speed in KB/s; 0 means no cap. */
  bandwidthKBs: number;
  /** The interval new subscriptions start with. */
  interval: SyncInterval;
  /** The folder layout under the library. */
  layout: string;
  /** Matches at or above this confidence (0 to 100) are filed on their own; the rest wait for review. */
  sureAt: number;
  /** Everything paused (nothing new starts; songs being fetched finish). */
  paused: boolean;
}

export const DEFAULT_LAYOUT = "{albumartist}/{album}/{track} - {title}";

export const DEFAULT_IMPORTER_SETTINGS: ImporterSettings = {
  format: "original",
  quality: 256,
  concurrency: 2,
  bandwidthKBs: 0,
  interval: "1d",
  layout: DEFAULT_LAYOUT,
  sureAt: 85,
  paused: false,
};

export type TrackStatus =
  | "queued"
  | "downloading"
  | "identifying"
  | "review"
  | "done"
  | "failed"
  | "unavailable"
  | "cancelled";

export const TRACK_STATUS_LABEL: Record<TrackStatus, string> = {
  queued: "Waiting",
  downloading: "Downloading",
  identifying: "Identifying",
  review: "Needs a look",
  done: "In your library",
  failed: "Failed",
  unavailable: "Not available",
  cancelled: "Cancelled",
};

/** A song's details as filed (and as tagged in the file). */
export interface TrackTags {
  artist: string;
  title: string;
  album: string;
  albumArtist: string;
  year?: number;
  genre?: string;
  track?: number;
  trackCount?: number;
  disc?: number;
  discCount?: number;
  /** MusicBrainz ids, when the match came from there. */
  recordingId?: string;
  releaseId?: string;
}

export interface MatchCandidate {
  recordingId: string;
  releaseId?: string;
  artist: string;
  title: string;
  album?: string;
  albumArtist?: string;
  year?: number;
  track?: number;
  trackCount?: number;
  disc?: number;
  discCount?: number;
  /** Seconds. */
  length?: number;
  /** Album, Single, EP, Compilation, Live... as MusicBrainz says. */
  releaseKind?: string;
  /** 0 to 100, Hearth's own score (not MusicBrainz's search score). */
  confidence: number;
  /** Why it scored as it did, in plain words. */
  reasons: string[];
}

export interface ImporterTrack {
  id: string;
  /** What the source calls it ("Queen - Bohemian Rhapsody (Official Video)"). */
  sourceTitle: string;
  sourceUrl: string;
  channel?: string;
  status: TrackStatus;
  /** 0 to 100 while downloading. */
  progress?: number;
  tags?: TrackTags;
  confidence?: number;
  /** Where it was filed, relative to the library. */
  path?: string;
  error?: string;
  attempts: number;
  /** Why it waits for review, in plain words. */
  review?: string;
  candidates?: MatchCandidate[];
  /** The playlists it belongs to. */
  playlists: string[];
  updatedAt: string;
}

export interface ImporterSource {
  id: string;
  url: string;
  title: string;
  kind: "playlist" | "single";
  subscribed: boolean;
  interval: SyncInterval;
  paused: boolean;
  total: number;
  done: number;
  pending: number;
  failed: number;
  review: number;
  /** Entries that left the source playlist (their files stay). */
  removed: number;
  lastSync?: string;
  nextSync?: string;
  /** The Plex playlist made from it, when there is one. */
  plexPlaylist?: string;
  /** In plain words, when the last check or the Plex playlist failed. */
  error?: string;
  createdAt: string;
}

export interface ImporterView {
  /** The importer container: whether it is installed and running, and its tools' versions. */
  engine: {
    state: "missing" | "installing" | "stopped" | "ready" | "no-docker";
    ytdlp?: string;
    ffmpeg?: string;
    message?: string;
  };
  settings: ImporterSettings;
  /** Music libraries found in the person's Plex servers, for setup. */
  plexLibraries: { serviceId: string; section: string; name: string; folders: string[] }[];
  overview: {
    tracks: number;
    active: number;
    queued: number;
    failed: number;
    review: number;
    subscriptions: number;
    bytes: number;
    servers: string[];
  };
  sources: ImporterSource[];
}

/* ---------- Titles: what a video calls a song, cleaned up ---------- */

/** Words that mark a different recording than the studio one. */
export const VERSION_FLAGS = [
  "live",
  "cover",
  "remix",
  "acoustic",
  "instrumental",
  "karaoke",
  "demo",
  "remaster",
  "edit",
  "extended",
  "slowed",
  "sped up",
  "8d",
  "nightcore",
  "unplugged",
] as const;
export type VersionFlag = (typeof VERSION_FLAGS)[number];

const FLAG_PATTERNS: Record<VersionFlag, RegExp> = {
  // "Live" as a version ("(Live)", "Live at Wembley", "Live from..."), not as a word of the song's
  // own name ("Live Forever", "Live and Let Die").
  live: /[([]\s*live\b|\blive (?:at|from|in|on|session|sessions|version|performance|recording)\b|\bconcert\b|\blive$/i,
  cover: /\bcover(?:ed)?\b|\bin the style of\b/i,
  remix: /\bremix(?:ed)?\b|\brmx\b|\bbootleg\b|\bmashup\b|\bflip\b/i,
  acoustic: /\bacoustic\b/i,
  instrumental: /\binstrumental\b/i,
  karaoke: /\bkaraoke\b|\bbacking track\b/i,
  demo: /\bdemo\b/i,
  remaster: /\bremaster(?:ed)?\b/i,
  edit: /\b(?:radio|single|clean|explicit) edit\b|\bedit\b/i,
  extended: /\bextended\b/i,
  slowed: /\bslowed\b/i,
  "sped up": /\bsped up\b|\bspeed up\b/i,
  "8d": /\b8d\b/i,
  nightcore: /\bnightcore\b/i,
  unplugged: /\bunplugged\b/i,
};

/** The version words in a title ("Live at Wembley", "Acoustic", "Remix"). */
export function versionFlags(text: string): VersionFlag[] {
  return VERSION_FLAGS.filter((f) => FLAG_PATTERNS[f].test(text));
}

/** Flags that change the recording (a remaster or an edit is the same performance). */
const DIFFERENT_RECORDING = new Set<VersionFlag>([
  "live",
  "cover",
  "remix",
  "acoustic",
  "instrumental",
  "karaoke",
  "demo",
  "extended",
  "slowed",
  "sped up",
  "8d",
  "nightcore",
  "unplugged",
]);

/** Video dressing that is not part of the song's name. */
const NOISE =
  /\s*[([][^)\]]*\b(?:official|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|mv|m\/v|explicit|clean|premiere|out now|remaster(?:ed)?|soundtrack|full song|high quality)\b[^)\]]*[)\]]/gi;
const FEAT = /\s*[([]?\s*\b(?:feat\.?|ft\.?|featuring|with)\s+([^)\]]+)[)\]]?/i;

export interface ParsedTitle {
  artist?: string;
  title: string;
  featuring?: string;
  flags: VersionFlag[];
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * "Queen - Bohemian Rhapsody (Official Video)" -> artist Queen, title Bohemian Rhapsody.
 * The channel names the artist when the title does not ("Bohemian Rhapsody" on "Queen - Topic"
 * or "QueenVEVO"). Version words are kept as flags, never thrown away.
 */
export function parseVideoTitle(raw: string, channel?: string): ParsedTitle {
  const flags = versionFlags(raw);
  let t = squash(raw.replace(NOISE, " ").replace(/[|•]+.*$/, ""));
  let featuring: string | undefined;
  const f = FEAT.exec(t);
  if (f) {
    featuring = squash(f[1] ?? "").replace(/[)\]]+$/, "");
    t = squash(t.replace(f[0], " "));
  }
  // "Artist - Title", "Artist – Title", "Artist — Title"; the first dash with spaces around it.
  const dash = /\s[-–—]\s/.exec(t);
  let artist: string | undefined;
  if (dash) {
    artist = squash(t.slice(0, dash.index));
    t = squash(t.slice(dash.index + dash[0].length));
  } else if (channel) {
    const c = squash(
      channel
        .replace(/\s*-\s*topic$/i, "")
        .replace(/vevo$/i, "")
        .replace(/\s*official$/i, ""),
    );
    if (c) artist = c;
  }
  t = t.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
  return {
    ...(artist ? { artist } : {}),
    title: t || squash(raw),
    ...(featuring ? { featuring } : {}),
    flags,
  };
}

/* ---------- Matching ---------- */

/** Lowercase, no accents, no punctuation, "&" as "and": for comparing names. */
export function plainName(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\bthe\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Similarity of two names, 0 to 1 (word overlap, with a bonus when one holds the other). */
export function nameSimilarity(a: string, b: string): number {
  const x = plainName(a);
  const y = plainName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const wa = new Set(x.split(" "));
  const wb = new Set(y.split(" "));
  let common = 0;
  for (const w of wa) if (wb.has(w)) common++;
  const dice = (2 * common) / (wa.size + wb.size);
  const holds = x.includes(y) || y.includes(x) ? 0.15 : 0;
  return Math.min(0.99, dice + holds);
}

export interface MatchQuery {
  artist?: string;
  title: string;
  flags: VersionFlag[];
  /** The source's length in seconds. */
  duration?: number;
  /** The source's own album, when it says (YouTube Music's song pages do). */
  album?: string;
}

/**
 * How sure a MusicBrainz recording is the song: names, length, and whether the version matches.
 * A live, cover, remix or other different recording never matches the studio one, either way
 * round (the spec: never silently file a live take as the studio release).
 */
export function scoreCandidate(
  q: MatchQuery,
  c: Omit<MatchCandidate, "confidence" | "reasons"> & { disambiguation?: string },
): { confidence: number; reasons: string[] } {
  const reasons: string[] = [];
  const title = nameSimilarity(q.title, c.title);
  const artist = q.artist ? nameSimilarity(q.artist, c.artist) : 0.5;
  let score = title * 50 + artist * 30;
  reasons.push(title >= 0.95 ? "same title" : title >= 0.7 ? "similar title" : "different title");
  if (q.artist)
    reasons.push(
      artist >= 0.95 ? "same artist" : artist >= 0.7 ? "similar artist" : "different artist",
    );
  else reasons.push("the artist was a guess");
  if (q.duration && c.length) {
    const off = Math.abs(q.duration - c.length);
    if (off <= 3) {
      score += 15;
      reasons.push("same length");
    } else if (off <= 10) {
      score += 7;
      reasons.push(`length off by ${Math.round(off)} s`);
    } else {
      score -= Math.min(30, off / 2);
      reasons.push(`length off by ${Math.round(off)} s`);
    }
  } else score += 5;
  if (q.album && c.album) {
    const al = nameSimilarity(q.album, c.album);
    if (al >= 0.9) {
      score += 5;
      reasons.push("same album");
    }
  }
  const theirs = versionFlags(`${c.title} ${c.disambiguation ?? ""} ${c.album ?? ""}`).filter((f) =>
    DIFFERENT_RECORDING.has(f),
  );
  const ours = q.flags.filter((f) => DIFFERENT_RECORDING.has(f));
  const missing = ours.filter((f) => !theirs.includes(f));
  const extra = theirs.filter((f) => !ours.includes(f));
  if (missing.length || extra.length) {
    score = Math.min(score, 60);
    reasons.push(
      missing.length
        ? `the video is ${missing.join(", ")}, this recording is not`
        : `this recording is ${extra.join(", ")}, the video is not`,
    );
  }
  if (c.releaseKind && /live/i.test(c.releaseKind) && !ours.includes("live")) {
    score = Math.min(score, 60);
    reasons.push("a live album");
  }
  return { confidence: Math.max(0, Math.min(100, Math.round(score))), reasons };
}

/* ---------- Names and the folder layout ---------- */

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** A name safe as one folder or file name on Linux, Windows and macOS. */
export function safeName(s: string, max = 120): string {
  let out = s
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "");
  if (!out || out === "." || out === "..") out = "Unknown";
  if (RESERVED.test(out)) out = `_${out}`;
  // Cut on a character boundary, never in the middle of a pair.
  return Array.from(out).slice(0, max).join("").trim() || "Unknown";
}

/** Where a song goes under the library, from the layout ("{albumartist}/{album}/{track} - {title}"). */
export function trackPath(layout: string, tags: TrackTags, ext: string): string {
  const pad = (n: number | undefined, width: number) =>
    n !== undefined && n > 0 ? String(n).padStart(width, "0") : "";
  const discs = (tags.discCount ?? 1) > 1;
  const values: Record<string, string> = {
    artist: tags.artist,
    albumartist: tags.albumArtist || tags.artist,
    album: tags.album || "Singles",
    title: tags.title,
    year: tags.year ? String(tags.year) : "",
    track: (discs && tags.disc ? `${tags.disc}-` : "") + pad(tags.track, 2),
    disc: pad(tags.disc, 1),
    genre: tags.genre ?? "",
  };
  const parts = (layout || DEFAULT_LAYOUT).split("/").filter(Boolean);
  const named = parts.map((part) =>
    safeName(
      part
        .replace(/\{(\w+)\}/g, (_m, k: string) => values[k.toLowerCase()] ?? "")
        // A missing number leaves "- Title": tidy it to "Title".
        .replace(/^\s*[-–]\s*/, "")
        .replace(/\(\s*\)|\[\s*]/g, ""),
    ),
  );
  const cleanExt =
    ext
      .replace(/^\.+/, "")
      .replace(/[^a-z0-9]/gi, "")
      .toLowerCase() || "audio";
  named[named.length - 1] = `${named[named.length - 1]}.${cleanExt}`;
  return named.join("/");
}

/** Is a layout one Hearth accepts: words in braces it knows, at least the title, no "..". */
export function layoutProblem(layout: string): string | undefined {
  if (!layout.trim()) return "Give a layout, like {albumartist}/{album}/{track} - {title}.";
  if (!layout.includes("{title}")) return "The layout needs {title} in the file name.";
  if (layout.split("/").some((p) => p.trim() === ".." || p.trim() === "."))
    return "A layout can't step out of the music folder.";
  const unknown = [...layout.matchAll(/\{(\w+)\}/g)]
    .map((m) => m[1]!.toLowerCase())
    .filter(
      (k) =>
        !["artist", "albumartist", "album", "title", "year", "track", "disc", "genre"].includes(k),
    );
  if (unknown.length) return `Hearth doesn't know {${unknown[0]}}.`;
  return undefined;
}

/**
 * A link Hearth will hand to the importer: http(s) to a public host name only. Local and private
 * addresses are refused (so a link can't point the importer at the person's own network).
 */
export function importUrlProblem(raw: string): string | undefined {
  let u: InstanceType<typeof URL>;
  try {
    u = new URL(raw.trim());
  } catch {
    return "That isn't a link.";
  }
  if (u.protocol !== "https:" && u.protocol !== "http:")
    return "Only web links (https) can be imported.";
  if (u.username || u.password) return "Links with a sign-in in them aren't accepted.";
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host.includes(".") ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".lan") ||
    host.endsWith(".home") ||
    host.endsWith(".internal") ||
    host.endsWith(".test") ||
    /^\d+(\.\d+){3}$/.test(host) ||
    host.includes(":")
  )
    return "Links to this computer or your own network can't be imported.";
  if (u.port && !["80", "443"].includes(u.port)) return "Links on unusual ports aren't accepted.";
  return undefined;
}

/** Splits pasted text into links: one per line, or separated by spaces or commas. */
export function splitLinks(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[\s,]+/)) {
    const t = part.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}
