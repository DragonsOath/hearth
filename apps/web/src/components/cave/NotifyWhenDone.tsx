import { useEffect, useState } from "react";
import { Link } from "react-router";
import { BellRing } from "lucide-react";
import { api } from "../../data/api";
import { hearthAppNotices } from "../../data/appNotices";
import { Button } from "../ui";

/**
 * "Would you like to be notified when it's done?" (owner 12-28: "Yes or No and if you ignore it
 * it defaults to no"). Asked under the conversation once Ember has been working for a little
 * while. Yes tells Hearth to send one notification when this task ends; No, or no answer, sends
 * nothing: nothing is kept until Yes is pressed, and the question goes away with the answer.
 *
 * Asked only where a notification could arrive (notifications are on for a phone), or inside the
 * Hearth app, where turning them on is one step away. When the owner asked in their own words
 * ("notify me when this is done"), the promise shows here at once instead of the question.
 */

/**
 * How long Ember works before the question is asked: only long jobs get it (12-29: "why is it
 * asking me after every prompt").
 */
export const NOTIFY_ASK_AFTER_MS = 120_000;

/** No once means no from then on, on this device; "notify me when it's done" still works. */
const DECLINED = "hearth.notify-declined";
const declined = () => {
  try {
    return localStorage.getItem(DECLINED) === "1";
  } catch {
    return false;
  }
};

type Phase = "hidden" | "asking" | "yes" | "no" | "how";

export function NotifyWhenDone({
  conversationId,
  working,
  askAfterMs = NOTIFY_ASK_AFTER_MS,
}: {
  conversationId?: string;
  /** Ember is working on an answer in this conversation right now. */
  working: boolean;
  askAfterMs?: number;
}) {
  // One question per answer under way: it starts over with each, and goes away with it.
  if (!working || !conversationId) return null;
  return (
    <Question
      key={conversationId}
      url={`/api/agent/conversations/${encodeURIComponent(conversationId)}/notify`}
      askAfterMs={askAfterMs}
    />
  );
}

function Question({ url, askAfterMs }: { url: string; askAfterMs: number }) {
  const [phase, setPhase] = useState<Phase>("hidden");
  const [how, setHow] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let over = false;
    const read = () => api<{ on: boolean; ready: boolean }>("GET", url).catch(() => undefined);
    // Asked for in their own words: said back at once, so they know it was heard.
    const early = window.setTimeout(() => {
      void read().then((s) => {
        if (!over && s?.on) setPhase("yes");
      });
    }, 1_500);
    const ask = window.setTimeout(() => {
      void read().then((s) => {
        if (over || !s) return;
        if (s.on) setPhase("yes");
        else if (declined()) return;
        else if (s.ready || hearthAppNotices()) setPhase((p) => (p === "hidden" ? "asking" : p));
      });
    }, askAfterMs);
    return () => {
      over = true;
      window.clearTimeout(early);
      window.clearTimeout(ask);
    };
  }, [url, askAfterMs]);

  if (phase === "hidden" || phase === "no") return null;

  const answer = async (yes: boolean) => {
    if (!yes) {
      // No is the same as no answer: nothing was kept, so there is nothing to undo. It isn't
      // asked again on this device.
      try {
        localStorage.setItem(DECLINED, "1");
      } catch {
        // Private window: asked again next time, nothing worse.
      }
      setPhase("no");
      return;
    }
    setBusy(true);
    try {
      const r = await api<{ on: boolean; how?: string }>("POST", url, { on: true });
      if (r.on) setPhase("yes");
      else {
        setHow(r.how);
        setPhase("how");
      }
    } catch {
      setHow("That didn't go through. Try again in a moment.");
      setPhase("how");
    } finally {
      setBusy(false);
    }
  };

  return (
    <li
      className="ar-rise max-w-[88%] rounded-xl border border-gold/50 bg-gold/5 p-4 text-[0.88rem]"
      data-testid="notify-when-done"
      data-phase={phase}
    >
      {phase === "asking" ? (
        <>
          <p className="flex items-start gap-2 leading-relaxed text-ink">
            <BellRing className="mt-0.5 h-5 w-5 shrink-0 text-gold" strokeWidth={1.6} aria-hidden />
            <span>Would you like to be notified when it&apos;s done?</span>
          </p>
          <div className="mt-3 flex flex-wrap gap-2 pl-7">
            <Button
              tone="primary"
              className="min-w-20"
              disabled={busy}
              onClick={() => void answer(true)}
              data-testid="notify-yes"
            >
              Yes
            </Button>
            <Button
              className="min-w-20"
              disabled={busy}
              onClick={() => void answer(false)}
              data-testid="notify-no"
            >
              No
            </Button>
          </div>
        </>
      ) : (
        <p role="status" className="flex items-start gap-2 leading-relaxed text-ink">
          <BellRing className="mt-0.5 h-5 w-5 shrink-0 text-gold" strokeWidth={1.6} aria-hidden />
          <span key={phase} className="tr-swap">
            {phase === "yes" ? (
              "I'll send you a notification when this is done."
            ) : (
              <>
                {how}{" "}
                {hearthAppNotices() && (
                  <Link
                    className="text-gold underline underline-offset-2"
                    to="/notifications#this-phone"
                  >
                    Open Notifications
                  </Link>
                )}
              </>
            )}
          </span>
        </p>
      )}
    </li>
  );
}
