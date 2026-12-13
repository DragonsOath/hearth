import type { StepChange } from "@dragon-control/core";
import type { ReleaseOption } from "@dragon-control/core";
import { findReleases, grabRelease } from "./release-search";

/** A call to Sonarr; DELETE too, for cancelling queued episodes a pack replaces. */
export type PackCall = <T>(
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
) => Promise<{ ok: boolean; status: number; data: T }>;

/**
 * A season pack for one request (the owner, 11-24), offered when the Crucible's season pack
 * setting is off. It runs right after the Seerr request: once the show is in Sonarr, each
 * requested season is searched and a whole-season pack is downloaded only when Sonarr itself
 * would take it (its quality rules, its size limits, nothing already queued that meets them).
 * No such pack: nothing is downloaded and Sonarr's own episode search carries on as usual.
 */

export interface SeasonPackParams {
  tmdbId: number;
  title: string;
  /** The seasons asked for; none: every monitored season. */
  seasons?: number[];
}

export function seasonPackParams(
  p: Record<string, unknown> | undefined,
): SeasonPackParams | string {
  const tmdbId = Number(p?.tmdbId);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) return "Say which show (params.tmdbId).";
  const title = String(p?.title ?? "").trim() || `TMDB ${tmdbId}`;
  const raw = p?.seasons;
  const list =
    raw === undefined || raw === ""
      ? undefined
      : (Array.isArray(raw) ? raw : String(raw).split(",")).map(Number);
  if (list && (!list.length || list.some((n) => !Number.isInteger(n) || n < 1 || n > 200)))
    return "Seasons are season numbers from 1 (params.seasons).";
  return { tmdbId, title: title.slice(0, 200), ...(list ? { seasons: [...new Set(list)] } : {}) };
}

export function seasonPackChange(serviceName: string, p: SeasonPackParams): StepChange {
  const which = p.seasons
    ? p.seasons.length === 1
      ? `Season ${p.seasons[0]}`
      : `Seasons ${p.seasons.join(", ")}`
    : "Every requested season";
  return {
    summary: `Try a season pack for ${p.title} in ${serviceName}`,
    settings: [
      {
        name: which,
        before: "Episode by episode (Sonarr's own search)",
        after:
          "A whole-season pack that fits your quality and size rules, even if Sonarr would rank single episodes higher; else episode by episode as before",
      },
      {
        name: "Already downloading",
        before: "Single episodes of that season Sonarr already sent to the download client",
        after:
          "Cancelled when a pack is found (what they downloaded so far is removed), so the pack replaces them; files already in your library are left alone",
      },
    ],
  };
}

/**
 * Sonarr's reasons for turning a pack down that only mean "this season's episodes are already
 * on their way or here": not about the pack itself, so a pack the owner asked for still wins.
 * Anything else (a quality the profile doesn't want, over the size rule, the wrong show) stands.
 */
const ONLY_IN_THE_WAY = /in queue|queued/i;

/** The season a release names as a whole ("S02", "Season 2"); undefined for an episode or none. */
export function packSeason(title: string): number | undefined {
  const m = /\bS(\d{1,2})(?!\d|E\d)/i.exec(title) ?? /\bSeason[\s._-]*(\d{1,2})\b/i.exec(title);
  return m ? Number(m[1]) : undefined;
}

/**
 * The season's best whole-season pack that fits the owner's rules, even when Sonarr would rank
 * single episodes higher: a pack it would take, or one refused only because the season's
 * episodes are already queued. Then: custom format score, a pack that can actually download
 * (Usenet, or a torrent with seeders), the higher resolution, and the smaller download.
 */
export function pickPack(releases: ReleaseOption[], season: number): ReleaseOption | undefined {
  const ok = releases.filter(
    (x) =>
      x.fullSeason &&
      // A pack for another season can turn up in a season's search ("Show S02" under season 1).
      (packSeason(x.title) ?? season) === season &&
      (x.approved ||
        (x.rejections.length > 0 && x.rejections.every((r) => ONLY_IN_THE_WAY.test(r)))),
  );
  const live = (x: ReleaseOption) => (x.protocol === "torrent" ? (x.seeders ?? 0) >= 3 : true);
  const res = (x: ReleaseOption) =>
    Number.parseInt(x.resolution ?? x.quality?.match(/\d{3,4}/)?.[0] ?? "0");
  return ok.sort(
    (a, b) =>
      (b.score ?? 0) - (a.score ?? 0) ||
      Number(live(b)) - Number(live(a)) ||
      res(b) - res(a) ||
      (a.sizeGB ?? Infinity) - (b.sizeGB ?? Infinity),
  )[0];
}

