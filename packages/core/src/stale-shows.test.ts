import { describe, expect, it } from "vitest";
import {
  STALE_SHOWS,
  lowDrives,
  lowSpaceTrigger,
  seasonList,
  staleActionDetail,
  staleReclaim,
  staleSettings,
  staleShow,
  type StaleFacts,
  type StalePlay,
} from "./stale-shows";

// Season following, part 3 (docs/design/SEASON_FOLLOWING.md): which shows are stale, each way a
// show is NOT stale, what the sheet suggests, and when low space opens a review.

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 29);
const GB = 1024 ** 3;

const settings = { neverStartedDays: 90, droppedDays: 90, graceDays: 30 };
/** A requested show with two seasons on disk, added 200 days ago, that nobody has played. */
const facts = (over: Partial<StaleFacts> = {}): StaleFacts => ({
  now: NOW,
  settings,
  addedAt: NOW - 200 * DAY,
  requested: true,
  requestedAt: NOW - 200 * DAY,
  bytes: 30 * GB,
  seasons: [
    { number: 1, bytes: 18 * GB },
    { number: 2, bytes: 12 * GB },
  ],
  kept: false,
  downloading: false,
  seasonCard: false,
  plays: [],
  ...over,
});
const play = (over: Partial<StalePlay> = {}): StalePlay => ({
  account: "plex-1\u0000101",
  season: 1,
  state: "stopped",
  lastPlayedAt: NOW - 120 * DAY,
  episodes: [1, 2, 3],
  ...over,
});

describe("a show nobody started", () => {
  it("is stale when it was asked for and nobody played any of it for 90 days", () => {
    expect(staleShow(facts())).toMatchObject({
      stale: true,
      reason: "never-started",
      action: "whole",
      accounts: 0,
      episodesWatched: 0,
      // Nobody reached any season: it is the whole show that goes, not "some seasons".
      unreached: [],
      unreachedBytes: 0,
    });
  });

  it("is not stale before the days are up", () => {
    expect(
      staleShow(facts({ addedAt: NOW - 60 * DAY, requestedAt: NOW - 60 * DAY })),
    ).toMatchObject({ stale: false, why: "too-soon" });
    // The owner's own number of days decides.
    expect(
      staleShow(
        facts({
          addedAt: NOW - 60 * DAY,
          requestedAt: NOW - 60 * DAY,
          settings: { ...settings, neverStartedDays: 45 },
        }),
      ),
    ).toMatchObject({ stale: true, reason: "never-started" });
  });

  it("is not stale when nobody asked for it: the owner added it by hand", () => {
    expect(staleShow(facts({ requested: false, requestedAt: undefined }))).toMatchObject({
      stale: false,
      why: "not-requested",
    });
  });
});

describe("a show everyone dropped", () => {
  it("is stale when the last play by anyone is 90 days back and nobody finished the latest season", () => {
    const v = staleShow(facts({ plays: [play()] }));
    expect(v).toMatchObject({
      stale: true,
      reason: "dropped",
      // Somebody watched some of it: only the seasons nobody reached go by default.
      action: "seasons",
      accounts: 1,
      episodesWatched: 3,
      unreached: [2],
      unreachedBytes: 12 * GB,
      lastPlayedAt: NOW - 120 * DAY,
    });
  });

  it("counts accounts and episodes across servers, never twice", () => {
    const v = staleShow(
      facts({
        plays: [
          play({ episodes: [1, 2] }),
          play({ account: "jf-1\u0000u7", episodes: [2, 3, 4], lastPlayedAt: NOW - 100 * DAY }),
          play({ account: "jf-1\u0000u7", season: 2, episodes: [1], lastPlayedAt: NOW - 95 * DAY }),
        ],
      }),
    );
    expect(v).toMatchObject({
      stale: true,
      accounts: 2,
      episodesWatched: 5,
      unreached: [],
      lastPlayedAt: NOW - 95 * DAY,
    });
    // Every season on disk was started by someone: the whole show is the suggestion.
    expect(v.action).toBe("whole");
  });

  it("goes for a show nobody asked for too: somebody started it, and everyone stopped", () => {
    expect(staleShow(facts({ requested: false, plays: [play()] }))).toMatchObject({
      stale: true,
      reason: "dropped",
    });
  });

  it("leaves the specials out of the seasons nobody reached", () => {
    const v = staleShow(
      facts({
        seasons: [
          { number: 0, bytes: 2 * GB },
          { number: 1, bytes: 18 * GB },
          { number: 2, bytes: 12 * GB },
        ],
        plays: [play()],
      }),
    );
    expect(v.unreached).toEqual([2]);
    expect(v.unreachedBytes).toBe(12 * GB);
  });
});

