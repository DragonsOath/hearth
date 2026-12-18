import { scoreCandidate, type MatchCandidate, type MatchQuery } from "@dragon-control/core";

/**
 * MusicBrainz for the Media Importer: recordings searched by title and artist, scored by Hearth
 * (names, length, and whether the version matches: core's scoreCandidate), the best release
 * picked for each (an official studio album first, then a single or EP, the earliest), and the
 * cover from the Cover Art Archive.
 *
 * MusicBrainz asks every program for one request a second at most and a User-Agent that says who
 * it is; every request here waits its turn on one queue. Only the song's title and artist leave
 * Hearth. Answers are kept for a day.
 */

const API = "https://musicbrainz.org/ws/2";
/** Waits before asking a busy MusicBrainz again, inside one lookup: 5 s, then 20 s. */
const BUSY_WAIT_MS = [5_000, 20_000];

/**
 * MusicBrainz couldn't answer right now (busy, rate-limited, or unreachable). The song keeps its
 * download and Hearth asks again later; it is never a reason to send a song for review.
 */
export class MusicBrainzBusy extends Error {}
const CAA = "https://coverartarchive.org";
const DAY = 24 * 60 * 60_000;

export type Get = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
  headers: { get(name: string): string | null };
}>;

interface RawRelease {
  id: string;
  title?: string;
  status?: string;
  date?: string;
  "artist-credit"?: RawCredit[];
  "release-group"?: { id?: string; "primary-type"?: string; "secondary-types"?: string[] };
  "track-count"?: number;
  media?: {
    position?: number;
    "track-count"?: number;
    track?: { number?: string; position?: number }[];
  }[];
}
interface RawCredit {
  name?: string;
  joinphrase?: string;
  artist?: { name?: string };
}
interface RawRecording {
  id: string;
  title?: string;
  length?: number;
  disambiguation?: string;
  "artist-credit"?: RawCredit[];
  releases?: RawRelease[];
  tags?: { name?: string; count?: number }[];
}

const creditOf = (c: RawCredit[] | undefined) =>
  (c ?? [])
    .map((x) => `${x.name ?? x.artist?.name ?? ""}${x.joinphrase ?? ""}`)
    .join("")
    .trim();

/** Lucene's special characters, escaped for a quoted phrase. */
const phrase = (s: string) => `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`;

/** How good a release is as "the album" for a song: lower is better. */
function releaseRank(r: RawRelease): number {
  const g = r["release-group"] ?? {};
  const primary = g["primary-type"] ?? "";
  const secondary = g["secondary-types"] ?? [];
  let rank = 0;
  if (r.status && r.status !== "Official") rank += 100;
  if (secondary.length)
    rank +=
      40 + (secondary.includes("Live") ? 40 : 0) + (secondary.includes("Compilation") ? 10 : 0);
  rank += primary === "Album" ? 0 : primary === "EP" ? 15 : primary === "Single" ? 20 : 30;
  if (creditOf(r["artist-credit"]).toLowerCase() === "various artists") rank += 25;
  return rank;
}

const yearOf = (d?: string) => (d && /^\d{4}/.test(d) ? Number(d.slice(0, 4)) : undefined);

export function candidatesOf(q: MatchQuery, raw: unknown): MatchCandidate[] {
  const recs = ((raw as { recordings?: RawRecording[] }).recordings ?? []).slice(0, 15);
  const out: MatchCandidate[] = [];
  for (const r of recs) {
    const releases = [...(r.releases ?? [])].sort(
      (a, b) =>
        releaseRank(a) - releaseRank(b) || (yearOf(a.date) ?? 9999) - (yearOf(b.date) ?? 9999),
    );
    const rel = releases[0];
    const medium = rel?.media?.[0];
    const g = rel?.["release-group"];
    const kind = g
      ? [g["primary-type"], ...(g["secondary-types"] ?? [])].filter(Boolean).join(" + ")
      : undefined;
    const artist = creditOf(r["artist-credit"]) || q.artist || "Unknown artist";
    const albumArtist = rel ? creditOf(rel["artist-credit"]) || artist : undefined;
    const trackNo = Number(medium?.track?.[0]?.number ?? medium?.track?.[0]?.position);
    const base = {
      recordingId: r.id,
      artist,
      title: r.title ?? q.title,
      ...(rel ? { releaseId: rel.id } : {}),
      ...(rel?.title ? { album: rel.title } : {}),
      ...(albumArtist ? { albumArtist } : {}),
      ...(yearOf(rel?.date) ? { year: yearOf(rel?.date)! } : {}),
      ...(Number.isFinite(trackNo) && trackNo > 0 ? { track: trackNo } : {}),
      ...(medium?.["track-count"] ? { trackCount: medium["track-count"] } : {}),
      ...(medium?.position ? { disc: medium.position } : {}),
      ...(r.length ? { length: Math.round(r.length / 1000) } : {}),
      ...(kind ? { releaseKind: kind } : {}),
    };
    const s = scoreCandidate(q, {
      ...base,
      ...(r.disambiguation ? { disambiguation: r.disambiguation } : {}),
    });
    out.push({ ...base, confidence: s.confidence, reasons: s.reasons });
  }
  return out.sort((a, b) => b.confidence - a.confidence).slice(0, 5);
}

