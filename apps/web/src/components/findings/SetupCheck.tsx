import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, RefreshCw } from "lucide-react";
import type { CheckItem, CheckStatus, SetupCheck } from "@dragon-control/core";
import { api } from "../../data/api";
import { Sheet, cx } from "../ui";

/**
 * Check my setup (docs/design/INVESTIGATION.md): one button, one read-only sweep, the answer in
 * plain words. Problems first; what Hearth couldn't look at is said, never counted as fine.
 */

const STATUS: Record<CheckStatus, { label: string; dot: string; text: string }> = {
  problem: { label: "Needs fixing", dot: "bg-alert", text: "text-alert" },
  attention: { label: "Worth a look", dot: "bg-warn", text: "text-warn" },
  unseen: { label: "Couldn't check", dot: "bg-faint", text: "text-muted" },
  ok: { label: "Fine", dot: "bg-live", text: "text-live" },
};

export function useSetupCheck() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<SetupCheck>("POST", "/api/setup-check"),
    // It looked at every finding again: lists elsewhere catch up.
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["findings"] }),
  });
}

function Item({ item }: { item: CheckItem }) {
  const s = STATUS[item.status];
  return (
    <li className="border-b border-line py-3 last:border-b-0" data-testid="setup-check-item">
      <p className="flex items-start gap-2">
        <span
          className={cx("mt-[0.45rem] h-2 w-2 shrink-0 rounded-full", s.dot)}
          aria-hidden="true"
        />
        <span className="min-w-0">
          <span className="block text-[0.95rem] leading-snug text-ink">{item.title}</span>
          <span className={cx("text-[0.74rem] tracking-wide", s.text)}>{s.label}</span>
        </span>
      </p>
      {item.status !== "ok" && (
        <p className="mt-1.5 pl-4 text-[0.88rem] leading-relaxed text-muted">{item.detail}</p>
      )}
      {(item.evidence?.length || item.findingNumber) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 pl-4">
          {item.evidence?.length ? (
            <details className="text-[0.8rem] text-faint">
              <summary className="cursor-pointer hover:text-ink">What Hearth saw</summary>
              <ul className="mt-1 space-y-1 break-words">
                {item.evidence.map((e, i) => (
                  <li key={i} className="font-mono text-[0.74rem] leading-snug">
                    {e}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {item.findingNumber !== undefined && (
            <Link
              to={`/findings/${item.findingNumber}`}
              className="inline-flex items-center gap-1 text-[0.8rem] text-gold hover:underline"
            >
              Details and fixes <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          )}
        </div>
      )}
    </li>
  );
}

export function SetupCheckSheet({ onClose }: { onClose: () => void }) {
  const check = useSetupCheck();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    check.mutate();
  }, [check]);
  const r = check.data;
  return (
    <Sheet
      label="Check my setup"
      eyebrow="Check my setup"
      title={
        check.isPending
          ? "Checking everything..."
          : check.isError
            ? "The check didn't finish"
            : r?.headline
      }
      onClose={onClose}
      wide
    >
      <div className="px-6 pb-6" data-testid="setup-check">
        {check.isPending && (
          <p className="text-[0.92rem] leading-relaxed text-muted" role="status">
            Hearth is looking at your apps, containers, storage and backups again, and at this
            server&apos;s network, memory, disks and system log. It changes nothing. This takes up
            to a minute.
          </p>
        )}
        {check.isError && (
          <p className="text-[0.92rem] text-muted" role="alert">
            {check.error instanceof Error ? check.error.message : "Something went wrong."} Try again
            in a moment.
          </p>
        )}
        {r && (
          <ul aria-label="What Hearth checked">
            {r.items.map((item, i) => (
              <Item key={`${item.area}:${item.title}:${i}`} item={item} />
            ))}
          </ul>
        )}
        {!check.isPending && (
          <button
            type="button"
            onClick={() => check.mutate()}
            className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-full border border-line px-4 text-[0.86rem] text-muted hover:text-ink"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Check again
          </button>
        )}
      </div>
    </Sheet>
  );
}
