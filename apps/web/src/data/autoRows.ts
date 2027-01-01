import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AutoRowsView } from "@dragon-control/core";
import { api } from "./api";

/**
 * Ember Automated Rows (owner spec 12-28): the lineup for one Plex, its idea pool and its
 * history. Every edit returns the new view, which replaces the cached one at once, so the Forge
 * sheet and the Home rows card show the same draft.
 */

const q = (serviceId: string) => `serviceId=${encodeURIComponent(serviceId)}`;
export const autoKey = (serviceId: string) => ["auto-rows", serviceId] as const;

/**
 * `live`: the lineup editor is open (the Forge sheet). Ember may edit the draft from any
 * conversation, also one that is live on Plex and unchanged, so the sheet asks every few seconds
 * whatever its state (12-31); the card in Home rows only does while a draft is being worked on.
 */
export function useAutoRows(serviceId: string | undefined, live = false) {
  return useQuery({
    queryKey: autoKey(serviceId ?? ""),
    queryFn: () => api<AutoRowsView>("GET", `/api/home-rows/auto?${q(serviceId!)}`),
    enabled: Boolean(serviceId),
    // Ember edits the draft from the conversation: the sheet follows within a few seconds.
    refetchInterval: (s) =>
      live || s.state.data?.state === "setup" || s.state.data?.changed ? 4000 : 60_000,
  });
}

export interface AutoIdea {
  id: string;
  name: string;
  purpose: string;
  kinds: ("movie" | "show")[];
  count: number;
  inSeason: boolean;
  inUse: boolean;
  tooSmall: boolean;
  season?: { from: string; to: string };
}

export function useAutoIdeas(serviceId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["auto-rows", serviceId, "ideas"],
    queryFn: () => api<AutoIdea[]>("GET", `/api/home-rows/auto/ideas?${q(serviceId)}`),
    enabled,
    staleTime: 60_000,
  });
}

export interface AutoRun {
  index: number;
  at: string;
  kind: "publish" | "content" | "category" | "rollback";
  ok: boolean;
  result: string;
  rows: string[];
}

export function useAutoHistory(serviceId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["auto-rows", serviceId, "history"],
    queryFn: () => api<AutoRun[]>("GET", `/api/home-rows/auto/history?${q(serviceId)}`),
    enabled,
  });
}

/** One action on the lineup; a view that comes back replaces the cached one. */
export function useAutoAction(serviceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      method = "POST",
      path,
      body,
    }: {
      method?: "POST" | "PUT" | "DELETE";
      path: string;
      body?: unknown;
    }) => api<unknown>(method, `/api/home-rows/auto${path}?${q(serviceId)}`, body ?? {}),
    onSuccess: (data) => {
      const view = (data as { view?: AutoRowsView } | AutoRowsView | undefined) ?? undefined;
      const v = view && "view" in view ? view.view : (view as AutoRowsView | undefined);
      if (v && typeof v === "object" && "state" in v && v.serviceId === serviceId)
        qc.setQueryData(autoKey(serviceId), v);
      void qc.invalidateQueries({ queryKey: ["auto-rows", serviceId] });
      void qc.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}
