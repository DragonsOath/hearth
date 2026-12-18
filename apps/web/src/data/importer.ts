import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ImporterSettings,
  ImporterTrack,
  ImporterView,
  SyncInterval,
  TrackStatus,
  TrackTags,
} from "@dragon-control/core";
import { api } from "./api";

/** The Media Importer (12-14). */
export function useImporter() {
  return useQuery({
    queryKey: ["importer"],
    queryFn: () => api<ImporterView>("GET", "/api/importer"),
    // Live while songs are moving; quiet otherwise.
    refetchInterval: (q) => {
      const o = q.state.data?.overview;
      return o && (o.active > 0 || o.queued > 0) ? 3000 : 20_000;
    },
  });
}

export function useImporterTracks(status: TrackStatus[], source?: string) {
  return useQuery({
    queryKey: ["importer", "tracks", status.join(","), source ?? ""],
    queryFn: () =>
      api<{ tracks: ImporterTrack[]; total: number }>(
        "GET",
        `/api/importer/tracks?status=${encodeURIComponent(status.join(","))}${source ? `&source=${encodeURIComponent(source)}` : ""}&limit=200`,
      ),
    refetchInterval: 4000,
  });
}

export function useImporterActions() {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: ["importer"] });
  const useM = <B>(fn: (b: B) => Promise<unknown>) => useMutation({ mutationFn: fn, onSuccess: done });
  return {
    setup: useM((b: { folder: { rootId: string; path: string }; plex?: { serviceId: string; section: string } }) =>
      api("POST", "/api/importer/setup", b),
    ),
    settings: useM((b: Partial<Omit<ImporterSettings, "plex" | "library">> & { plex?: ImporterSettings["plex"] | null }) =>
      api("PUT", "/api/importer/settings", b),
    ),
    updateYtdlp: useM(() => api<{ version: string }>("POST", "/api/importer/ytdlp/update")),
    importLinks: useM((b: { links: string; subscribe: boolean; interval: SyncInterval }) =>
      api<{ added: string[] }>("POST", "/api/importer/import", b),
    ),
    cancel: useM((id: string) => api("POST", `/api/importer/tracks/${encodeURIComponent(id)}/cancel`)),
    retry: useM((id: string) => api("POST", `/api/importer/tracks/${encodeURIComponent(id)}/retry`)),
    retryFailed: useM((source?: string) => api("POST", "/api/importer/retry-failed", source ? { source } : {})),
    retryReview: useM((source?: string) =>
      api<{ retried: number }>("POST", "/api/importer/retry-review", source ? { source } : {}),
    ),
    accept: useM((b: { id: string; candidate?: number; tags?: Partial<TrackTags> }) =>
      api("POST", `/api/importer/tracks/${encodeURIComponent(b.id)}/accept`, {
        ...(b.candidate !== undefined ? { candidate: b.candidate } : {}),
        ...(b.tags ? { tags: b.tags } : {}),
      }),
    ),
    editSource: useM((b: { id: string; subscribed?: boolean; interval?: SyncInterval; paused?: boolean; title?: string }) => {
      const { id, ...rest } = b;
      return api("PATCH", `/api/importer/sources/${encodeURIComponent(id)}`, rest);
    }),
    syncSource: useM((id: string) => api("POST", `/api/importer/sources/${encodeURIComponent(id)}/sync`)),
    cancelSource: useM((id: string) => api("POST", `/api/importer/sources/${encodeURIComponent(id)}/cancel`)),
    removeSource: useM((id: string) => api("DELETE", `/api/importer/sources/${encodeURIComponent(id)}`)),
  };
}
