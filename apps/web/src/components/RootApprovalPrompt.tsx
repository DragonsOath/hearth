import { useState } from "react";
import { startAuthentication } from "@simplewebauthn/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fingerprint } from "lucide-react";
import { api } from "../data/api";
import { Button } from "./ui";

/**
 * Security checklist F31: a step of an approved plan that only knew its root action while running
 * waits here for the owner's passkey, with the action in plain words. Nothing is done until the
 * passkey is used, and Decline (or not coming back within the time shown) changes nothing.
 */

/** Why the browser's passkey request didn't complete, in plain words. */
export function passkeyProblem(e: unknown): string {
  if (e instanceof Error && e.name === "NotAllowedError")
    return "The passkey wasn't used. Try again when you're ready.";
  if (e instanceof Error && (e.name === "SecurityError" || /invalid domain/i.test(e.message)))
    return "Passkeys work only when Hearth is open at its name (like its Tailscale name or hearth.local), not at a number address. Open it there and approve again.";
  return e instanceof Error ? e.message : String(e);
}

interface PendingRoot {
  id: string;
  jobId: string;
  step: number;
  what: string[];
  until: string;
}

export function RootApprovalPrompt() {
  const qc = useQueryClient();
  const [error, setError] = useState<string>();
  const pending = useQuery({
    queryKey: ["root-approvals"],
    queryFn: () => api<{ pending: PendingRoot[] }>("GET", "/api/admin/root-approvals"),
    refetchInterval: 4_000,
    retry: false,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["root-approvals"] });
  const sign = useMutation({
    mutationFn: async (id: string) => {
      const options = await api<Parameters<typeof startAuthentication>[0]["optionsJSON"]>(
        "POST",
        `/api/admin/root-approvals/${encodeURIComponent(id)}/options`,
        {},
      );
      const response = await startAuthentication({ optionsJSON: options });
      await api("POST", `/api/admin/root-approvals/${encodeURIComponent(id)}`, { response });
    },
    onMutate: () => setError(undefined),
    onError: (e) => setError(passkeyProblem(e)),
    onSettled: refresh,
  });
  const decline = useMutation({
    mutationFn: (id: string) =>
      api("DELETE", `/api/admin/root-approvals/${encodeURIComponent(id)}`),
    onSettled: refresh,
  });
  const first = pending.data?.pending[0];
  if (!first) return null;
  const until = new Date(first.until).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <div
      role="alertdialog"
      aria-labelledby="root-approval-title"
      aria-describedby="root-approval-what"
      className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-lg rounded-2xl border border-gold/50 bg-raised p-5 shadow-2xl backdrop-blur-xl md:bottom-6"
      data-testid="root-approval"
    >
      <div className="flex items-start gap-3">
        <Fingerprint className="mt-0.5 h-6 w-6 shrink-0 text-gold" strokeWidth={1.6} aria-hidden />
        <div className="min-w-0">
          <h2 id="root-approval-title" className="text-[0.98rem] font-medium text-ink">
            A step of your plan needs your passkey
          </h2>
          <div id="root-approval-what" className="mt-1 text-[0.86rem] leading-relaxed text-muted">
            <p>It will do this with administrator rights, and nothing else:</p>
            <ul className="mt-1 list-disc pl-5 text-ink">
              {first.what.map((w) => (
                <li key={w} className="break-words">
                  {w}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-faint">
              It waits until {until}, then stops without changing anything.
            </p>
          </div>
          {error && (
            <p role="alert" className="mt-2 text-[0.84rem] text-bad">
              {error}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              tone="primary"
              disabled={sign.isPending || decline.isPending}
              onClick={() => sign.mutate(first.id)}
              data-testid="root-approval-sign"
            >
              {sign.isPending ? "Waiting for your passkey..." : "Approve with your passkey"}
            </Button>
            <Button
              disabled={sign.isPending || decline.isPending}
              onClick={() => decline.mutate(first.id)}
              data-testid="root-approval-decline"
            >
              Decline
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