describe("what is never stale", () => {
  it("anyone partway through it, the owner's own account included", () => {
    expect(
      staleShow(facts({ plays: [play({ state: "watching", lastPlayedAt: NOW - 10 * DAY })] })),
    ).toMatchObject({ stale: false, why: "watching" });
    // One account watching keeps it, however long ago everyone else stopped.
    expect(
      staleShow(
        facts({
          plays: [
            play({ lastPlayedAt: NOW - 300 * DAY }),
            play({ account: "plex-1\u00001", state: "watching", lastPlayedAt: NOW - 2 * DAY }),
          ],
        }),
      ),
    ).toMatchObject({ stale: false, why: "watching" });
  });

  it("a play by anyone inside the dropped days", () => {
    expect(staleShow(facts({ plays: [play({ lastPlayedAt: NOW - 80 * DAY })] }))).toMatchObject({
      stale: false,
      why: "recent-play",
    });
    expect(
      staleShow(
        facts({
          plays: [play({ lastPlayedAt: NOW - 80 * DAY })],
          settings: { ...settings, droppedDays: 60 },
        }),
      ),
    ).toMatchObject({ stale: true, reason: "dropped" });
  });

  it("somebody who finished the latest season the library has", () => {
    expect(
      staleShow(
        facts({
          plays: [
            play({ season: 2, state: "following", lastPlayedAt: NOW - 200 * DAY, episodes: [1] }),
          ],
        }),
      ),
    ).toMatchObject({ stale: false, why: "finished-latest" });
    // Finishing an earlier season is not finishing the latest one.
    expect(
      staleShow(facts({ plays: [play({ state: "following", lastPlayedAt: NOW - 200 * DAY })] })),
    ).toMatchObject({ stale: true, reason: "dropped", action: "seasons", unreached: [2] });
  });

  it("a show added within the grace period, or asked for again within it", () => {
    expect(staleShow(facts({ addedAt: NOW - 10 * DAY }))).toMatchObject({
      stale: false,
      why: "grace",
    });
    expect(staleShow(facts({ plays: [play()], requestedAt: NOW - 5 * DAY }))).toMatchObject({
      stale: false,
      why: "grace",
    });
    expect(
      staleShow(facts({ addedAt: NOW - 40 * DAY, settings: { ...settings, graceDays: 60 } })),
    ).toMatchObject({ stale: false, why: "grace" });
  });

  it("a show the owner marked Keep", () => {
    expect(staleShow(facts({ kept: true }))).toMatchObject({ stale: false, why: "kept" });
    expect(staleShow(facts({ kept: true, plays: [play()] }))).toMatchObject({
      stale: false,
      why: "kept",
    });
  });

  it("a show with a new season waiting for the owner's OK, or approved", () => {
    expect(staleShow(facts({ seasonCard: true, plays: [play()] }))).toMatchObject({
      stale: false,
      why: "season-card",
    });
  });

  it("anything downloading now", () => {
    expect(staleShow(facts({ downloading: true }))).toMatchObject({
      stale: false,
      why: "downloading",
    });
  });

  it("a show with nothing on disk, or one nobody can date", () => {
    expect(staleShow(facts({ bytes: 0, seasons: [] }))).toMatchObject({
      stale: false,
      why: "no-files",
    });
    expect(staleShow(facts({ addedAt: undefined }))).toMatchObject({
      stale: false,
      why: "unknown-age",
    });
  });
});

