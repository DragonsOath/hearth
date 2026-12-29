import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SeasonFollowsView } from "@dragon-control/core";
import { api } from "./api";

/**
 * Season following (docs/design/SEASON_FOLLOWING.md): who has finished which season on the media
 * servers, as Hearth worked it out from their own watch history. Read only here.
 */

export const seasonFollowsKey = ["season-follows"] as const;

export function useSeasonFollows(enabled = true) {
  return useQuery({
    queryKey: seasonFollowsKey,
    queryFn: () => api<SeasonFollowsView>("GET", "/api/season-follows"),
    enabled,
    // Hearth reads each server once an hour: the list has no reason to move faster.
    refetchInterval: 5 * 60_000,
  });
}

/** Check now: Hearth reads each server's new plays straight away; the fresh list comes back. */
export function useSeasonFollowsCheck() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<SeasonFollowsView>("POST", "/api/season-follows/check", {}),
    onSuccess: (view) => qc.setQueryData(seasonFollowsKey, view),
  });
}
