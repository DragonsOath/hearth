import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SeasonFollowsView, SeasonNewsView } from "@dragon-control/core";
import { api } from "./api";

/**
 * Season following (docs/design/SEASON_FOLLOWING.md): who has finished which season on the media
 * servers, as Hearth worked it out from their own watch history, and (part 2) each followed
 * show's next season and each server's New seasons row.
 */

/** The owner's list: the followers, and what part 2 adds (missing on an older server). */
export type SeasonView = SeasonFollowsView & Partial<SeasonNewsView>;

export const seasonFollowsKey = ["season-follows"] as const;

export function useSeasonFollows(enabled = true) {
  return useQuery({
    queryKey: seasonFollowsKey,
    queryFn: () => api<SeasonView>("GET", "/api/season-follows"),
    enabled,
    // Hearth reads each server once an hour: the list has no reason to move faster.
    refetchInterval: 5 * 60_000,
  });
}

/** Check now: Hearth reads each server's new plays straight away; the fresh list comes back. */
export function useSeasonFollowsCheck() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<SeasonView>("POST", "/api/season-follows/check", {}),
    onSuccess: (view) => qc.setQueryData(seasonFollowsKey, view),
  });
}

/**
 * The New seasons row: its switch for one server, or how many weeks a show stays in it. The
 * owner's own tap acts at once (Hearth makes or removes its collection); the list is read again.
 */
export function useNewSeasonsRow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (change: { serviceId: string; enabled: boolean } | { rowWeeks: number }) =>
      api<SeasonNewsView>("POST", "/api/home-rows/new-seasons", change),
    onSettled: () => qc.invalidateQueries({ queryKey: seasonFollowsKey }),
  });
}
