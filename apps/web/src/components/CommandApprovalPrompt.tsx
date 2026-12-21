import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TerminalSquare } from "lucide-react";
import { api } from "../data/api";
import { Button } from "./ui";

/**
 * Security checklist F20, part A: a shell command an Ember run wants to type that the owner's ask
 * level holds. It waits here, in plain words, with Allow and Decline, wherever the owner is.
 * Nothing runs until Allow; Decline, or no answer in time, and it doesn't run.
 */

interface PendingCommand {
  id: string;
  command: string;
  kind: "small" | "risky";
  why: string;
  run: string;
  at: string;
}

export function CommandApprovalPrompt() {
  const qc = useQueryClient();
  const [error, setError] = useState<string>();
  const pending = useQuery({
    queryKey: ["command-approvals"],
    queryFn: () => api<{ pending: PendingCommand[] }>("GET", "/api/agent/command-approvals"),
    refetchInterval: 3_000,
    retry: false,
  });
  const answer = useMutation({
    mutationFn: ({ id, allow }: { id: string; allow: boolean }) =>
      api("POST", `/api/agent/command-approvals/${encodeURIComponent(id)}`, { allow }),
    onMutate: () => setError(undefined),
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
    onSettled: () => qc.invalidateQueries({ queryKey: ["command-approvals"] }),
  });
  const first = pending.data?.pending[0];
  if (!first) return null;
  const more = (pending.data?.pending.length ?? 1) - 1;
  return (
    <div
      role="alertdialog"
      aria-labelledby="command-approval-title"
      aria-describedby="command-approval-what"
      className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-lg rounded-2xl border border-gold/50 bg-raised p-5 shadow-2xl backdrop-blur-xl md:bottom-6"
      data-testid="command-approval"
    >
      <div className="flex items-start gap-3">
        <TerminalSquare
          className="mt-0.5 h-6 w-6 shrink-0 text-gold"
          strokeWidth={1.6}
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <h2 id="command-approval-title" className="text-[0.98rem] font-medium text-ink">
            Ember wants to run a command
          </h2>
          <div
            id="command-approval-what"
            className="mt-1 text-[0.86rem] leading-relaxed text-muted"
          >
            <pre
              className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-panel p-2 font-mono text-[0.8rem] text-ink"
              data-testid="command-approval-command"
              // It can scroll (a long command): reachable by keyboard.
              tabIndex={0}
            >
              {first.command}
            </pre>
            <p className="mt-2">{first.why}</p>
            <p className="mt-1 text-faint">
              From {first.run}. Nothing runs unless you allow it.
              {more > 0 ? ` ${more} more waiting.` : ""}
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
              disabled={answer.isPending}
              onClick={() => answer.mutate({ id: first.id, allow: true })}
              data-testid="command-approval-allow"
            >
              Allow
            </Button>
            <Button
              disabled={answer.isPending}
              onClick={() => answer.mutate({ id: first.id, allow: false })}
              data-testid="command-approval-decline"
            >
              Decline
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
