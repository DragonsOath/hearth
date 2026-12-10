import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProtectionRecord } from "@dragon-control/core";
import { api } from "./api";

/** Every torrent app and its VPN protection (torrent protection, 12-10). */
export function useTorrentProtection() {
  return useQuery({
    queryKey: ["torrent-protection"],
    queryFn: () => api<{ clients: ProtectionRecord[] }>("GET", "/api/torrent-protection"),
    refetchInterval: 60_000,
  });
}

/** Checks one torrent app's protection now. */
export function useCheckProtection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (serviceId: string) =>
      api<ProtectionRecord>("POST", `/api/torrent-protection/${serviceId}/check`, {}),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["torrent-protection"] }),
  });
}
