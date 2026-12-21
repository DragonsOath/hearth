import { startAuthentication } from "@simplewebauthn/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { JOB_DONE, type Job, type JobStepInput } from "@dragon-control/core";
import { api } from "./api";
import { passkeyProblem } from "../components/RootApprovalPrompt";
import { useLiveQuery } from "../components/panels/lifecycle";

/** Jobs (Cave 2): plans of known operations, approved once, carried out step by step. */

function useRefresh() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ["jobs"] });
    void queryClient.invalidateQueries({ queryKey: ["workspace"] });
  };
}

const live = (job: Job | undefined) => Boolean(job && !JOB_DONE.includes(job.status));

export function useJobs() {
  return useQuery({
    queryKey: ["jobs"],
    queryFn: () => api<Job[]>("GET", "/api/jobs"),
    refetchInterval: (q) => (q.state.data?.some((j) => j.status === "running") ? 2000 : 15_000),
  });
}

/** Where a PC's jobs are: this Hearth's own, or another PC's through the link. */
const jobsAt = (pc?: string) => (pc ? `/api/on/${encodeURIComponent(pc)}/jobs` : "/api/jobs");

export function useJob(id: string | undefined, pc?: string) {
  return useLiveQuery({
    queryKey: ["jobs", id, pc ?? ""],
    queryFn: () => api<Job>("GET", `${jobsAt(pc)}/${encodeURIComponent(id!)}`),
    enabled: Boolean(id),
    // Progress fills in while it runs; a plan waiting for you is checked now and then.
    refetchInterval: (q) =>
      q.state.data?.status === "awaiting-approval"
        ? 15_000
        : live(q.state.data)
          ? 1500
          : false,
  });
}

export function usePlanJob() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({
      pc,
      ...body
    }: {
      title: string;
      reason?: string;
      steps: JobStepInput[];
      incidentId?: string;
      projectId?: string;
      /** Another PC: the plan is made and runs there. */
      pc?: string;
    }) => api<Job>("POST", jobsAt(pc), body),
    onSuccess: refresh,
  });
}

/**
 * Security checklist F31: approving a plan whose root actions are known now signs them with one
 * tap of the owner's passkey. Plans without any, and plans on another PC (that Hearth asks
 * itself), are approved as before; a step that learns its root action later asks then.
 */
async function approve(
  id: string,
  decision: "approve" | "decline",
  fingerprint: string | undefined,
  pc: string | undefined,
) {
  const at = `${jobsAt(pc)}/${encodeURIComponent(id)}`;
  let root: { response: unknown } | undefined;
  if (decision === "approve" && !pc) {
    // Not knowing them never blocks approving: a step whose root action wasn't signed here asks
    // for the passkey when it runs, and the root helper refuses anything unsigned.
    const r = await api<{ items: unknown[]; options?: unknown }>(
      "POST",
      `${at}/root-options`,
      {},
    ).catch(() => ({ items: [] as unknown[], options: undefined }));
    if (r.options) {
      try {
        const response = await startAuthentication({ optionsJSON: r.options as never });
        root = { response };
      } catch (e) {
        throw new Error(
          e instanceof Error && e.name === "NotAllowedError"
            ? "This plan has steps that run with administrator rights, so approving it needs your passkey. Nothing was approved."
            : `${passkeyProblem(e)} Nothing was approved.`,
          { cause: e },
        );
      }
    }
  }
  // A plan on a joined PC with administrator steps: a passkey only works at the address it was
  // made on, so it can't be signed from here. Say so at once, instead of a step that waits for a
  // passkey nobody is asked for.
  if (decision === "approve" && pc) {
    const r = await api<{ items: unknown[] }>("POST", `${at}/root-options`, {}).catch(() => ({
      items: [] as unknown[],
    }));
    if (r.items.length)
      throw new Error(
        "This plan has steps that run with administrator rights on that PC, so it needs your passkey there. Open that PC's own Hearth and approve it in Jobs. Nothing was approved.",
      );
  }
  return api<Job>("POST", `${at}/decision`, { decision, fingerprint, ...(root ? { root } : {}) });
}

export function useJobDecision() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({
      id,
      decision,
      fingerprint,
      pc,
    }: {
      id: string;
      decision: "approve" | "decline";
      /** The plan you were shown: approving anything else is refused. */
      fingerprint?: string;
      pc?: string;
    }) => approve(id, decision, fingerprint, pc),
    onSuccess: refresh,
    // Decided elsewhere already (another tab, a double click): show what is true now, not a page
    // still offering Approve (12-13, the chaotic-user pass).
    onError: refresh,
  });
}

export function useStopJob() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (id: string) => api<Job>("POST", `/api/jobs/${encodeURIComponent(id)}/stop`, {}),
    onSuccess: refresh,
  });
}

/** Long work reported from your machines (voice training, big copies): progress and stalls. */
export function useLongWork() {
  return useQuery({
    queryKey: ["work"],
    queryFn: () => api<import("@dragon-control/core").TrackedWork[]>("GET", "/api/work"),
    refetchInterval: (q) =>
      q.state.data?.some((w) => w.status === "running" || w.status === "stalled") ? 15_000 : 60_000,
  });
}
