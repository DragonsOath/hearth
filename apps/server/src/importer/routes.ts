import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { IMPORT_FORMATS, SYNC_INTERVALS, splitLinks, type TrackStatus } from "@dragon-control/core";
import { ForbiddenAuthError } from "../auth/service";
import { InvalidRequestError } from "../store/errors";
import type { MediaImporter } from "./importer";

/**
 * The Media Importer's API. The owner only: never a
 * home tablet, since it installs a container and writes into the music folder.
 */
export function registerImporterRoutes(
  app: FastifyInstance,
  importer: MediaImporter,
  opts: {
    /** A folder picked in Hearth's folder picker (one of its file roots), as a full path here. */
    resolveFolder?: (rootId: string, rel: string) => Promise<string>;
  } = {},
) {
  const owner = (request: { session?: { method?: string } | null }) => {
    if (!request.session) throw new ForbiddenAuthError("Sign in to do this.");
    if (request.session.method === "home")
      throw new ForbiddenAuthError("Use the importer from Hearth itself, not a home tablet.");
  };
  const STATUSES = [
    "queued",
    "downloading",
    "identifying",
    "review",
    "done",
    "failed",
    "unavailable",
    "cancelled",
  ] as const;
  const Tags = z
    .object({
      artist: z.string().max(200),
      title: z.string().max(200),
      album: z.string().max(200),
      albumArtist: z.string().max(200),
      year: z.number().int().optional(),
      genre: z.string().max(60).optional(),
      track: z.number().int().optional(),
      trackCount: z.number().int().optional(),
      disc: z.number().int().optional(),
      discCount: z.number().int().optional(),
    })
    .partial();

  app.get("/api/importer", async (request) => {
    owner(request);
    return importer.view();
  });

  app.put("/api/importer/settings", async (request) => {
    owner(request);
    const b = z
      .object({
        format: z.enum(IMPORT_FORMATS),
        quality: z.union([z.literal(128), z.literal(192), z.literal(256), z.literal(320)]),
        concurrency: z.number().int().min(1).max(4),
        bandwidthKBs: z.number().int().min(0).max(1_000_000),
        interval: z.enum(SYNC_INTERVALS),
        layout: z.string().max(200),
        sureAt: z.number().int().min(50).max(100),
        paused: z.boolean(),
        plex: z
          .object({ serviceId: z.string(), section: z.string(), name: z.string().max(200) })
          .nullable(),
      })
      .partial()
      .strict()
      .parse(request.body);
    const { plex, ...rest } = b;
    return importer.saveSettings({
      ...rest,
      ...(plex !== undefined ? { plex: plex ?? undefined } : {}),
    });
  });

  app.post("/api/importer/setup", async (request) => {
    owner(request);
    const b = z
      .object({
        library: z.string().min(1).max(1000).optional(),
        folder: z.object({ rootId: z.string().min(1), path: z.string().max(1000) }).optional(),
        plex: z.object({ serviceId: z.string(), section: z.string() }).optional(),
      })
      .strict()
      .parse(request.body);
    const library =
      b.folder && opts.resolveFolder
        ? await opts.resolveFolder(b.folder.rootId, b.folder.path)
        : b.library;
    if (!library) throw new InvalidRequestError("Pick the music folder.");
    return importer.setup({ library, ...(b.plex ? { plex: b.plex } : {}) });
  });

  app.post("/api/importer/ytdlp/update", async (request) => {
    owner(request);
    return { version: await importer.updateYtdlp() };
  });

  app.post("/api/importer/import", async (request) => {
    owner(request);
    const b = z
      .object({
        links: z.string().min(1).max(50_000),
        subscribe: z.boolean().optional(),
        interval: z.enum(SYNC_INTERVALS).optional(),
      })
      .strict()
      .parse(request.body);
    const r = await importer.submit(splitLinks(b.links), {
      ...(b.subscribe !== undefined ? { subscribe: b.subscribe } : {}),
      ...(b.interval ? { interval: b.interval } : {}),
    });
    void importer.tick();
    return r;
  });

  app.get<{ Querystring: { status?: string; source?: string; limit?: string; offset?: string } }>(
    "/api/importer/tracks",
    async (request) => {
      owner(request);
      const q = request.query;
      const status = (q.status ?? "")
        .split(",")
        .filter((s): s is TrackStatus => (STATUSES as readonly string[]).includes(s));
      return importer.tracks({
        ...(status.length ? { status } : {}),
        ...(q.source ? { source: q.source } : {}),
        limit: Math.max(1, Math.min(500, Number(q.limit) || 100)),
        offset: Math.max(0, Number(q.offset) || 0),
      });
    },
  );

  app.post<{ Params: { id: string } }>("/api/importer/tracks/:id/cancel", async (request) => {
    owner(request);
    await importer.cancel(request.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>("/api/importer/tracks/:id/retry", async (request) => {
    owner(request);
    await importer.retry(request.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>("/api/importer/tracks/:id/accept", async (request) => {
    owner(request);
    const b = z
      .object({ candidate: z.number().int().min(0).max(9).optional(), tags: Tags.optional() })
      .strict()
      .parse(request.body ?? {});
    await importer.accept(request.params.id, {
      ...(b.candidate !== undefined ? { candidate: b.candidate } : {}),
      ...(b.tags ? { tags: b.tags } : {}),
    });
    return { ok: true };
  });
  app.post("/api/importer/retry-failed", async (request) => {
    owner(request);
    const b = z
      .object({ source: z.string().optional() })
      .strict()
      .parse(request.body ?? {});
    return importer.retryFailed(b.source);
  });

  // Asks MusicBrainz again about every song in Needs a look (one playlist's, or all).
  app.post("/api/importer/retry-review", async (request) => {
    owner(request);
    const b = z
      .object({ source: z.string().optional() })
      .strict()
      .parse(request.body ?? {});
    return importer.retryReview(b.source);
  });

  app.patch<{ Params: { id: string } }>("/api/importer/sources/:id", async (request) => {
    owner(request);
    const b = z
      .object({
        subscribed: z.boolean(),
        interval: z.enum(SYNC_INTERVALS),
        paused: z.boolean(),
        title: z.string().max(200),
      })
      .partial()
      .strict()
      .parse(request.body);
    await importer.editSource(request.params.id, b);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>("/api/importer/sources/:id/sync", async (request) => {
    owner(request);
    await importer.syncNow(request.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>("/api/importer/sources/:id/cancel", async (request) => {
    owner(request);
    await importer.cancelSource(request.params.id);
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>("/api/importer/sources/:id", async (request) => {
    owner(request);
    await importer.removeSource(request.params.id);
    return { ok: true };
  });
}
