import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { RequestLineView } from "@dragon-control/core";
import { api } from "../../data/api";

/** The Hearth phone app's bridge, as far as decisions go. Undefined in a browser. */
interface DecisionBridge {
  takeDecision?: () => string;
}

/**
 * Approve or Decline pressed on a "waiting for you" notification in the Hearth phone app (owner
 * 12-27). The app hands the decision to this page directly (never in an address, so no link can
 * approve anything), and the page records it with the owner's own sign-in, like the card's buttons.
 */
export function PhoneDecision() {
  const qc = useQueryClient();
  const [said, setSaid] = useState<string>();

  useEffect(() => {
    const app = (window as { HearthApp?: DecisionBridge }).HearthApp;
    if (!app?.takeDecision) return;
    const take = async () => {
      let d: { id?: string; do?: "approve" | "decline" | null };
      try {
        const raw = app.takeDecision!();
        if (!raw) return;
        d = JSON.parse(raw) as typeof d;
      } catch {
        return;
      }
      if (!d.id) return;
      try {
        const view = await api<RequestLineView>("GET", "/api/text-requests");
        const r = view.requests.find((x) => x.id === d.id);
        const name = r?.title
          ? `${r.title.title}${r.title.year ? ` (${r.title.year})` : ""}`
          : "That request";
        if (!r || r.state !== "pending") {
          setSaid(`${name} was already decided.`);
        } else if (!d.do) {
          // The notification itself was tapped: Home's list shows it with its buttons.
          window.location.hash = "needs-you";
          return;
        } else {
          await api("POST", `/api/text-requests/${encodeURIComponent(r.id)}/decision`, {
            decision: d.do,
            ...(r.approval ? { fingerprint: r.approval.fingerprint } : {}),
          });
          setSaid(
            d.do === "approve"
              ? `Approved: ${name} for ${r.from}.`
              : `Declined: ${name} for ${r.from}.`,
          );
          void qc.invalidateQueries({ queryKey: ["text-requests"] });
        }
      } catch (e) {
        setSaid(
          `That didn't go through: ${e instanceof Error ? e.message : "try again from Home"}.`,
        );
      }
      window.setTimeout(() => setSaid(undefined), 6000);
    };
    void take();
    const again = () => void take();
    window.addEventListener("hearth-decision", again);
    return () => window.removeEventListener("hearth-decision", again);
  }, [qc]);

  if (!said) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-4 top-[calc(4.5rem+env(safe-area-inset-top))] z-50 mx-auto max-w-md rounded-xl border border-gold/50 bg-raised px-4 py-3 text-[0.9rem] text-ink shadow-lg"
      data-testid="phone-decision"
    >
      {said}
    </div>
  );
}
