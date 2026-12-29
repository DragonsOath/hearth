import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  StaleApproveResult,
  StaleChoice,
  StaleSettings,
  StaleShowsView,
  WorkspaceView,
} from "@dragon-control/core";
import { api } from "./api";

/**
 * Season following, part 3 (docs/design/SEASON_FOLLOWING.md): shows nobody is watching. Hearth
 * looks once a week and when a drive runs low, and lays what it finds out in ONE Forge sheet.
 * The card in Home rows holds its settings, the Kept list and Look now; the sheet holds the
 * choices and the Approve that makes the one plan. Nothing is removed before that plan is
 * approved.
 */

export const staleShowsKey = ["stale-shows"] as const;

export function useStaleShows(enabled = true) {
  return useQuery({
    queryKey: staleShowsKey,
    queryFn: () => api<StaleShowsView>("GET", "/api/stale-shows"),
    enabled,
    // Hearth looks once a week: the card has no reason to move faster.
    refetchInterval: 5 * 60_000,
  });
}

/** Look now: the media servers are read, every show decided again, and the sheet filled. */
export function useStaleLook() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<{
        workspaceId?: string;
        shows: number;
        bytes: number;
        result: string;
        view: StaleShowsView;
      }>("POST", "/api/stale-shows/look", {}),
    onSuccess: (out) => {
      qc.setQueryData(staleShowsKey, out.view);
      void qc.invalidateQueries({ queryKey: ["workspaces"] });
    },
  });
}

export function useStaleSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<StaleSettings>) =>
      api<StaleShowsView>("POST", "/api/stale-shows/settings", patch),
    onSuccess: (view) => qc.setQueryData(staleShowsKey, view),
  });
}

/** Keep, or its undo from the Kept list (the show may be suggested again). */
export function useStaleKeep() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (change: { showKey: string; keep: boolean; title?: string; year?: number }) =>
      api<StaleShowsView>("POST", "/api/stale-shows/keep", change),
    onSuccess: (view) => {
      qc.setQueryData(staleShowsKey, view);
      void qc.invalidateQueries({ queryKey: ["workspaces", "one"] });
    },
  });
}

/** One show's choice on the sheet. Keep is remembered at once. */
export function useStaleChoose(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (change: { itemId: string; choice: StaleChoice }) =>
      api<WorkspaceView>("POST", "/api/stale-shows/choose", { workspaceId, ...change }),
    onSuccess: (view) => {
      qc.setQueryData(["workspaces", "one", view.id], view);
      void qc.invalidateQueries({ queryKey: staleShowsKey });
    },
  });
}

/** Approve on the sheet: the ONE plan for every ticked show. It waits for the owner's OK. */
export function useStaleApprove(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<StaleApproveResult>("POST", "/api/stale-shows/approve", { workspaceId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["workspaces"] });
      void qc.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}
