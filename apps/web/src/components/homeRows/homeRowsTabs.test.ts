import { describe, expect, it } from "vitest";
import {
  firstOpenStep,
  nextStep,
  parseRowsTab,
  readGuide,
  rowsSections,
  rowsTab,
  stepNumbers,
} from "./homeRowsTabs";

// Home rows' tabs (12-30): one job per tab, the server picker and the section in one tab value,
// and a first-visit guide that numbers the steps.

describe("Home rows tabs", () => {
  it("opens on Your Home from a link that names only the server, and keeps both choices after", () => {
    expect(parseRowsTab(null)).toEqual({ section: "home", explicit: false });
    expect(parseRowsTab("plex-1")).toEqual({ server: "plex-1", section: "home", explicit: false });
    expect(parseRowsTab(rowsTab("plex-1", "merged"))).toEqual({
      server: "plex-1",
      section: "merged",
      explicit: true,
    });
    expect(parseRowsTab(rowsTab(undefined, "auto"))).toEqual({ section: "auto", explicit: true });
    // A server id with the separator in it still reads as that server.
    expect(parseRowsTab("odd~id")).toEqual({ server: "odd~id", section: "home", explicit: false });
  });

  it("never shows an empty tab, and keeps the setup order", () => {
    expect(rowsSections(true, true)).toEqual(["merged", "home", "auto", "schedule", "layouts"]);
    expect(rowsSections(false, false)).toEqual(["home", "auto", "layouts"]);
    // The guide shows every step, the schedule too.
    expect(rowsSections(false, false, true)).toEqual(["home", "auto", "schedule", "layouts"]);
  });

  it("numbers the guide's steps among the tabs shown, and goes to the next one", () => {
    const shown = rowsSections(true, false, true);
    expect(stepNumbers(shown)).toEqual({ merged: 1, home: 2, auto: 3, schedule: 4 });
    expect(stepNumbers(rowsSections(false, false, true))).toEqual({
      home: 1,
      auto: 2,
      schedule: 3,
    });
    expect(nextStep(shown, "merged")).toBe("home");
    expect(nextStep(shown, "schedule")).toBeUndefined();
    expect(firstOpenStep(shown, () => false)).toBe("merged");
    expect(firstOpenStep(shown, (s) => s === "merged" || s === "home")).toBe("auto");
    expect(firstOpenStep(shown, () => true)).toBe("home");
  });

  it("reads the stored guide forgivingly", () => {
    expect(readGuide(null)).toBeUndefined();
    expect(readGuide("not json")).toBeUndefined();
    expect(readGuide('{"on":true,"steps":{"merged":"skipped"}}')).toEqual({
      on: true,
      steps: { merged: "skipped" },
    });
  });
});
