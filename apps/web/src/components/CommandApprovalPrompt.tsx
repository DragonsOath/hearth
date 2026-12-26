import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldQuestion } from "lucide-react";
import type { PlainApproval } from "@dragon-control/core";
import { api } from "../data/api";
import { COMMAND_TITLE, PlainWords } from "./jobs/PlainWords";
import { Button, cx } from "./ui";

/**
 * Security checklist F20, part A: a shell command an Ember run wants to type that the owner's ask
 * level holds. It waits here with Allow and Decline, wherever the owner is. Nothing runs until
 * Allow; Decline, or no answer in time, and it doesn't run.
 *
 * In plain words (12-25, the owner: "it's just code... tell me in layman's terms what you're
 * doing"): what it will do, why, and Hearth's own honest line about its effect lead. The command
 * itself is behind "Show the command", or open already with Settings, Ember, Show commands.
 */

interface PendingCommand {
  id: string;
  command: string;
  kind: "small" | "risky";
  why: string;
  run: string;
  at: string;
  plain: PlainApproval;
}

/** The frame's colour follows how serious the effect is: amber to ask, red when it can't be undone. */
const FRAME: Record<PlainApproval["effect"], string> = {
  looks: "border-gold/50",
  unsure: "border-amber/50",
  changes: "border-amber/50",
  destructive: "border-bad/60",
};
const ICON: Record<PlainApproval["effect"], string> = {
  looks: "text-gold",
  unsure: "text-amber",
  changes: "text-amber",
  destructive: "text-bad",
};

export function CommandApprovalPrompt() {
  const qc = useQueryClient();
  const [error, setError] = useState<string>();
  const pending = useQuery({
    queryKey: ["command-approvals"],
    queryFn: () =>
      api<{ pending: PendingCommand[]; showCommands?: boolean }>(
        "GET",
        "/api/agent/command-approvals",
      ),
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
  const { plain } = first;
  const allowing = answer.isPending && answer.variables?.allow === true;
  const declining = answer.isPending && answer.variables?.allow === false;
  return (
    <div
      // A new question (another command) is a new card: it rises in again.
      key={first.id}
      role="alertdialog"
      aria-labelledby="command-approval-title"
      aria-describedby="command-approval-what"
      className={cx(
        // Above the chat and the plan dock (z-75): a held command is the most urgent thing on screen.
        "approval-rise approval-card fixed inset-x-4 bottom-24 z-[76] mx-auto max-h-[calc(100dvh-8rem)] max-w-lg overflow-y-auto rounded-2xl border p-5 shadow-2xl md:bottom-6",
        FRAME[plain.effect],
      )}
      data-testid="command-approval"
      data-effect={plain.effect}
    >
      <div className="flex items-start gap-3">
        <ShieldQuestion
          className={cx("mt-0.5 h-6 w-6 shrink-0", ICON[plain.effect])}
          strokeWidth={1.6}
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <h2 id="command-approval-title" className="text-[0.98rem] font-medium text-ink">
            {COMMAND_TITLE[plain.effect]}
          </h2>
          <div className="mt-2">
            <PlainWords
              id="command-approval-what"
              plain={plain}
              code={first.command}
              showCode={pending.data?.showCommands === true}
            />
          </div>
          <p className="mt-2 text-[0.78rem] leading-relaxed text-faint">
            From {first.run}. {first.why} Nothing runs unless you allow it.
            {more > 0 ? ` ${more} more waiting.` : ""}
          </p>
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
              <span key={String(allowing)} className="tr-swap">
                {allowing ? "Allowing" : "Allow"}
              </span>
            </Button>
            <Button
              disabled={answer.isPending}
              onClick={() => answer.mutate({ id: first.id, allow: false })}
              data-testid="command-approval-decline"
            >
              <span key={String(declining)} className="tr-swap">
                {declining ? "Declining" : "Decline"}
              </span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