/** Cancels the single episodes of one season Sonarr has queued (packs stay). Returns how many. */
async function cancelEpisodes(call: PackCall, seriesId: number, season: number): Promise<number> {
  const r = await call<{ records?: QueueItem[] }>(
    "GET",
    `/api/v3/queue?seriesId=${seriesId}&pageSize=500&includeEpisode=true`,
  );
  const items = (r.ok ? (r.data?.records ?? []) : []).filter(
    (x) =>
      (x.episode?.seasonNumber ?? x.seasonNumber) === season &&
      packSeason(x.title ?? "") === undefined && // a pack stays
      !/complete/i.test(x.title ?? ""),
  );
  // One download can cover several episodes (a double episode): cancel each download once.
  const ids = [...new Map(items.map((x) => [x.downloadId ?? String(x.id), x.id])).values()];
  if (!ids.length) return 0;
  const d = await call("DELETE", "/api/v3/queue/bulk?removeFromClient=true&blocklist=false", {
    ids: items.map((x) => x.id),
  });
  return d.ok ? ids.length : 0;
}

interface QueueItem {
  id: number;
  title?: string;
  downloadId?: string;
  seasonNumber?: number;
  episode?: { seasonNumber?: number };
}

interface RawSeries {
  id: number;
  tmdbId?: number;
  title?: string;
  seasons?: { seasonNumber: number; monitored?: boolean }[];
}

export async function grabSeasonPacks(
  call: PackCall,
  p: SeasonPackParams,
  wait: (ms: number) => Promise<void>,
  /** How long to wait for Seerr's request to reach Sonarr. */
  tries = 20,
): Promise<{ ok: boolean; result: string; grabbed: string[] }> {
  let series: RawSeries | undefined;
  for (let i = 0; i < tries && !series; i++) {
    const r = await call<RawSeries[]>("GET", "/api/v3/series");
    series = (Array.isArray(r.data) ? r.data : []).find((s) => s.tmdbId === p.tmdbId);
    if (!series && i < tries - 1) await wait(3000);
  }
  if (!series)
    return {
      ok: true,
      grabbed: [],
      result: `${p.title} has not reached Sonarr yet, so no pack was tried. Sonarr searches episode by episode once it arrives.`,
    };
  const seasons =
    p.seasons ??
    (series.seasons ?? [])
      .filter((s) => s.seasonNumber > 0 && s.monitored !== false)
      .map((s) => s.seasonNumber);
  const grabbed: string[] = [];
  const packed: number[] = [];
  const lines: string[] = [];
  for (const n of seasons) {
    let found;
    try {
      found = await findReleases("sonarr", call, { seriesId: series.id, seasonNumber: n });
    } catch {
      lines.push(`Season ${n}: the search did not finish; Sonarr searches episode by episode.`);
      continue;
    }
    const pack = pickPack(found.releases, n);
    if (!pack) {
      lines.push(`Season ${n}: no pack fits your quality and size rules; episode by episode.`);
      continue;
    }
    // The pack comes first (the owner, 12-08: "season packs should take priority"): the
    // season's episodes Sonarr already queued are cancelled, then the pack is sent.
    const cancelled = await cancelEpisodes(call, series.id, n);
    const g = await grabRelease("sonarr", call, { ...pack, release: pack.title }, wait);
    if (g.ok) {
      grabbed.push(pack.title);
      packed.push(n);
      lines.push(
        `Season ${n}: ${pack.title}${pack.sizeGB ? ` (${pack.sizeGB} GB)` : ""}${cancelled ? `, in place of ${cancelled} queued episode${cancelled === 1 ? "" : "s"}` : ""}.`,
      );
    } else lines.push(`Season ${n}: the pack was not sent (${g.result}); episode by episode.`);
  }
  // Sonarr's own search can still be finishing when the pack goes in: a second sweep takes out
  // any single episodes of a packed season it queued meanwhile.
  if (packed.length) {
    await wait(20_000);
    for (const n of packed) await cancelEpisodes(call, series.id, n);
  }
  return {
    ok: true,
    grabbed,
    result: `${grabbed.length ? `Downloading ${grabbed.length} season pack${grabbed.length === 1 ? "" : "s"}. ` : "No season pack downloaded. "}${lines.join(" ")}`,
  };
}
