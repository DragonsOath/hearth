import type { TodoCategory, TodoItem, TodoPriority, TodoStatus } from "@dragon-control/core";

/**
 * The To-do page's reading order (the owner, 12-25: "too much on screen, too much scrolling"):
 * every item sits in exactly one view, each view is one click away with its count, and a view
 * shows a few rows at a time. Kept apart from the page so the rules can be tested on their own.
 */

/** Rows shown at first, and added by each "Show 10 more". */
export const TODO_PAGE = 10;

export const TODO_VIEWS = ["now", "ember", "later", "noticed", "done", "dismissed", "all"] as const;
export type TodoView = (typeof TODO_VIEWS)[number];

/** Views that only show in the row of tabs while they hold something. */
const QUIET_VIEWS: readonly TodoView[] = ["ember", "noticed"];
/** Rarely wanted, so one step away (under Filters) instead of in the row of tabs. */
export const TUCKED_VIEWS: readonly TodoView[] = ["dismissed", "all"];

/** The tabs to show: the everyday views, the quiet ones that hold something, and the open one. */
export function tabsFor(counts: Record<TodoView, number>, open: TodoView): TodoView[] {
  return TODO_VIEWS.filter(
    (v) => v === open || (!TUCKED_VIEWS.includes(v) && (!QUIET_VIEWS.includes(v) || counts[v] > 0)),
  );
}

/** Addresses saved before the views were tabs (view=resolved) still open the same list. */
const OLD_VIEW: Record<string, TodoView> = { active: "now", deferred: "later", resolved: "done" };

export function viewFromParam(value: string | null): TodoView {
  if (!value) return "now";
  if ((TODO_VIEWS as readonly string[]).includes(value)) return value as TodoView;
  return OLD_VIEW[value] ?? "now";
}

/**
 * Which view an item belongs to. "Now" is what waits on the owner (open, or a plan waiting for
 * their approval); what the AI is working on has its own view, so it is not read as theirs to do.
 */
export function viewOf(t: Pick<TodoItem, "status" | "savedAt">): Exclude<TodoView, "all"> | null {
  if (t.status === "suggested") return "noticed";
  if (!t.savedAt) return null;
  switch (t.status) {
    case "open":
    case "waiting-approval":
      return "now";
    case "investigating":
      return "ember";
    case "deferred":
      return "later";
    case "resolved":
      return "done";
    case "dismissed":
      return "dismissed";
  }
}

export function inView(t: Pick<TodoItem, "status" | "savedAt">, view: TodoView): boolean {
  const own = viewOf(t);
  if (view === "all") return own !== null && own !== "noticed";
  return own === view;
}

export interface TodoFilters {
  category: TodoCategory | "all";
  priority: TodoPriority | "";
  project: string;
  system: string;
}

export const NO_FILTERS: TodoFilters = { category: "all", priority: "", project: "", system: "" };

/** Whether an item passes the filters; `skip` leaves one out, to count that filter's own choices. */
export function matches(
  t: Pick<TodoItem, "category" | "priority" | "projectId" | "services">,
  f: TodoFilters,
  skip?: keyof TodoFilters,
): boolean {
  return (
    (skip === "category" || f.category === "all" || t.category === f.category) &&
    (skip === "priority" || !f.priority || t.priority === f.priority) &&
    (skip === "project" || !f.project || t.projectId === f.project) &&
    (skip === "system" || !f.system || t.services.includes(f.system))
  );
}

/** How many filters besides the kind are on (the number on the Filters button). */
export function extraFilters(f: TodoFilters): number {
  return [f.priority, f.project, f.system].filter(Boolean).length;
}

/** The count on each tab, with the filters applied, so a tab never promises rows it will not show. */
export function viewCounts(items: TodoItem[], f: TodoFilters): Record<TodoView, number> {
  const counts = Object.fromEntries(TODO_VIEWS.map((v) => [v, 0])) as Record<TodoView, number>;
  for (const t of items) {
    if (!matches(t, f)) continue;
    const own = viewOf(t);
    if (!own) continue;
    counts[own] += 1;
    if (own !== "noticed") counts.all += 1;
  }
  return counts;
}

const RANK: Record<TodoPriority, number> = { high: 0, medium: 1, low: 2 };

/** When the thing the view is about happened: added, finished, noticed. */
export function whenOf(t: TodoItem): { at: string; word: string } {
  if (t.status === "suggested") return { at: t.createdAt, word: "Noticed" };
  if (t.status === "resolved") return { at: t.resolvedAt ?? t.updatedAt, word: "Done" };
  if (t.status === "dismissed") return { at: t.updatedAt, word: "Dismissed" };
  return { at: t.savedAt ?? t.createdAt, word: "Added" };
}

/**
 * The rows of a view, in reading order. What waits for an approval leads Now; finished and
 * dismissed items read newest first (the one just ticked off is on top); the rest by priority.
 * `fresh` are items added on this visit: they lead their view, so a new one is never out of
 * sight on a later page.
 */
export function rowsFor(
  items: TodoItem[],
  view: TodoView,
  f: TodoFilters,
  fresh: readonly string[] = [],
): TodoItem[] {
  const rows = items.filter((t) => inView(t, view) && matches(t, f));
  const recent = (a: TodoItem, b: TodoItem) => whenOf(b).at.localeCompare(whenOf(a).at);
  if (view === "done" || view === "dismissed" || view === "noticed") return rows.sort(recent);
  const lead = (t: TodoItem) =>
    fresh.includes(t.id) ? 0 : t.status === "waiting-approval" ? 1 : 2;
  return rows.sort(
    (a, b) =>
      lead(a) - lead(b) ||
      RANK[a.priority] - RANK[b.priority] ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
}

/** What the "show more" button offers next: never more than a page, never more than is left. */
export function nextPage(total: number, shown: number): number {
  return Math.max(0, Math.min(TODO_PAGE, total - shown));
}

/** Where a quick action on a row can send an item. */
export type QuickStatus = "resolved" | "deferred" | "dismissed" | "open";

export interface RowActions {
  /** The tick: "done" marks it resolved, "reopen" unticks a resolved one. */
  tick?: "done" | "reopen";
  /** Hand it to the AI (not for finished items). */
  work?: boolean;
  /** Save it for later. */
  later?: boolean;
  /** Bring a deferred or dismissed item back to Now. */
  bring?: boolean;
  dismiss?: boolean;
  /** A suggestion: Add, Later, Ignore. */
  suggestion?: boolean;
}

/** The quick actions a row offers, from the item's own state (so "All" gets each one right). */
export function rowActions(status: TodoStatus): RowActions {
  switch (status) {
    case "suggested":
      return { suggestion: true };
    case "open":
    case "investigating":
    case "waiting-approval":
      return { tick: "done", work: true, later: true, dismiss: true };
    case "deferred":
      return { tick: "done", work: true, bring: true, dismiss: true };
    case "resolved":
      return { tick: "reopen" };
    case "dismissed":
      return { bring: true };
  }
}
