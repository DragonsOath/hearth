import { describe, expect, it } from "vitest";
import type { AutoRow, AutoRowsView } from "@dragon-control/core";
import { lineupGroups, movedWithin, scheduleSummary } from "./AutoRows";

// 12-29: the lineup editor shows one ordered list per library, as Plex keeps each library's rows
// together on Home; the arrows move a row only within its library.

const row = (id: string, libs: string[]): AutoRow => ({
  id,
  name: id,
  purpose: "",
  source: { template: "hidden-gems" },
  kinds: ["movie"],
  size: 20,
  pinned: false,
  categoryEvery: "weekly",
  contentEvery: "daily",
  titles: Object.fromEntries(libs.map((l) => [l, [`${l}0`]])),
});

const view = (
  order?: Record<string, string[]>,
): Pick<AutoRowsView, "draft" | "libraries" | "home"> => ({
  draft: {
    rows: [
      row("ar-m1", ["1"]),
      row("ar-t1", ["2"]),
      row("ar-both", ["1", "2"]),
      row("ar-m2", ["1"]),
      row("ar-none", []),
    ],
    categoryCooldownDays: 28,
    titleCooldownDays: 30,
    timezone: "UTC",
    ...(order ? { order } : {}),
  },
  libraries: { "1": { name: "Films", kind: "movie" }, "2": { name: "TV Shows", kind: "show" } },
});

describe("the automated rows lineup, library by library", () => {
  it("lists each library's rows under its name, a row in two libraries in both", () => {
    const { groups, unplaced } = lineupGroups(view());
    expect(groups.map((g) => [g.name, g.rows.map((r) => r.id)])).toEqual([
      ["Films", ["ar-m1", "ar-both", "ar-m2"]],
      ["TV Shows", ["ar-t1", "ar-both"]],
    ]);
    expect(unplaced.map((r) => r.id)).toEqual(["ar-none"]);
  });

  it("follows each library's own saved order", () => {
    const { groups } = lineupGroups(
      view({ "1": ["ar-m2", "ar-m1", "ar-both"], "2": ["ar-both", "ar-t1"] }),
    );
    expect(groups.map((g) => g.rows.map((r) => r.id))).toEqual([
      ["ar-m2", "ar-m1", "ar-both"],
      ["ar-both", "ar-t1"],
    ]);
  });

  it("names a library by what it holds when Plex's name is not known", () => {
    const { groups } = lineupGroups({ ...view(), libraries: undefined });
    expect(groups.map((g) => g.name)).toEqual(["Library 1", "Library 2"]);
    const { groups: named } = lineupGroups({
      ...view(),
      libraries: { "2": { name: "", kind: "show" } },
    });
    expect(named[1]!.name).toBe("TV Shows");
  });

  it("moves a row up or down within its library only, and not past either end", () => {
    const [films, tv] = lineupGroups(view()).groups;
    expect(movedWithin(films!, "ar-both", -1)).toEqual(["ar-both", "ar-m1", "ar-m2"]);
    expect(movedWithin(films!, "ar-both", 1)).toEqual(["ar-m1", "ar-m2", "ar-both"]);
    expect(movedWithin(films!, "ar-m1", -1)).toBeUndefined();
    expect(movedWithin(films!, "ar-m2", 1)).toBeUndefined();
    // The same row in TV Shows moves there on its own.
    expect(movedWithin(tv!, "ar-both", -1)).toEqual(["ar-both", "ar-t1"]);
    expect(movedWithin(tv!, "ar-m1", -1)).toBeUndefined();
  });
});

// 12-31: a library's other rows on Home (Plex's own, the owner's) are locked rows in its list.
describe("locked rows in the lineup", () => {
  const home = {
    "1": [
      { id: "movie.recentlyadded.1", title: "Recently Added Movies", plex: true },
      { id: "custom.collection.1.9001", title: "Time Loop Movies", plex: false },
    ],
  };
  const entries = (v: Parameters<typeof lineupGroups>[0]) =>
    lineupGroups(v).groups.map((g) => g.entries.map((e) => e.id));

  it("lists Plex's rows above the lineup's until they are moved, each marked as locked", () => {
    const { groups } = lineupGroups({ ...view(), home });
    expect(groups[0]!.entries.map((e) => [e.id, Boolean(e.locked)])).toEqual([
      ["movie.recentlyadded.1", true],
      ["custom.collection.1.9001", true],
      ["ar-m1", false],
      ["ar-both", false],
      ["ar-m2", false],
    ]);
    expect(groups[0]!.entries[0]!.locked).toEqual(home["1"][0]);
    // The lineup's own rows are counted apart, and a library with no locked rows is as before.
    expect(groups[0]!.rows.map((r) => r.id)).toEqual(["ar-m1", "ar-both", "ar-m2"]);
    expect(groups[1]!.entries.map((e) => e.id)).toEqual(["ar-t1", "ar-both"]);
  });

  it("follows the saved order, and leaves out a locked row that is not on Home any more", () => {
    const order = {
      "1": ["ar-m1", "movie.recentlyadded.1", "ar-both", "movie.recentlyreleased.1", "ar-m2"],
    };
    expect(entries({ ...view(order), home })[0]).toEqual([
      "ar-m1",
      "movie.recentlyadded.1",
      "custom.collection.1.9001",
      "ar-both",
      "ar-m2",
    ]);
    // Plex's rows could not be read: only the lineup's rows show.
    expect(entries(view(order))[0]).toEqual(["ar-m1", "ar-both", "ar-m2"]);
  });

  it("moves a locked row, or a row past one, within the library and never past either end", () => {
    const films = lineupGroups({ ...view(), home }).groups[0]!;
    expect(movedWithin(films, "movie.recentlyadded.1", -1)).toBeUndefined();
    expect(movedWithin(films, "ar-m1", -1)).toEqual([
      "movie.recentlyadded.1",
      "ar-m1",
      "custom.collection.1.9001",
      "ar-both",
      "ar-m2",
    ]);
    expect(movedWithin(films, "custom.collection.1.9001", 1)).toEqual([
      "movie.recentlyadded.1",
      "ar-m1",
      "custom.collection.1.9001",
      "ar-both",
      "ar-m2",
    ]);
    expect(movedWithin(films, "ar-m2", 1)).toBeUndefined();
  });
});

describe("the schedule in words (12-30)", () => {
  it("says the same as the Schedule tab's switches, in the Forge and on the card", () => {
    expect(scheduleSummary({ content: "daily", category: "biweekly" })).toBe(
      "Titles refresh daily, rows change every two weeks.",
    );
    expect(scheduleSummary({ content: "never", category: "never" })).toBe(
      "Titles stay, rows stay.",
    );
  });
});