export class MusicBrainz {
  private last = 0;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly cache = new Map<string, { at: number; value: unknown }>();

  constructor(
    private readonly d: {
      get?: Get;
      /** "Hearth/0.113.0 ( https://github.com/DragonsOath/hearth )". */
      userAgent: string;
      /** Milliseconds between requests (1100: a little under its limit; tests set 0). */
      gapMs?: number;
      /** Waits before asking again when busy, inside one lookup (tests set [0]). */
      busyWaitMs?: number[];
      now?: () => number;
    },
  ) {}

  private get get(): Get {
    return this.d.get ?? (globalThis.fetch as unknown as Get);
  }

  /** One request at a time, a little over a second apart. */
  private turn<T>(work: () => Promise<T>): Promise<T> {
    const gap = this.d.gapMs ?? 1100;
    const next = this.chain.then(async () => {
      const wait = this.last + gap - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.last = Date.now();
      return work();
    });
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async json(url: string): Promise<unknown> {
    const now = this.d.now?.() ?? Date.now();
    const hit = this.cache.get(url);
    if (hit && now - hit.at < DAY) return hit.value;
    const waits = this.d.busyWaitMs ?? BUSY_WAIT_MS;
    let value: unknown;
    for (let i = 0; ; i++) {
      const r = await this.turn(async () => {
        try {
          const res = await this.get(url, {
            headers: { Accept: "application/json", "User-Agent": this.d.userAgent },
            signal: AbortSignal.timeout(20_000),
          });
          // 503 is MusicBrainz's "slow down"; 429 and 5xx are busy too.
          if (res.status === 503 || res.status === 429 || res.status >= 500)
            return { busy: `MusicBrainz is busy (${res.status})`, after: retryAfter(res) };
          if (!res.ok) throw new Error(`MusicBrainz answered ${res.status}.`);
          return { value: await res.json() };
        } catch (e) {
          if (e instanceof Error && /^MusicBrainz answered/.test(e.message)) throw e;
          return { busy: "MusicBrainz couldn't be reached" };
        }
      });
      if ("value" in r) {
        value = r.value;
        break;
      }
      if (i >= waits.length) throw new MusicBrainzBusy(`${r.busy}; Hearth will try again.`);
      // Its own Retry-After when it gives one (up to a minute), else ours.
      const wait = Math.min(60_000, Math.max(waits[i]!, r.after ?? 0));
      await new Promise((ok) => setTimeout(ok, wait));
    }
    this.cache.set(url, { at: now, value });
    if (this.cache.size > 5000) this.cache.delete(this.cache.keys().next().value!);
    return value;
  }

  /** The best few recordings for a song, most likely first, each with Hearth's confidence. */
  async search(q: MatchQuery): Promise<MatchCandidate[]> {
    const parts = [`recording:${phrase(q.title)}`];
    if (q.artist) parts.push(`artist:${phrase(q.artist)}`);
    const url = `${API}/recording?fmt=json&limit=15&query=${encodeURIComponent(parts.join(" AND "))}`;
    return candidatesOf(q, await this.json(url));
  }

  /** The front cover of a release (or its release group), as JPEG bytes; undefined when none. */
  async cover(releaseId: string): Promise<Buffer | undefined> {
    for (const url of [`${CAA}/release/${releaseId}/front-500`]) {
      const bytes = await this.turn(async () => {
        const r = await this.get(url, {
          headers: { "User-Agent": this.d.userAgent },
          signal: AbortSignal.timeout(30_000),
        });
        if (!r.ok) return undefined;
        const type = r.headers.get("content-type") ?? "";
        if (!/image\/jpe?g/.test(type)) return undefined;
        const b = Buffer.from(await r.arrayBuffer());
        return b.length > 0 && b.length < 8 * 1024 * 1024 ? b : undefined;
      }).catch(() => undefined);
      if (bytes) return bytes;
    }
    return undefined;
  }
}

/** Retry-After in milliseconds (seconds or an HTTP date), when the answer has one. */
function retryAfter(r: { headers: { get(name: string): string | null } }): number | undefined {
  const v = r.headers.get("retry-after");
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n)) return n * 1000;
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}
