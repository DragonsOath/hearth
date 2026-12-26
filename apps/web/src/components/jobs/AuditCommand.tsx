import { APPROVAL_EFFECTS, type AuditRecord, type PlainApproval } from "@dragon-control/core";
import { EffectLine, ShowCode } from "./PlainWords";

/**
 * A shell command of Ember's in the audit trail (Systems, Logs), in the same plain words its
 * approval used (12-25): what it did, Hearth's honest line about its effect, and what became of
 * it. The code is behind "Show the command", as everywhere else.
 */

const OUTCOME: Record<string, string> = {
  ran: "Ran without asking",
  "allowed by you": "You allowed it",
  declined: "Declined, so it didn't run",
  refused: "Refused by Hearth, so it didn't run",
};

/** The plain words kept with the record (records from before 12-25 have none). */
export function auditPlain(a: AuditRecord): PlainApproval | undefined {
  const p = a.detail?.plain as Partial<PlainApproval> | undefined;
  if (!p || !Array.isArray(p.what) || typeof p.effectLine !== "string") return undefined;
  if (!p.effect || !APPROVAL_EFFECTS.includes(p.effect)) return undefined;
  return {
    what: p.what.map(String),
    by: p.by === "ember" ? "ember" : "hearth",
    effect: p.effect,
    effectLine: p.effectLine,
    ...(typeof p.warning === "string" ? { warning: p.warning } : {}),
    ...(typeof p.why === "string" ? { why: p.why } : {}),
  };
}

export const isEmberCommand = (a: AuditRecord) => a.action === "ember-command";

/** One line for a short list: what it did and what became of it. */
export function commandSummary(a: AuditRecord): string {
  const plain = auditPlain(a);
  const outcome = OUTCOME[String(a.detail?.outcome ?? "")] ?? "";
  const what = plain ? plain.what.join(". ") : "A command from Ember";
  return outcome ? `${what}. ${outcome}.` : `${what}.`;
}

export function AuditCommand({ a, showCode }: { a: AuditRecord; showCode: boolean }) {
  const plain = auditPlain(a);
  const outcome = OUTCOME[String(a.detail?.outcome ?? "")];
  const command = typeof a.detail?.command === "string" ? a.detail.command : undefined;
  return (
    <div className="min-w-0 flex-1" data-testid="audit-command">
      <p className="text-[0.9rem] text-ink [overflow-wrap:anywhere]">
        {plain ? `${plain.what.join(". ")}.` : "A command from Ember."}
      </p>
      {plain && (
        <EffectLine effect={plain.effect} className="mt-0.5" small>
          {plain.effectLine}
        </EffectLine>
      )}
      <p className="mt-0.5 text-[0.78rem] text-faint">
        {outcome ? `${outcome}. ` : ""}
        {a.target}
      </p>
      {command !== undefined && <ShowCode code={command} open={showCode} />}
    </div>
  );
}
