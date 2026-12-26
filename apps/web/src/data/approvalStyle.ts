import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

/**
 * Settings, Ember, "Show commands (for developers)" (12-25). Approvals always lead with plain
 * words; this only chooses whether the code is already open under them. It never changes what
 * needs an approval.
 */
export function useShowCommands(): boolean {
  const q = useQuery({
    queryKey: ["approval-style"],
    queryFn: () => api<{ showCommands: boolean }>("GET", "/api/agent/approval-style"),
    retry: false,
    staleTime: 30_000,
  });
  return q.data?.showCommands === true;
}

export function useSetShowCommands() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (showCommands: boolean) =>
      api<{ showCommands: boolean }>("PUT", "/api/agent/approval-style", { showCommands }),
    onSuccess: (r) => qc.setQueryData(["approval-style"], r),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["approval-style"] });
      void qc.invalidateQueries({ queryKey: ["command-approvals"] });
    },
  });
}
