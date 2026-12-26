import { startAuthentication } from "@simplewebauthn/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AdminRightsView,
  RightsAction,
  RightsRequest,
  RightsScope,
} from "@dragon-control/core";
import { api, ApiError, useWorkspace } from "./api";

/**
 * Admin rights for Ember (Settings, Security): the switch, and the questions Ember asked
 * ("Give me admin rights?"). Every change starts with a tap of the owner's passkey; the
 * computer's password, when one is needed, is sent as plain bytes straight after and kept nowhere.
 */

const KEY = ["admin-rights"] as const;

/**
 * The switch and the questions. It is read again every few seconds only while something waits
 * for an answer or was just answered, so a conversation notices "Yes" without the whole app polling.
 */
export function useAdminRights(opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: KEY,
    queryFn: () => api<AdminRightsView>("GET", "/api/admin/rights"),
    enabled: opts.enabled ?? true,
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.requests.some(
        (r) => r.status === "waiting" || (r.status === "granted" && !r.continued),
      )
        ? 4_000
        : false,
  });
}

/** How many of Ember's questions wait (from the workspace, which every page already has). */
export function useRightsWaiting(): number {
  return useWorkspace().data?.adminRights?.waiting ?? 0;
}

export interface RightsResult {
  ok: boolean;
  message: string;
  problem?: string;
  detail?: string;
  command?: string;
  view: AdminRightsView;
}

/** The owner's tap over one change. Gives the ticket the password (or nothing) is sent with. */
export async function tapForRights(
  action: RightsAction,
  scope?: RightsScope,
): Promise<{ ticket: string; needsPassword: boolean }> {
  const begun = await api<{
    options: Parameters<typeof startAuthentication>[0]["optionsJSON"];
    needsPassword: boolean;
  }>("POST", "/api/admin/rights/begin", { action, ...(scope ? { scope } : {}) });
  const response = await startAuthentication({ optionsJSON: begun.options });
  return api<{ ticket: string; needsPassword: boolean }>("POST", "/api/admin/rights/confirm", {
    response,
  });
}

/**
 * Carries the change out. The password travels as the request's own bytes (not inside JSON, so
 * nothing on the way parses or copies it as text) and this page keeps no copy.
 */
export async function applyRights(
  ticket: string,
  password: string,
  /** The question of Ember's this answers (the owner came from its Yes): only it carries on by itself. */
  answering?: string,
): Promise<RightsResult> {
  const bytes = new TextEncoder().encode(password);
  let res: Response;
  try {
    res = await fetch("/api/admin/rights/apply", {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-hearth-ticket": ticket,
        ...(answering ? { "x-hearth-ask": answering } : {}),
      },
      body: bytes,
    });
  } catch {
    throw new ApiError("Hearth did not respond. It may be restarting or offline.", 0);
  } finally {
    bytes.fill(0);
  }
  const payload = (await res.json().catch(() => null)) as
    | (RightsResult & { message?: string })
    | null;
  if (!res.ok || !payload)
    throw new ApiError(payload?.message ?? `The server responded ${res.status}.`, res.status);
  return payload;
}

export function useRightsRefresh() {
  const qc = useQueryClient();
  return (view?: AdminRightsView) => {
    if (view) qc.setQueryData(KEY, view);
    else void qc.invalidateQueries({ queryKey: KEY });
    void qc.invalidateQueries({ queryKey: ["admin-elevation"] });
    void qc.invalidateQueries({ queryKey: ["workspace"] });
    void qc.invalidateQueries({ queryKey: ["audit"] });
  };
}

/** The switch, off: at once, with nothing asked. */
export function useRightsOff() {
  const refresh = useRightsRefresh();
  return useMutation({
    mutationFn: () => api<AdminRightsView>("POST", "/api/admin/rights/off", {}),
    onSuccess: (view) => refresh(view),
  });
}

/** "No" to Ember's question. */
export function useDeclineRights() {
  const refresh = useRightsRefresh();
  return useMutation({
    mutationFn: (id: string) =>
      api<RightsRequest>(
        "POST",
        `/api/admin/rights/requests/${encodeURIComponent(id)}/decline`,
        {},
      ),
    onSettled: () => refresh(),
  });
}

/**
 * Whether this page is the one that tells the conversation to carry on (only one ever is). By
 * itself only for the question the owner answered; `pressed` is their Continue on any other.
 */
export async function claimContinue(id: string, pressed = false): Promise<boolean> {
  const r = await api<{ go: boolean }>(
    "POST",
    `/api/admin/rights/requests/${encodeURIComponent(id)}/continue`,
    pressed ? { pressed: true } : {},
  ).catch(() => ({ go: false }));
  return r.go;
}

/** What Ember is told once the owner said yes, so the work she stopped picks up where it was. */
export const CARRY_ON = "Admin rights are on now. Carry on with what you were doing.";
/** ...and in a Council, whose agents hand the change to Ember rather than make it themselves. */
export const CARRY_ON_COUNCIL =
  "Admin rights are on now. Carry on: say exactly what should be changed, and I will have Ember make it as a plan I approve.";
