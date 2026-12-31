import { describe, expect, it } from "vitest";
import {
  checkAutoRow,
  due,
  lineupSchedule,
  nextDueAt,
  withSchedule,
  type AutoRow,
} from "./auto-rows";

// The Schedule tab's two switches (12-30): fresh titles daily, weekly or monthly; new rows daily,
// weekly, every two weeks or monthly; kept on the rows themselves so the Forge agrees.

const DAY = 86_400_000;
const row = (id: string, extra: Partial<AutoRow> = {}): AutoRow => ({
  id,
  name: id,
  purpose: "",
  source: { template: "hidden-gems" },
  kinds: ["movie"],
  size: 20,
  pinned: false,
  categoryEvery: "weekly",
  contentEvery: "daily",
  ...extra,
});

describe("the lineup's schedule", () => {
  it("accepts monthly titles and daily new rows, and refuses anything else", () => {
    const ok = checkAutoRow({
      name: "A",
      source: { template: "hidden-gems" },
      contentEvery: "monthly",
      categoryEvery: "daily",
    });
    expect(ok).toMatchObject({ contentEvery: "monthly", categoryEvery: "daily" });
    const odd = checkAutoRow({
      name: "A",
      source: { template: "hidden-gems" },
      contentEvery: "hourly",
      categoryEvery: "yearly",
    });
    expect(odd).toMatchObject({ contentEvery: "daily", categoryEvery: "weekly" });
  });

  it("is due after a month for monthly titles and after a day for daily rows", () => {
    const at = "2026-12-01T13:00:00Z";
    const r = row("a", {
      contentEvery: "monthly",
      categoryEvery: "daily",
      contentAt: at,
      categoryAt: at,
    });
    const t0 = Date.parse(at);
    expect(due(r, "content", new Date(t0 + 20 * DAY))).toBe(false);
    expect(due(r, "content", new Date(t0 + 30 * DAY))).toBe(true);
    expect(due(r, "category", new Date(t0 + DAY))).toBe(true);
  });

  it("switches every row at once; a pinned row takes it too, and waits until it is unpinned", () => {
    const s = { rows: [row("a"), row("b", { pinned: true, categoryEvery: "never" })] };
    const next = withSchedule(s, { content: "weekly", category: "monthly" });
    // 12-31: a pinned row never changes while pinned, whatever its schedules say. It follows the
    // switches once unpinned, so a switch turned off is off for it too.
    expect(next.rows.map((r) => [r.contentEvery, r.categoryEvery])).toEqual([
      ["weekly", "monthly"],
      ["weekly", "monthly"],
    ]);
    expect(due(next.rows[1]!, "category", new Date("2030-01-01T00:00:00Z"))).toBe(false);
    expect(due(next.rows[1]!, "content", new Date("2030-01-01T00:00:00Z"))).toBe(false);
    expect(lineupSchedule(next)).toEqual({ content: "weekly", category: "monthly" });
    expect(lineupSchedule(withSchedule(next, { content: "never", category: "never" }))).toEqual({
      content: "never",
      category: "never",
    });
  });

  it("says when the next refresh of each kind is: the first 05:00 after a row is due", () => {
    const at = "2026-12-28T18:00:00Z";
    const s = {
      timezone: "UTC",
      rows: [row("a", { contentEvery: "weekly", contentAt: at, categoryEvery: "never" })],
    };
    const now = new Date(at);
    // Due half a day before the week is up (Jan 4, 06:00), so the morning after.
    expect(nextDueAt(s, "content", now, 5)).toBe("2027-01-05T05:00:00.000Z");
    expect(nextDueAt(s, "category", now, 5)).toBeUndefined();
    // Never refreshed: the next morning.
    const fresh = { timezone: "UTC", rows: [row("b")] };
    expect(nextDueAt(fresh, "content", now, 5)).toBe("2026-12-29T05:00:00.000Z");
  });
});
