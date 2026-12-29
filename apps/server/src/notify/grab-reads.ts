import type { AppKind } from "@dragon-control/core";
import type * as t from "../db/schema";
import type { AppQueue, OpenRequest, QueuedDownload } from "./grabs";

/**
 * What "Titles grabbed" (notify/grabs.ts) reads from the owner's apps, with each app's key from
 * the vault through the credential broker: what every Radarr and Sonarr is downloading now, and
 * who asked for what in Seerr. Reads only. An app that does not answer is left out, so nothing is
 * ever announced from a guess.
 */

type ServiceRow = typeof t.services.$inferSelect;

/** The part of watches/movie-release.ts this uses. */
export interface AppReads {
  services(app: AppKind): Promise<ServiceRow[]>;
  read<T>(
    service: ServiceRow,
    path: string,
    purpose: string,
  ): Promise<{ status: number; data?: T }>;
}

type RadarrQueue = {
  records?: {
    downloadId?: string;
    movieId?: number;
    movie?: { title?: string; year?: number; tmdbId?: number };
  }[];
};

type SonarrQueue = {
  records?: {
    downloadId?: string;
    seriesId?: number;
    seasonNumber?: number;
    series?: { title?: string; year?: number; tvdbId?: number; tmdbId?: number };
  }[];
};

/** Seerr's own numbers: a request that was approved, and a title that is fully in the library. */
const SEERR_APPROVED = 2;
const SEERR_AVAILABLE = 5;

/** What each Radarr and Sonarr is downloading now. One that did not answer is left out. */
export async function readQueues(reads: AppReads): Promise<AppQueue[]> {
  const out: AppQueue[] = [];
  for (const service of await reads.services("radarr")) {
    const r = await reads
      .read<RadarrQueue>(
        service,
        "/api/v3/queue?page=1&pageSize=500&includeMovie=true&includeUnknownMovieItems=false",
        "see which requested movies started downloading",
      )
      .catch(() => undefined);
    if (!r || r.status >= 400 || !r.data) continue;
    const downloads: QueuedDownload[] = [];
    for (const q of r.data.records ?? []) {
      // Waiting on a delay or on the download client: not grabbed yet, so no download id.
      if (!q.downloadId || !q.movie?.title) continue;
      downloads.push({
        downloadId: q.downloadId,
        mediaType: "movie",
        title: q.movie.title,
        ...(q.movie.tmdbId ? { tmdbId: q.movie.tmdbId } : {}),
        ...(q.movie.year ? { year: q.movie.year } : {}),
      });
    }
    out.push({ serviceId: service.id, downloads });
  }
  for (const service of await reads.services("sonarr")) {
    const r = await reads
      .read<SonarrQueue>(
        service,
        "/api/v3/queue?page=1&pageSize=500&includeSeries=true&includeUnknownSeriesItems=false",
        "see which requested shows started downloading",
      )
      .catch(() => undefined);
    if (!r || r.status >= 400 || !r.data) continue;
    const downloads: QueuedDownload[] = [];
    for (const q of r.data.records ?? []) {
      if (!q.downloadId || !q.series?.title) continue;
      downloads.push({
        downloadId: q.downloadId,
        mediaType: "tv",
        title: q.series.title,
        ...(q.series.tmdbId ? { tmdbId: q.series.tmdbId } : {}),
        ...(q.series.tvdbId ? { tvdbId: q.series.tvdbId } : {}),
        ...(q.series.year ? { year: q.series.year } : {}),
        ...(typeof q.seasonNumber === "number" ? { season: q.seasonNumber } : {}),
      });
    }
    out.push({ serviceId: service.id, downloads });
  }
  return out;
}

/**
 * Approved requests in Seerr for titles that are not fully in the library yet, newest first,
 * with who asked. A Seerr that does not answer gives none (its titles are then not announced).
 */
export async function readSeerrRequests(reads: AppReads): Promise<OpenRequest[]> {
  const out: OpenRequest[] = [];
  for (const service of await reads.services("seerr")) {
    for (let skip = 0; skip < 300; skip += 100) {
      const r = await reads
        .read<{
          results?: {
            status?: number;
            type?: string;
            requestedBy?: { displayName?: string };
            media?: { tmdbId?: number; tvdbId?: number; status?: number };
          }[];
        }>(
          service,
          `/api/v1/request?take=100&skip=${skip}&filter=all&sort=added`,
          "see who asked for a title that started downloading",
        )
        .catch(() => undefined);
      const list = r && r.status < 400 ? (r.data?.results ?? []) : [];
      for (const x of list) {
        if (x.status !== SEERR_APPROVED || x.media?.status === SEERR_AVAILABLE) continue;
        if (!x.media?.tmdbId && !x.media?.tvdbId) continue;
        out.push({
          mediaType: x.type === "tv" ? "tv" : "movie",
          ...(x.media.tmdbId ? { tmdbId: x.media.tmdbId } : {}),
          ...(x.media.tvdbId ? { tvdbId: x.media.tvdbId } : {}),
          ...(x.requestedBy?.displayName ? { who: x.requestedBy.displayName } : {}),
        });
      }
      if (list.length < 100) break;
    }
  }
  return out;
}
