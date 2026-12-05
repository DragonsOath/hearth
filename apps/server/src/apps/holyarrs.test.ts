import { describe, expect, it } from "vitest";
import { AppKeyError, AppUnreachableError, type Fetch } from "./http";
import { fakeHolyArrs } from "./fake-holyarrs";
import { holyarrsDashboard, readHolyArrs } from "./holyarrs";

/** HolyArrs' panel and health read, against a stand-in that answers like HolyArrs 1.3.26. */

const BASE = "http://10.0.0.9:6262";
const KEY = "e2e-holyarrs-key";

describe("the HolyArrs panel", () => {
  it("shows who is waiting, what is downloading, problems, this week and the disks", async () => {
    const d = await holyarrsDashboard(fakeHolyArrs().fetch, BASE, KEY);
    expect(d.version).toBe("1.3.26");
    expect(d.totals).toEqual({ waiting: 2, working: 1, failing: 0, downloading: 1 });
    // Oldest request first; approved ones are not waiting.
    expect(d.waiting.map((a) => [a.title, a.by, a.what])).toEqual([
      ["Arrival", "Alex", undefined],
      ["Severance", "Sam", "Season 2"],
    ]);
    // Finished downloads leave the list; progress comes as 0 to 1.
    expect(d.downloads).toEqual([
      expect.objectContaining({
        title: "Dune: Part Two (2024)",
        phase: "downloading",
        progressPct: 64,
        etaS: 1260,
      }),
    ]);
    // Only checks that are not fine, and only Sources or Downloaders that do not work.
    expect(d.parts.filter((p) => !p.ok)).toEqual([
      { kind: "source", name: "Indexer B", ok: false, state: "Paused" },
    ]);
    // The next 7 days only: the cinema release 20 days out is left off.
    expect(d.upcoming.map((u) => u.title)).toEqual(["Ghosts", "Wicked: For Good (2025)"]);
    expect(d.upcoming[0]!.episode).toEqual({ season: 5, episode: 9, name: "The Return" });
    expect(d.disks[1]).toEqual({ path: "/tv", label: "TV", freeBytes: 6e11, totalBytes: 8e12 });
  });

  it("covers everything else HolyArrs watches", async () => {
    const d = await holyarrsDashboard(fakeHolyArrs().fetch, BASE, KEY);
    expect(d.update).toEqual({
      latest: "1.3.27",
      link: "https://github.com/HolyArrs/HolyArrs/releases",
    });
    expect(d.library.map((l) => [l.kind, l.titles, l.missing])).toEqual([
      ["movie", 412, 14],
      ["show", 61, 130],
    ]);
    // New seasons and arrivals together, newest first.
    expect(d.arrived.map((a) => a.title)).toEqual(["Ghosts", "Conclave (2024)"]);
    expect(d.decisions).toEqual({
      count: 1,
      items: [{ title: "Nosferatu (2024)", why: "Ran out of releases to try" }],
    });
    expect(d.held.items[0]).toMatchObject({
      title: "The Brutalist",
      release: "The.Brutalist.2024.1080p.WEB",
    });
    // Only open reports.
    expect(d.reports).toMatchObject({
      count: 1,
      items: [{ title: "Conclave", what: "No sound", by: "Alex" }],
    });
    expect(d.subtitles).toEqual({ missing: 4, titles: 2 });
    expect(d.activity[0]!.text).toBe("Imported Conclave (2024) in HD");
    expect(d.mediaServers).toEqual([{ name: "Plex", kind: "plex", ok: true }]);
    expect(d.jobs).toEqual([
      { label: "Refresh titles", running: true, progressPct: 40, note: "164/410" },
    ]);
    // A stage that keeps retrying is a problem; the Source is listed with the others, not twice.
    expect(d.problems.map((p) => p.subject)).toEqual(["TV disk", "Part Subtitles"]);
  });

  it("reports problems and the paused Source to Diagnostics", async () => {
    const r = await readHolyArrs(BASE, KEY, fakeHolyArrs().fetch);
    expect(r.status).toBe("attention");
    expect(r.issues.map((i) => i.text)).toEqual([
      "TV disk: Less than 10% free",
      "Part Subtitles: Subtitle site answered 429",
      "1 download needs a decision.",
      "1 problem report still open.",
      "Source Indexer B: Paused.",
    ]);
    expect(r.facts[0]).toEqual({ label: "Waiting for approval", value: "2" });
  });

  it("says plainly when the key is wrong or lacks the read scope", async () => {
    await expect(holyarrsDashboard(fakeHolyArrs().fetch, BASE, "wrong")).rejects.toBeInstanceOf(
      AppKeyError,
    );
    const scoped: Fetch = async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: "scope" }),
    });
    await expect(holyarrsDashboard(scoped, BASE, KEY)).rejects.toThrow(/read scope/);
  });

  it("still draws when only the health feed answers", async () => {
    const real = fakeHolyArrs().fetch;
    const only: Fetch = async (url, init) =>
      new URL(url).pathname === "/api/v1/health"
        ? real(url, init)
        : { ok: false, status: 500, json: async () => ({}) };
    const d = await holyarrsDashboard(only, BASE, KEY);
    expect(d.version).toBe("1.3.26");
    expect(d.waiting).toEqual([]);
    expect(d.downloads).toEqual([]);
  });

  it("says HolyArrs is unreachable when it does not answer", async () => {
    const down: Fetch = async () => {
      throw new Error("connect ECONNREFUSED");
    };
    await expect(holyarrsDashboard(down, BASE, KEY)).rejects.toBeInstanceOf(AppUnreachableError);
  });
});
