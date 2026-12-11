import { CHECK_ORDER, type CheckItem, type Finding, type SetupCheck } from "@dragon-control/core";
import { GapError } from "../admin/scope";
import type { FindingsEngine } from "../findings/engine";
import type { HostCheckResult } from "./checks";

/**
 * Check my setup (docs/design/INVESTIGATION.md): everything Hearth knows looked at again now,
 * plus this machine's own health when the owner lets Ember administer it. Read only, about a
 * minute at most. What could not be looked at is said, never counted as fine.
 */

const SHOWN_SEVERITIES = new Set(["critical", "high", "medium"]);

function fromFinding(f: Finding): CheckItem {
  return {
    area: "hearth",
    // "Needs fixing" is something not working now; a risk, upkeep, or a hunch is worth a look.
    status:
      f.severity === "critical" ||
      (f.kind === "problem" && (f.nature === "failure" || f.nature === "degraded"))
        ? "problem"
        : "attention",
    title: f.title,
    detail: f.summary,
    findingNumber: f.number,
    ...(f.evidence.length
      ? { evidence: f.evidence.slice(0, 4).map((e) => `${e.label}: ${e.value}`) }
      : {}),
  };
}

export async function checkMySetup(deps: {
  engine: FindingsEngine;
  host?: { checks(): Promise<HostCheckResult> };
  now?: () => Date;
}): Promise<SetupCheck> {
  const now = deps.now ?? (() => new Date());
  // Look again now: every analyzer, so the list is current, not from minutes ago.
  await deps.engine.tick({ only: deps.engine.analyzers.map((a) => a.id) });
  const open = await deps.engine.findings.list({ status: "active", hideSnoozed: true });
  const findings = open
    .filter(
      (f) => (f.kind === "problem" || f.kind === "suspected") && SHOWN_SEVERITIES.has(f.severity),
    )
    .map(fromFinding);

  let hostItems: CheckItem[] = [];
  let host: SetupCheck["host"];
  if (!deps.host) host = { looked: false, why: "This Hearth can't look at its own machine." };
  else {
    try {
      hostItems = (await deps.host.checks()).items;
      host = { looked: true };
    } catch (error) {
      host = {
        looked: false,
        why:
          error instanceof GapError
            ? error.message
            : "Looking at this machine failed; Hearth's own checks still ran.",
      };
      hostItems = [
        {
          area: "network",
          status: "unseen",
          title: "This server's own health wasn't checked",
          detail: `${host.why} Without it, Hearth can't see network card freezes, lost data, memory pressure, or the system log.`,
        },
      ];
    }
  }
  // A known problem found by both (a frozen card is a finding and a host check): shown once,
  // as the worse of the two.
  for (const f of findings) {
    const same = hostItems.find((h) => h.title === f.title);
    if (same && CHECK_ORDER[same.status] < CHECK_ORDER[f.status]) f.status = same.status;
  }
  const titles = new Set(findings.map((f) => f.title));
  const items = [...findings, ...hostItems.filter((i) => !titles.has(i.title))].sort(
    (a, b) => CHECK_ORDER[a.status] - CHECK_ORDER[b.status],
  );
  if (!findings.length)
    items.push({
      area: "hearth",
      status: "ok",
      title: "Your apps, containers, storage and backups look fine",
      detail: "Hearth looked at everything it watches again just now and found nothing wrong.",
    });
  const problems = items.filter((i) => i.status === "problem").length;
  const attention = items.filter((i) => i.status === "attention").length;
  const unseen = items.filter((i) => i.status === "unseen").length;
  const headline = problems
    ? `${problems === 1 ? "One thing needs" : `${problems} things need`} fixing.`
    : attention
      ? `Nothing is broken; ${attention === 1 ? "one thing is" : `${attention} things are`} worth a look.`
      : unseen
        ? "Everything Hearth could see is fine; some parts it couldn't look at."
        : "Everything looks good.";
  return { checkedAt: now().toISOString(), items, headline, host };
}
