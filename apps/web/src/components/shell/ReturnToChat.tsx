import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { useAiName } from "../../data/api";
import { LinkButton, Panel, type ButtonTone } from "../ui";

/**
 * Anything the chat sends you off to (connect an AI, sign in, approve) brings you back to it
 * (12-05 beginner test: after a detour a new owner was stranded with no way back but finding
 * the Lair). The link out carries `?back=`; the page it opens shows Back to Ember, and returns on
 * its own once the thing you went there for is done.
 */

/** `?back=` for a link out of the page you are on now. */
export function useBackParam(): string {
  const loc = useLocation();
  return `back=${encodeURIComponent(loc.pathname + loc.search)}`;
}

/** Add `?back=` (or `&back=`) to a link out. */
export function withBack(to: string, back: string): string {
  return `${to}${to.includes("?") ? "&" : "?"}${back}`;
}

/** Where to go back to: only a path inside Hearth. */
export function useBackTarget(): string | undefined {
  const [params] = useSearchParams();
  const back = params.get("back");
  if (!back || !back.startsWith("/") || back.startsWith("//")) return undefined;
  return back;
}

/**
 * Back to the chat: a clear button while you are here, and straight back once `done` turns true
 * (only a change seen on this page, so opening it already done does not bounce you away).
 */
export function ReturnToChat({
  to,
  done,
  doing,
  label,
}: {
  /** Where to go back to; defaults to `?back=`. Nothing is shown without one. */
  to?: string;
  /** What you came here for is finished. */
  done: boolean;
  /** What to say while it is not done yet. */
  doing: string;
  /** The button's words; "Back to Ember" by default. */
  label?: string;
}) {
  const aiName = useAiName();
  const navigate = useNavigate();
  const fromParam = useBackTarget();
  const target = to ?? fromParam;
  // Done already when this opened: no bounce, only the button.
  const [doneAtOpen] = useState(done);
  const returning = done && !doneAtOpen;
  useEffect(() => {
    if (!target || !returning) return;
    const t = setTimeout(() => void navigate(target), 2500);
    return () => clearTimeout(t);
  }, [target, returning, navigate]);
  if (!target) return null;
  return (
    <div data-testid="return-to-chat">
      <Panel className="mb-8 border-gold/40 p-5 sm:p-6">
        <p className="text-[0.9rem] leading-relaxed text-ink" aria-live="polite">
          {returning ? "Done. Taking you back to keep going..." : doing}
        </p>
        <div className="mt-4">
          <LinkButton to={target} tone="primary">
            {label ?? `Back to ${aiName}`}
          </LinkButton>
        </div>
      </Panel>
    </div>
  );
}

/** A link out that brings you back here afterwards. */
export function LinkWithBack({
  to,
  className,
  children,
}: {
  to: string;
  className?: string;
  children: ReactNode;
}) {
  const back = useBackParam();
  return (
    <Link to={withBack(to, back)} className={className}>
      {children}
    </Link>
  );
}

/** The same, as a button. */
export function LinkButtonWithBack({
  to,
  tone,
  children,
}: {
  to: string;
  tone?: ButtonTone;
  children: ReactNode;
}) {
  const back = useBackParam();
  return (
    <LinkButton to={withBack(to, back)} {...(tone ? { tone } : {})}>
      {children}
    </LinkButton>
  );
}
