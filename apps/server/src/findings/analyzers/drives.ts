import type { SmartReport } from "@dragon-control/core";
import type { FindingDraft } from "../store";
import { MIN, type Analyzer } from "./types";

/**
 * Drive Health's early warnings (Storage and Files > Drive Health): a drive whose verdict turned
 * Caution or Bad, or that runs hot, with its signs in plain words, a link straight to its card,
 * and a plain suggestion. Read through the admin helper's read-only reads; it changes nothing.
 * It also takes the half-hourly sample the history graphs and trends use.
 */

/** Where a drive's card opens: Storage and Files, Drive Health tab, that drive. */
export function driveLink(r: Pick<SmartReport, "driveKey" | "device">) {
  return `/?panels=${encodeURIComponent("tool:storage@drive-health")}&drive=${encodeURIComponent(r.driveKey ?? r.device)}`;
}

/** The drive as the owner knows it: its folders first, then its model. */
export function driveName(r: SmartReport) {
  const where = r.mounts?.length ? r.mounts.join(", ") : r.device;
  return r.model ? `${where} (${r.model})` : where;
}

export function drivesAnalyzer(read: () => Promise<SmartReport[] | undefined>): Analyzer {
  return {
    id: "storage.drives",
    source: "storage",
    label: "Drive health",
    intervalMs: 30 * MIN,
    async run({ now }) {
      let reports: SmartReport[] | undefined;
      try {
        reports = await read();
      } catch (error) {
        return {
          status: "unavailable",
          note: `Drive health could not be read: ${error instanceof Error ? error.message : String(error)}`,
          drafts: [],
          covered: () => false,
        };
      }
      if (!reports)
        return {
          status: "off",
          note: "Drive health needs Hearth's admin helper (Storage > Drive Health says how).",
          drafts: [],
          covered: () => false,
        };
      const at = now.toISOString();
      const drafts: FindingDraft[] = [];
      const seen = new Set<string>();
      for (const r of reports) {
        if (!r.driveKey || r.unavailable) continue;
        seen.add(r.driveKey);
        const name = driveName(r);
        const resources = [{ kind: "disk" as const, name, id: r.driveKey }];
        // The finding's drive (resources) links straight to its card; the words say where it is.
        const link = "Open its card in Storage > Drive Health for its signs, history and tests.";
        const bad = r.signs?.filter((s) => s.tone !== "good") ?? [];
        const evidence = [
          {
            label: "Verdict",
            value: r.verdict === "failing" ? "Bad" : r.verdict === "warning" ? "Caution" : "Good",
            at,
          },
          ...bad.slice(0, 4).map((s) => ({ label: s.label, value: s.words, at })),
          ...(r.temperatureC !== undefined
            ? [{ label: "Temperature", value: `${r.temperatureC} C`, at }]
            : []),
        ];
        if (r.verdict === "failing" || r.verdict === "warning") {
          const failing = r.verdict === "failing";
          drafts.push({
            key: `drive:${failing ? "bad" : "caution"}:${r.driveKey}`,
            kind: "problem",
            nature: "degraded",
            severity: failing ? "critical" : "high",
            title: `${name} is ${failing ? "failing" : "showing warning signs"}`,
            summary:
              r.reasons.join(" ") ||
              (failing
                ? "The drive's own figures say it is failing."
                : "The drive's own figures show warning signs."),
            why: failing
              ? "A drive in this state can stop working at any time, and what is on it may be lost."
              : "Signs like these often come before a drive fails. Some drives stay at a few bad spots for years; a growing number means it is wearing out.",
            nextSteps: failing
              ? [
                  "Back up what's on it now, then replace it.",
                  "Don't run a full surface test on it until it's backed up: the test works the drive hard.",
                  link,
                  "Ask Ember what's on it and to plan the backup.",
                ]
              : [
                  "Back up what's on it, then plan to replace it.",
                  "Run its quick self-test from its card to see if the drive finds more.",
                  link,
                  "Ask Ember to keep an eye on it.",
                ],
            evidence,
            resources,
            // The same signs at the same counts are the same condition (accepting it holds until
            // the count grows).
            signature: `${r.verdict}:${bad.map((s) => `${s.key}=${s.value}`).join(",")}`,
          });
        }
        if (r.hot) {
          const limit = r.rotational === false ? 70 : 50;
          drafts.push({
            key: `drive:hot:${r.driveKey}`,
            kind: "problem",
            nature: "degraded",
            severity: (r.temperatureC ?? 0) >= limit + 10 ? "high" : "medium",
            title: `${name} is running hot (${r.temperatureC} C)`,
            summary: `It is at ${r.temperatureC} C; ${r.rotational === false ? "SSDs" : "hard drives"} are happiest below ${limit} C.`,
            why: "Heat wears drives out faster and can make them slow down or fail early.",
            nextSteps: [
              "Give it more air: a fan on the enclosure, space around it, or a cooler spot.",
              "If several drives share an enclosure, check its fan is spinning.",
              link,
            ],
            evidence,
            resources,
            // Hot for two checks in a row (an hour), so a busy copy does not raise it.
            confirmAfter: 2,
          });
        }
      }
      // Not one drive could be read (smartctl missing, the helper refusing every read): say so,
      // instead of an "ok" with nothing in it.
      const awake = reports.filter((r) => !r.asleep);
      const unread = awake.filter((r) => r.unavailable);
      if (awake.length && unread.length === awake.length)
        return {
          status: "unavailable",
          note: `No drive's health could be read: ${unread[0]!.unavailable}`,
          drafts,
          covered: () => false,
        };
      return {
        status: unread.length ? "partial" : "ok",
        ...(unread.length
          ? { note: `${unread.length} of ${awake.length} drives could not be read.` }
          : {}),
        drafts,
        covered: (key) => {
          const m = /^drive:(?:bad|caution|hot):(.+)$/.exec(key);
          return Boolean(m && seen.has(m[1]!));
        },
      };
    },
  };
}
