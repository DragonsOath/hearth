import { describe, expect, it } from "vitest";
import type { TodoItem } from "@dragon-control/core";
import {
  NO_FILTERS,
  TODO_PAGE,
  extraFilters,
  inView,
  matches,
  nextPage,
  rowActions,
  rowsFor,
  tabsFor,
  viewCounts,
  viewFromParam,
  viewOf,
  whenOf,
} from "./todoViews";

// The To-do page's views: every item in exactly one, counted on its tab, a page at a time.

let n = 0;
const item = (o: Partial<TodoItem> = {}): TodoItem => {
  n += 1;
  return {
    id: `t-${n}`,
    number: n,
    category: "task",
    title: `Item ${n}`,
    description: "",
    priority: "medium",
    status: "open",
    services: [],
    evidence: [],
    jobs: [],
    source: "you",
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
    savedAt: "2026-12-20T10:00:00.000Z",
    ...o,
  };
};

describe("the To-do views", () => {
  it("puts every item in exactly one view", () => {
    expect(viewOf(item({ status: "open" }))).toBe("now");
    // A plan waiting for the owner's approval is theirs to deal with.
    expect(viewOf(item({ status: "waiting-approval" }))).toBe("now");
    expect(viewOf(item({ status: "investigating" }))).toBe("ember");
    expect(viewOf(item({ status: "deferred" }))).toBe("later");
    expect(viewOf(item({ status: "resolved" }))).toBe("done");
    expect(viewOf(item({ status: "dismissed" }))).toBe("dismissed");
    expect(viewOf(item({ status: "suggested", savedAt: undefined }))).toBe("noticed");
    // A suggestion the owner ignored was never on the list: it shows nowhere.
    expect(viewOf(item({ status: "dismissed", savedAt: undefined }))).toBeNull();
  });

  it("All holds everything saved, and never the suggestions", () => {
    expect(inView(item({ status: "resolved" }), "all")).toBe(true);
    expect(inView(item({ status: "deferred" }), "all")).toBe(true);
    expect(inView(item({ status: "suggested", savedAt: undefined }), "all")).toBe(false);
    expect(inView(item({ status: "dismissed", savedAt: undefined }), "all")).toBe(false);
  });

  it("opens Now by default, and still reads the addresses from before the tabs", () => {
    expect(viewFromParam(null)).toBe("now");
    expect(viewFromParam("later")).toBe("later");
    expect(viewFromParam("active")).toBe("now");
    expect(viewFromParam("deferred")).toBe("later");
    expect(viewFromParam("resolved")).toBe("done");
    expect(viewFromParam("dismissed")).toBe("dismissed");
    expect(viewFromParam("nonsense")).toBe("now");
  });

  it("counts each tab with the filters on, so a tab never promises rows it will not show", () => {
    const items = [
      item({ category: "issue", priority: "high", services: ["plex"] }),
      item({ category: "task" }),
      item({ category: "issue", status: "deferred" }),
      item({ category: "idea", status: "resolved", projectId: "p-1" }),
      item({ category: "issue", status: "suggested", savedAt: undefined }),
      item({ status: "investigating" }),
    ];
    expect(viewCounts(items, NO_FILTERS)).toEqual({
      now: 2,
      ember: 1,
      later: 1,
      noticed: 1,
      done: 1,
      dismissed: 0,
      all: 5,
    });
    const issues = viewCounts(items, { ...NO_FILTERS, category: "issue" });
    expect(issues.now).toBe(1);
    expect(issues.later).toBe(1);
    expect(issues.noticed).toBe(1);
    expect(issues.done).toBe(0);
    expect(viewCounts(items, { ...NO_FILTERS, system: "plex" }).all).toBe(1);
    expect(viewCounts(items, { ...NO_FILTERS, project: "p-1" }).done).toBe(1);
  });

  it("shows the everyday tabs, the quiet ones only when they hold something, and the open one", () => {
    const none = viewCounts([], NO_FILTERS);
    expect(tabsFor(none, "now")).toEqual(["now", "later", "done"]);
    const some = viewCounts(
      [item({ status: "investigating" }), item({ status: "suggested", savedAt: undefined })],
      NO_FILTERS,
    );
    expect(tabsFor(some, "now")).toEqual(["now", "ember", "later", "noticed", "done"]);
    // Dismissed and Everything are one step away under Filters; open, each shows as a tab.
    const dismissed = viewCounts([item({ status: "dismissed" })], NO_FILTERS);
    expect(tabsFor(dismissed, "now")).not.toContain("dismissed");
    expect(tabsFor(dismissed, "dismissed")).toEqual(["now", "later", "done", "dismissed"]);
    expect(tabsFor(none, "all")).toEqual(["now", "later", "done", "all"]);
  });

  it("a filter can be left out, to count its own choices", () => {
    const t = item({ category: "idea", priority: "low" });
    const f = { ...NO_FILTERS, category: "issue" as const, priority: "low" as const };
    expect(matches(t, f)).toBe(false);
    expect(matches(t, f, "category")).toBe(true);
    expect(extraFilters(f)).toBe(1);
    expect(extraFilters(NO_FILTERS)).toBe(0);
  });

  it("orders Now by what waits for an approval, then priority, then the latest change", () => {
    const low = item({ priority: "low" });
    const high = item({ priority: "high", updatedAt: "2026-12-21T10:00:00.000Z" });
    const newerHigh = item({ priority: "high", updatedAt: "2026-12-22T10:00:00.000Z" });
    const waiting = item({ priority: "low", status: "waiting-approval" });
    const rows = rowsFor([low, high, newerHigh, waiting], "now", NO_FILTERS);
    expect(rows.map((t) => t.id)).toEqual([waiting.id, newerHigh.id, high.id, low.id]);
  });

  it("leads a view with what was just added, so a new item is never on a later page", () => {
    const high = item({ priority: "high" });
    const waiting = item({ status: "waiting-approval" });
    const added = item({ priority: "low" });
    expect(rowsFor([high, waiting, added], "now", NO_FILTERS).at(-1)!.id).toBe(added.id);
    expect(rowsFor([high, waiting, added], "now", NO_FILTERS, [added.id])[0]!.id).toBe(added.id);
  });

  it("orders Done newest first, whatever the priority", () => {
    const old = item({
      status: "resolved",
      priority: "high",
      resolvedAt: "2026-12-01T10:00:00.000Z",
    });
    const fresh = item({
      status: "resolved",
      priority: "low",
      resolvedAt: "2026-12-24T10:00:00.000Z",
    });
    expect(rowsFor([old, fresh], "done", NO_FILTERS).map((t) => t.id)).toEqual([fresh.id, old.id]);
    expect(whenOf(fresh)).toEqual({ at: "2026-12-24T10:00:00.000Z", word: "Done" });
    expect(whenOf(item()).word).toBe("Added");
    expect(whenOf(item({ status: "suggested", savedAt: undefined })).word).toBe("Noticed");
  });

  it("shows a page at a time, and offers only what is left", () => {
    expect(TODO_PAGE).toBe(10);
    expect(nextPage(24, 10)).toBe(10);
    expect(nextPage(24, 20)).toBe(4);
    expect(nextPage(8, 10)).toBe(0);
  });

  it("offers each row the actions its own state allows", () => {
    expect(rowActions("open")).toEqual({ tick: "done", work: true, later: true, dismiss: true });
    expect(rowActions("waiting-approval").tick).toBe("done");
    // Already saved for later: it can come back to Now instead.
    expect(rowActions("deferred")).toEqual({
      tick: "done",
      work: true,
      bring: true,
      dismiss: true,
    });
    // Finished: only unticking it, nothing that would start work on it.
    expect(rowActions("resolved")).toEqual({ tick: "reopen" });
    expect(rowActions("dismissed")).toEqual({ bring: true });
    expect(rowActions("suggested")).toEqual({ suggestion: true });
  });
});
