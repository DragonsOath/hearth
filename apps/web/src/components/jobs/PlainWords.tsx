import { useId, useState, type ReactNode } from "react";
import { ChevronRight, CircleHelp, Eye, Pencil, Trash2, TriangleAlert } from "lucide-react";
import type { ApprovalEffect, PlainApproval } from "@dragon-control/core";
import { cx } from "../ui";

/**
 * An approval in plain words (the owner, 12-25: "tell me in layman's terms what you're doing,
 * otherwise what's the point of asking?"): what it will do, why, and one honest line about its
 * effect, which is always Hearth's own reading. The code stays behind "Show the command", open
 * already only with Settings, Ember, Show commands (for developers).
 */

const EFFECT: Record<ApprovalEffect, { Icon: typeof Eye; tone: string }> = {
  looks: { Icon: Eye, tone: "text-live" },
  unsure: { Icon: CircleHelp, tone: "text-amber" },
  changes: { Icon: Pencil, tone: "text-amber" },
  destructive: { Icon: Trash2, tone: "text-bad" },
};

/** The honest effect line: an icon and colour by how serious it is, and Hearth's own words. */
export function EffectLine({
  effect,
  children,
  className,
  small,
}: {
  effect: ApprovalEffect;
  children: ReactNode;
  className?: string;
  /** In a list or a plan's card, where it sits under smaller text. */
  small?: boolean;
}) {
  const { Icon, tone } = EFFECT[effect];
  return (
    <p
      className={cx(
        "flex items-start gap-2 leading-relaxed",
        small ? "text-[0.8rem]" : "text-[0.86rem]",
        tone,
        className,
      )}
      data-testid="approval-effect"
      data-effect={effect}
    >
      <Icon className="mt-[0.2rem] h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </p>
  );
}

/** The code behind an approval: one small link away, or open already for developers. */
export function ShowCode({
  code,
  open: startOpen,
  what = "command",
}: {
  code: string;
  /** Settings, Ember, Show commands (for developers). */
  open: boolean;
  /** What the code is called: "command" for a shell command, "request" for a call to an app. */
  what?: string;
}) {
  const [chosen, setChosen] = useState<boolean>();
  const open = chosen ?? startOpen;
  const id = useId();
  return (
    <div className="mt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setChosen(!open)}
        className="group inline-flex min-h-8 items-center gap-1 rounded text-[0.78rem] text-gold hover:underline focus-visible:underline"
        data-testid="approval-show-code"
      >
        <ChevronRight
          className={cx(
            "h-3.5 w-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none",
            open && "rotate-90",
          )}
          strokeWidth={1.75}
          aria-hidden
        />
        {/* The label changes with the state: the new words rise in (tr-swap). */}
        <span key={String(open)} className="tr-swap">
          {open ? `Hide the ${what}` : `Show the ${what}`}
        </span>
      </button>
      {open && (
        <pre
          id={id}
          className="plain-code mt-1 max-h-40 overflow-auto rounded-lg bg-panel p-2 font-mono text-[0.78rem] leading-relaxed break-words whitespace-pre-wrap text-ink"
          data-testid="approval-code"
          // It can scroll (a long command): reachable by keyboard.
          tabIndex={0}
        >
          {code}
        </pre>
      )}
    </div>
  );
}

/** What, why, the effect line and any warning: the part of an approval a person reads. */
export function PlainWords({
  plain,
  code,
  showCode,
  what,
  id,
}: {
  plain: PlainApproval;
  code?: string;
  showCode: boolean;
  what?: string;
  /** For aria-describedby on the dialog around it. */
  id?: string;
}) {
  return (
    <div id={id} data-testid="approval-plain">
      {plain.what.length === 1 ? (
        <p className="text-[0.92rem] leading-relaxed text-ink" data-testid="approval-what">
          {plain.what[0]}.
        </p>
      ) : (
        <ul
          className="list-disc space-y-0.5 pl-5 text-[0.92rem] leading-relaxed text-ink"
          data-testid="approval-what"
        >
          {plain.what.map((w) => (
            <li key={w} className="[overflow-wrap:anywhere]">
              {w}.
            </li>
          ))}
        </ul>
      )}
      {plain.why && (
        <p className="mt-2 text-[0.82rem] leading-relaxed text-muted" data-testid="approval-why">
          <span className="text-faint">Why: </span>
          you asked, &ldquo;{plain.why}&rdquo;
        </p>
      )}
      <EffectLine effect={plain.effect} className="mt-2">
        {plain.effectLine}
      </EffectLine>
      {plain.warning && (
        <p
          role="note"
          className="mt-2 flex items-start gap-2 rounded-lg border border-amber/50 bg-amber/5 px-3 py-2 text-[0.8rem] leading-relaxed text-ink"
          data-testid="approval-warning"
        >
          <TriangleAlert
            className="mt-[0.15rem] h-4 w-4 shrink-0 text-amber"
            strokeWidth={1.75}
            aria-hidden
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">{plain.warning}</span>
        </p>
      )}
      <p className="mt-1.5 text-[0.74rem] text-faint" data-testid="approval-by">
        {plain.by === "ember"
          ? "Ember's words. The line above is Hearth's own check of the command."
          : "Hearth's own reading of the command."}
      </p>
      {code !== undefined && <ShowCode code={code} open={showCode} what={what} />}
    </div>
  );
}

/** The heading for a command that waits: what kind of yes is being asked for. */
export const COMMAND_TITLE: Record<ApprovalEffect, string> = {
  looks: "Ember wants to look at something",
  unsure: "Ember wants to run something",
  changes: "Ember wants to change something",
  destructive: "Ember wants to do something that can't be undone",
};
