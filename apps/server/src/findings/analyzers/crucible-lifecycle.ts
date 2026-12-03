import { DEFAULT_LIFECYCLE_SETTINGS } from "@dragon-control/core";
import { getSetting } from "../../store/settings";
import type { FindingDraft } from "../store";
import { MIN, plural, type Analyzer } from "./types";

const DAY = 24 * 60 * MIN;

/**
 * First-Watch Quality in Needs you and the bell (12-02). Shrinks on notice always show (that
 * notice is the owner's chance to keep a copy); upgrades and shrinks done show for three days when
 * "Tell me" is on, and a shrink that went wrong always shows. It reads; it changes nothing.
 */
export function lifecycleAnalyzer(): Analyzer {
  return {
    id: "crucible.lifecycle",
    source: "app",
    label: "The Crucible: First-Watch Quality",
    intervalMs: 30 * MIN,
    async run({ handle }) {
      const covered = (key: string) => key.startsWith("lifecycle:");
      const state = await getSetting(handle.db, "crucible_lifecycle");
      if (!state) return { status: "ok", drafts: [], covered };
      const settings = {
        ...DEFAULT_LIFECYCLE_SETTINGS,
        ...((await getSetting(handle.db, "crucible_lifecycle_settings")) ?? {}),
      };
      const drafts: FindingDraft[] = [];
      const notices = state.shrinks.filter((s) => s.stage === "notice");
      const byService = new Map<string, typeof notices>();
      for (const n of notices)
        byService.set(n.serviceId, [...(byService.get(n.serviceId) ?? []), n]);
      for (const [serviceId, items] of byService) {
        const one = items.length === 1 ? items[0] : undefined;
        const saves = items.reduce((n, i) => n + (i.from.sizeGB ?? 0) - (i.to.maxGB ?? 0), 0);
        drafts.push({
          key: `lifecycle:notice:${serviceId}`,
          kind: "observation",
          severity: "low",
          serviceId,
          title: one
            ? one.needsApproval
              ? `${one.title} has been watched: shrink it?`
              : `${one.title} shrinks soon: it's been watched`
            : items.some((i) => i.needsApproval)
              ? `${plural(items.length, "watched movie")} can shrink`
              : `${plural(items.length, "watched movie")} shrink soon`,
          summary: one
            ? (one.note ?? "")
            : `${items
                .slice(0, 3)
                .map((i) => i.title)
                .join(
                  "; ",
                )}${items.length > 3 ? `; and ${items.length - 3} more` : ""}${saves > 1 ? `. Saves about ${Math.round(saves)} GB` : ""}.`,
          why: "Premium storage is kept for movies nobody has watched yet. Once a movie's first watch is done, a smaller copy takes its place; you still have the movie.",
          nextSteps: [
            "Open the Crucible to keep any of them as they are (Protect), or shrink one now.",
          ],
          evidence: items.slice(0, 5).map((i) => ({
            label: i.title,
            value: i.note ?? "",
            at: i.updatedAt,
          })),
          resources: items.slice(0, 10).map((i) => ({ kind: "item" as const, name: i.title })),
          signature: items
            .map((i) => i.movieId)
            .sort()
            .join("|"),
        });
      }
      const cutoff = Date.now() - 3 * DAY;
      const recent = state.events.filter(
        (e) =>
          Date.parse(e.at) >= cutoff &&
          (e.kind === "upgraded"
            ? settings.notifyUpgrades
            : e.kind === "shrunk"
              ? settings.notify
              : true),
      );
      const byService2 = new Map<string, typeof recent>();
      for (const e of recent)
        byService2.set(e.serviceId, [...(byService2.get(e.serviceId) ?? []), e]);
      for (const [serviceId, items] of byService2) {
        const bad = items.some((e) => e.kind === "check-failed" || e.kind === "shrink-failed");
        const saved = items.reduce((n, e) => n + (e.savedGB ?? 0), 0);
        const one = items.length === 1 ? items[0] : undefined;
        drafts.push({
          key: `lifecycle:done:${serviceId}`,
          kind: "observation",
          severity: bad ? "medium" : "low",
          serviceId,
          title: one
            ? one.sentence
            : `First-Watch Quality: ${plural(items.length, "change")}${saved > 0 ? `, ${Math.round(saved)} GB reclaimed` : ""}`,
          summary: items
            .slice(0, 4)
            .map((e) => e.sentence)
            .join(" "),
          why: "Unwatched movies are kept at the quality they were wanted in; watched ones are kept smaller.",
          nextSteps: bad
            ? ["Open the Crucible to see what went wrong; nothing else was changed."]
            : ["Nothing to do. Turn these off in the Crucible's First-Watch Quality."],
          evidence: items.slice(0, 5).map((e) => ({ label: e.title, value: e.sentence, at: e.at })),
          resources: items.slice(0, 10).map((e) => ({ kind: "item" as const, name: e.title })),
          signature: items
            .map((e) => `${e.kind}:${e.movieId}:${e.at}`)
            .sort()
            .join("|"),
        });
      }
      return { status: "ok", drafts, covered };
    },
  };
}
