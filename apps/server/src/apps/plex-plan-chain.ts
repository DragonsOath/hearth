import type { StepParams } from "@dragon-control/core";
import type { StepRun } from "../jobs/operations";

/**
 * Several steps of one plan on one Plex library (12-29: "Build your Plex Home rows", a reorder of
 * Movies then seven new rows). Every step is planned at once, so each holds the same picture of
 * the library's rows ("from"). Before this, the second step saw the first step's own change and
 * refused it as a change made in Plex since planning, and the rest of the plan never ran.
 *
 * The check stays as strict as before, only aimed at the right picture: a step whose library an
 * earlier step of the same plan changed must find the rows exactly as that step read them back
 * afterwards. Anything else (someone moved a row in Plex mid-plan) still stops it. A step that
 * failed and left the rows changed ends the chain: later steps on that library are not tried.
 *
 * Kept in memory only: a plan is never resumed after a restart, it is planned again.
 */

/** A library's rows as a step plans and checks them: each row's id and where it shows, in order. */
export const rowsSignature = (
  hubs: { id: string; recommended: boolean; home: boolean; shared: boolean }[],
) =>
  JSON.stringify(
    hubs.map(
      (h) => `${h.id}:${h.recommended ? "r" : "-"}${h.home ? "h" : "-"}${h.shared ? "s" : "-"}`,
    ),
  );

interface Link {
  /** The picture every step of the plan was planned from. */
  origin: string;
  /** The rows as the last step of this plan read them back; undefined: that step did not finish. */
  last?: string;
  /** New rows placed in this plan, by the row they were asked to go after ("" = first). */
  placed: Record<string, string>;
}

const MAX_LINKS = 200;

export class PlexPlanChain {
  private readonly links = new Map<string, Link>();

  private static key(step: StepRun, serviceId: string, library: string) {
    return step.job ? `${step.job.id}|${serviceId}|${library}` : undefined;
  }

  /**
   * The rows this step must find before it acts: the picture it was planned from or, when an
   * earlier step of the same plan changed this library, exactly what that step read back.
   * Undefined: an earlier step of this plan on this library did not finish.
   */
  expect(step: StepRun, serviceId: string, library: string, from: string): string | undefined {
    const key = PlexPlanChain.key(step, serviceId, library);
    const link = key ? this.links.get(key) : undefined;
    if (!link || link.origin !== from) return from;
    return link.last;
  }

  /** Whether an earlier step of this plan changed this library (for plainer messages). */
  chained(step: StepRun, serviceId: string, library: string): boolean {
    const key = PlexPlanChain.key(step, serviceId, library);
    return Boolean(key && this.links.has(key));
  }

  /**
   * After a step: what it read back becomes what the next step of the plan must find. A step that
   * did not finish and left the rows other than it found them ends the chain.
   */
  after(
    step: StepRun,
    serviceId: string,
    library: string,
    from: string,
    found: string,
    ok: boolean,
    now: string | undefined,
  ) {
    const key = PlexPlanChain.key(step, serviceId, library);
    if (!key) return;
    const link = this.links.get(key) ?? { origin: from, placed: {} };
    if (link.origin !== from) return;
    link.last = ok || now === found ? now : undefined;
    this.links.delete(key);
    this.links.set(key, link);
    while (this.links.size > MAX_LINKS) this.links.delete(this.links.keys().next().value!);
  }

  /**
   * Where a new row goes: after the row it names, or after the last row this plan already put
   * there (so rows given the same place keep the plan's order), when that row is still listed.
   */
  anchor(
    step: StepRun,
    serviceId: string,
    library: string,
    after: string,
    listed: string[],
  ): string {
    const key = PlexPlanChain.key(step, serviceId, library);
    const prev = key ? this.links.get(key)?.placed[after] : undefined;
    return prev && listed.includes(prev) ? prev : after;
  }

  /** A new row of this plan (planned from `from`) is in place after `after`. */
  placed(
    step: StepRun,
    serviceId: string,
    library: string,
    from: string,
    after: string,
    hubId: string,
  ) {
    const key = PlexPlanChain.key(step, serviceId, library);
    if (!key) return;
    const link = this.links.get(key) ?? { origin: from, last: from, placed: {} };
    if (link.origin !== from) return;
    link.placed[after] = hubId;
    this.links.set(key, link);
  }
}

/** One step of a plan, as the plan-time check sees it. */
export interface PlannedPlexStep {
  kind: string;
  serviceId: string;
  params?: StepParams;
  label?: string;
}

/**
 * Steps of one plan that cannot both be right on the same Plex library, found before the owner
 * approves (12-29). Each later step is checked against what the earlier ones leave, so these are
 * the cases where that picture is still wrong:
 * - two reorders of one library (one would undo the other): one set-rows step per library;
 * - a reorder after a new row in the same library (its list of rows misses the new one): the
 *   reorder goes first;
 * - the same row applied twice, or applied and undone, in one plan;
 * - a whole home screen switch with other row steps (it replaces every library's rows).
 * Returns what to change, in plain words, or nothing when the plan is fine.
 */