describe("what the sheet counts and says", () => {
  it("counts what each action gets back", () => {
    const show = { bytes: 30 * GB, unreachedBytes: 12 * GB };
    expect(staleReclaim("whole", show)).toBe(30 * GB);
    expect(staleReclaim("files", show)).toBe(30 * GB);
    expect(staleReclaim("seasons", show)).toBe(12 * GB);
    expect(staleReclaim("keep", show)).toBe(0);
    expect(staleReclaim(undefined, show)).toBe(0);
  });

  it("names seasons and says what each choice does", () => {
    expect(seasonList([3])).toBe("Season 3");
    expect(seasonList([3, 2])).toBe("Seasons 2 and 3");
    expect(seasonList([2, 3, 4])).toBe("Seasons 2, 3 and 4");
    expect(staleActionDetail("seasons", [2, 3])).toBe(
      "Seasons 2 and 3 are deleted and no longer monitored. The rest stays.",
    );
    expect(staleActionDetail("files", [])).toContain("stays listed in Sonarr, not monitored");
    expect(staleActionDetail("keep", [])).toContain("will not suggest it again");
  });

  it("keeps the owner's settings inside their ranges", () => {
    expect(staleSettings(undefined)).toEqual({
      neverStartedDays: 90,
      droppedDays: 90,
      graceDays: 30,
      lowSpacePercent: 10,
    });
    expect(
      staleSettings({ neverStartedDays: 30, droppedDays: 365, graceDays: 7, lowSpacePercent: 0 }),
    ).toEqual({ neverStartedDays: 30, droppedDays: 365, graceDays: 7, lowSpacePercent: 0 });
    expect(staleSettings({ neverStartedDays: 29, droppedDays: 366, lowSpacePercent: 51 })).toEqual(
      staleSettings(undefined),
    );
    expect(STALE_SHOWS.everyDays).toBe(7);
  });
});

describe("the low-space trigger", () => {
  const drives = [
    { label: "Film", mount: "/mnt/film", totalTb: 16, usedTb: 15.2 },
    { label: "System", mount: "/", totalTb: 1, usedTb: 0.4 },
  ];

  it("names the watched drives below the line", () => {
    expect(lowDrives(drives, 10)).toEqual([{ label: "Film", mount: "/mnt/film", freePercent: 5 }]);
    expect(lowDrives(drives, 5)).toEqual([]);
    // Off.
    expect(lowDrives(drives, 0)).toEqual([]);
    // A drive Hearth could not size is never low.
    expect(lowDrives([{ label: "?", mount: "/x", totalTb: 0, usedTb: 0 }], 10)).toEqual([]);
  });

  it("opens one review when a drive reads low twice in a row, and not again until it recovers", () => {
    const low = lowDrives(drives, 10);
    // One low reading is not enough.
    const first = lowSpaceTrigger(undefined, low);
    expect(first.fire).toEqual([]);
    const second = lowSpaceTrigger(first.memory, low);
    expect(second.fire.map((d) => d.label)).toEqual(["Film"]);
    // Still low: no second review.
    const third = lowSpaceTrigger(second.memory, low);
    expect(third.fire).toEqual([]);
    expect(lowSpaceTrigger(third.memory, low).fire).toEqual([]);
    // Back above the line, then low again: it counts from the start.
    const fine = lowSpaceTrigger(third.memory, []);
    expect(fine.memory).toEqual({});
    const again = lowSpaceTrigger(fine.memory, low);
    expect(again.fire).toEqual([]);
    expect(lowSpaceTrigger(again.memory, low).fire.map((d) => d.label)).toEqual(["Film"]);
  });

  it("forgets a single bad reading", () => {
    const low = lowDrives(drives, 10);
    const one = lowSpaceTrigger(undefined, low);
    const none = lowSpaceTrigger(one.memory, []);
    expect(lowSpaceTrigger(none.memory, low).fire).toEqual([]);
  });
});
