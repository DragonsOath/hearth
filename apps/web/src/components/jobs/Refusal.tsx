import { MessageCircle } from "lucide-react";
import { EmberMark } from "../ember/EmberMark";
import { useCaveMaybe } from "../shell/cave-context";

/**
 * Why Hearth won't do something, with a way to fix it right there (12-12, the owner: "there
 * should never be a block without a way for you to fix it right there with Ember"). The button
 * hands the reason to Ember, who finds the cause and proposes the fix as a plan to approve.
 */
export function Refusal({ reason, className }: { reason?: string; className?: string }) {
  const cave = useCaveMaybe();
  if (!reason) return null;
  return (
    <div className={className ?? "space-y-1.5"} role="alert">
      <p className="text-[0.8rem] text-amber">{reason}</p>
      {cave && (
        <button
          type="button"
          onClick={() => cave.ask(refusalQuestion(reason))}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-gold/40 px-2.5 text-[0.76rem] text-gold hover:bg-gold/10"
        >
          <MessageCircle strokeWidth={1.5} className="h-3.5 w-3.5" />
          Ask Ember to fix this
          <EmberMark />
        </button>
      )}
    </div>
  );
}

/** What Ember is asked: the exact reason, and to fix the cause rather than get around the check. */
export function refusalQuestion(reason: string): string {
  return `Hearth stopped me with this: "${reason.trim()}" Find out what's causing it and fix it so I can go ahead. Don't get around the check; fix what it's waiting for, and show me the plan first.`;
}