export function plexPlanConflict(steps: PlannedPlexStep[]): string | undefined {
  const seen = new Map<string, { n: number; op: string; label: string }[]>();
  const rows = new Map<string, number>();
  const plex = steps
    .map((s, i) => ({ s, n: i + 1, op: String(s.params?.op ?? "") }))
    .filter((x) => x.s.kind === "app-plex-control");
  const rowSteps = ["set-rows", "home-row-apply", "home-row-undo", "home-collection-row"];
  for (const { s, n, op } of plex) {
    if (op === "home-layout-apply" || op === "home-layout-undo") {
      const other = plex.find(
        (x) => x.n !== n && x.s.serviceId === s.serviceId && rowSteps.includes(x.op),
      );
      if (other)
        return `Step ${n} switches the whole Plex home screen, which replaces what step ${other.n} does to the rows. Put the switch in a plan of its own.`;
    }
    if (!rowSteps.includes(op)) continue;
    const library = String(s.params?.libraryId ?? "");
    if (!library) continue;
    const key = `${s.serviceId}|${library}`;
    const before = seen.get(key) ?? [];
    if (op === "set-rows" && s.params?.order) {
      const reorder = before.find((b) => b.op === "set-rows");
      if (reorder)
        return `Steps ${reorder.n} and ${n} both set the order of the same library's rows. Put that library's row changes in one set-rows step.`;
      const added = before.find((b) => b.op === "home-row-apply" || b.op === "home-collection-row");
      if (added)
        return `Step ${n} sets the order of a library's rows after step ${added.n} adds a row there, so its order misses the new row. Put the reorder (step ${n}) before the new rows.`;
    }
    if (op === "home-row-apply" || op === "home-row-undo") {
      const id = s.params?.rowId
        ? `id:${String(s.params.rowId)}`
        : `name:${String(s.params?.title ?? "").toLowerCase()}`;
      const k = `${key}|${id}`;
      const twice = rows.get(k);
      if (twice !== undefined)
        return `Steps ${twice} and ${n} both change the Home row “${String(s.params?.title ?? "")}”, and the second would undo the first. Keep one step per row in a plan.`;
      rows.set(k, n);
    }
    before.push({ n, op, label: s.label ?? "" });
    seen.set(key, before);
  }
  return undefined;
}

/**
 * New rows of one plan with the same name in the same library, after planning moved each to the
 * library whose rows show (home-rows.ts toHomeLibrary, 12-30): Ember asked for "Family Movie
 * Night" in Movies and in New Releases, merged into Movies, so both are now Movies' row. They
 * become one step with the titles of both, in order, each once (up to a row's 100). Returns, per
 * row, the step that stays (its index and its params to plan again) and the steps it takes in.
 * Only rows a merge brought together; rows that differ in kind (hand-picked and filters) are left
 * for plexPlanConflict to name.
 */
export function sameRowSteps(
  steps: PlannedPlexStep[],
): { keep: number; drop: number[]; params: StepParams }[] {
  const groups = new Map<string, number[]>();
  steps.forEach((s, i) => {
    const p = s.params;
    if (s.kind !== "app-plex-control" || p?.op !== "home-row-apply") return;
    if (!p.row || p.rowId || p.addTitle || !p.libraryId) return;
    const key = `${s.serviceId}|${String(p.libraryId)}|${String(p.title ?? "")
      .trim()
      .toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const out: { keep: number; drop: number[]; params: StepParams }[] = [];
  for (const [keep, ...drop] of groups.values()) {
    if (keep === undefined || !drop.length) continue;
    // Only where a merge brought them together: two rows of one name asked for in one library
    // are still the owner's to sort out (plexPlanConflict says so).
    if (![keep, ...drop].some((i) => steps[i]!.params!.mergedFrom)) continue;
    const rows = [keep, ...drop].map((i) => {
      try {
        return JSON.parse(String(steps[i]!.params!.row)) as { rules?: { titles?: string[] } };
      } catch {
        return undefined;
      }
    });
    if (rows.some((r) => !r)) continue;
    const picked = rows.map((r) => Boolean(r!.rules?.titles?.length));
    if (picked.some((x) => x !== picked[0])) continue;
    const titles = picked[0]
      ? [...new Set(rows.flatMap((r) => r!.rules!.titles!))].slice(0, 100)
      : undefined;
    const mergedFrom = [
      ...new Set(
        [keep, ...drop].flatMap((i) =>
          String(steps[i]!.params!.mergedFrom ?? "")
            .split(",")
            .filter(Boolean),
        ),
      ),
    ].filter((id) => id !== String(steps[keep]!.params!.libraryId));
    out.push({
      keep,
      drop,
      params: {
        op: "home-row-apply",
        row: JSON.stringify(titles ? { ...rows[0], rules: { titles } } : rows[0]),
        ...(mergedFrom.length ? { mergedFrom: mergedFrom.join(",") } : {}),
      },
    });
  }
  return out;
}
