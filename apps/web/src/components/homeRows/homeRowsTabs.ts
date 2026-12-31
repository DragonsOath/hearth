import { useCallback, useEffect, useState, type RefCallback } from "react";

/**
 * Home rows' sections (12-30, the owner: "I'm tired of every time I open Home rows the first
 * thing I see is the merge rows section completely open"; "I would rather click than scroll").
 * One job per tab: the panel opens on the rows themselves, and merging, automatic rows, their
 * schedule and saved home screens are tabs of their own.
 */
export type RowsSection = "home" | "merged" | "auto" | "schedule" | "layouts";

// The setup path, in order (12-30, the owner: "like you're going through an easy installation
// guide"): merging comes first because it decides which libraries keep rows on Home at all.
const SECTIONS: RowsSection[] = ["merged", "home", "auto", "schedule", "layouts"];
const SEP = "~";

/**
 * The panel's one tab value holds both choices: which media server (as before, so links that
 * open Home rows on a server keep working) and which section, as `<server>~<section>`. A bare
 * server id, or nothing, opens Your Home.
 */
export function parseRowsTab(tab: string | null | undefined): {
  server?: string;
  section: RowsSection;
  /** A section was asked for (not just the default). */
  explicit: boolean;
} {
  if (!tab) return { section: "home", explicit: false };
  const at = tab.lastIndexOf(SEP);
  const tail = at >= 0 ? tab.slice(at + 1) : "";
  if (at >= 0 && (SECTIONS as string[]).includes(tail)) {
    const server = tab.slice(0, at);
    return { ...(server ? { server } : {}), section: tail as RowsSection, explicit: true };
  }
  return { server: tab, section: "home", explicit: false };
}

/** The tab value for a server and a section the owner picked (a plain server id is a link's). */
export function rowsTab(server: string | undefined, section: RowsSection): string {
  return `${server ?? ""}${SEP}${section}`;
}

/**
 * Tabs a Plex server shows, never an empty one: Merged rows only when two libraries of a kind
 * could merge, Schedule only once automatic rows are on.
 */
export function rowsSections(canMerge: boolean, autoOn: boolean, guided = false): RowsSection[] {
  return SECTIONS.filter(
    (s) => (s !== "merged" || canMerge) && (s !== "schedule" || autoOn || guided),
  );
}

/* ---------------------------------------------------------------------- */
/* The first-visit guide (12-30)                                           */
/* ---------------------------------------------------------------------- */

/** The guide's steps, in order; Saved screens is an extra, never a step. */
export const GUIDE_STEPS: RowsSection[] = ["merged", "home", "auto", "schedule"];
/** Steps a beginner may skip. */
export const OPTIONAL_STEPS: RowsSection[] = ["merged", "auto"];

export interface GuideState {
  /** The guide is running: numbered tabs, Next and Skip. */
  on: boolean;
  /** Steps the owner finished or skipped. */
  steps: Partial<Record<RowsSection, "done" | "skipped">>;
}

/** Each step's number among the tabs shown (1, 2, ...), none for extras. */
export function stepNumbers(shown: RowsSection[]): Partial<Record<RowsSection, number>> {
  const out: Partial<Record<RowsSection, number>> = {};
  let n = 0;
  for (const s of shown) if (GUIDE_STEPS.includes(s)) out[s] = ++n;
  return out;
}

/** The step after this one among the tabs shown, if any. */
export function nextStep(shown: RowsSection[], at: RowsSection): RowsSection | undefined {
  const steps = shown.filter((s) => GUIDE_STEPS.includes(s));
  const i = steps.indexOf(at);
  return i >= 0 ? steps[i + 1] : undefined;
}

/** Where the guide opens: the first step not done yet (Your Home once all are). */
export function firstOpenStep(
  shown: RowsSection[],
  done: (s: RowsSection) => boolean,
): RowsSection {
  return shown.find((s) => GUIDE_STEPS.includes(s) && !done(s)) ?? "home";
}

/** The guide's state for a server as stored (or nothing yet). */
export function readGuide(raw: string | null): GuideState | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as Partial<GuideState>;
    return { on: v.on === true, steps: v.steps && typeof v.steps === "object" ? v.steps : {} };
  } catch {
    return undefined;
  }
}

const guideKey = (serviceId: string) => `hearth.homeRows.guide.${serviceId}`;

/**
 * The guide for one server, kept in this browser. It starts only when nothing is set up yet (no
 * merged libraries, no automatic rows), decided once when the panel first reads Plex; anyone who
 * already uses Home rows opens on Your Home as before.
 */
export function useGuide(serviceId: string | undefined, nothingSetUp: boolean | undefined) {
  const [state, setState] = useState<{ id?: string; g?: GuideState }>({});
  let g = state.id === serviceId ? state.g : undefined;
  if (serviceId && state.id !== serviceId) {
    let stored: GuideState | undefined;
    try {
      stored = readGuide(localStorage.getItem(guideKey(serviceId)));
    } catch {
      stored = undefined;
    }
    g = stored;
    setState({ id: serviceId, ...(stored ? { g: stored } : {}) });
  }
  const save = useCallback(
    (next: GuideState) => {
      if (!serviceId) return;
      setState({ id: serviceId, g: next });
      try {
        localStorage.setItem(guideKey(serviceId), JSON.stringify(next));
      } catch {
        // Private window: the guide lasts until the page reloads.
      }
    },
    [serviceId],
  );
  // First visit: decided once, as soon as Plex and the automatic rows are read.
  if (serviceId && state.id === serviceId && !g && nothingSetUp !== undefined) {
    g = { on: nothingSetUp, steps: {} };
    save(g);
  }
  return {
    on: Boolean(g?.on),
    steps: g?.steps ?? {},
    mark: (s: RowsSection, how: "done" | "skipped") =>
      g && save({ ...g, steps: { ...g.steps, [s]: how } }),
    finish: () => save({ on: false, steps: g?.steps ?? {} }),
  };
}

/** How long the old section takes to fade before the new one comes in (exit faster than enter). */
export const SWAP_OUT_MS = 90;

/**
 * A quick cross-fade between sections: the shown section fades out (fast), then the new one
 * fades in (200ms, homeRows.css hr-swap). With reduced motion it changes at once.
 */
export function useSectionSwap<T extends string>(want: T): { shown: T; phase: "in" | "out" } {
  const [shown, setShown] = useState(want);
  // While the wanted section is not the one shown, the shown one is fading out; a timer always
  // brings the wanted one in, so a quick back-and-forth can never leave a stale section showing.
  useEffect(() => {
    if (want === shown) return;
    const reduce =
      typeof window !== "undefined" &&
      Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
    const t = setTimeout(() => setShown(want), reduce ? 0 : SWAP_OUT_MS);
    return () => clearTimeout(t);
  }, [want, shown]);
  return { shown, phase: want === shown ? "in" : "out" };
}

/** Below this width the panel is phone-sized: one row of short tabs, compact controls. */
export const NARROW_PX = 560;

/**
 * Whether the element is phone-narrow, measured as it resizes (a callback ref, so it works for an
 * element that appears after loading). Undefined until measured.
 */
export function useNarrow(): [RefCallback<HTMLElement>, boolean] {
  const [w, setW] = useState<number>();
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") return;
    setW(Math.round(el.getBoundingClientRect().width));
    const ro = new ResizeObserver(([e]) => setW(Math.round(e!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w !== undefined && w < NARROW_PX];
}
