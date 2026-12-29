import { describe, expect, it } from "vitest";
import {
  seasonFollowEntries,
  seasonFollowWords,
  seasonProgress,
  showKeyOf,
  type SeasonFollowRecord,
} from "./season-follow";

const NOW = Date.UTC(2026, 11, 29, 12);
const DAY = 86_400_000;
const ago = (days: number) => NOW - days * DAY;
const eps = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
/** Episodes played, each a day after the one before, the last one `end` days ago. */
const played = (numbers: number[], end = 5) =>
  Object.fromEntries(numbers.map((n, i) => [String(n), ago(end + numbers.length - 1 - i)]));

describe("season following: when a season is finished", () => {
  it("finishes a season when its last aired episode is watched, whatever else was skipped", () => {
    const p = seasonProgress({ season: 2, episodes: eps(10), plays: played([1, 10]), now: NOW });
    expect(p).toMatchObject({
      state: "following",
      finishedBy: "last-episode",
      finishedAt: ago(5),
      watched: 2,
      total: 10,
    });
  });

  it("finishes a season at 90% of its episodes, and not a play sooner", () => {
    const nine = seasonProgress({
      season: 1,
      episodes: eps(10),
      plays: played([1, 2, 3, 4, 5, 6, 7, 8, 9]),
      now: NOW,
    });
    // The ninth play is the one that finished it.
    expect(nine).toMatchObject({
      state: "following",
      finishedBy: "most-episodes",
      finishedAt: ago(5),
      watched: 9,
      total: 10,
    });
    const eight = seasonProgress({
      season: 1,
      episodes: eps(10),
      plays: played([1, 2, 3, 4, 5, 6, 7, 8]),
      now: NOW,
    });
    expect(eight?.state).toBe("watching");
    // 17 of 20 is 85%: not yet. 18 of 20 is.
    expect(
      seasonProgress({ season: 1, episodes: eps(20), plays: played(eps(17)), now: NOW })?.state,
    ).toBe("watching");
    expect(
      seasonProgress({ season: 1, episodes: eps(20), plays: played(eps(18)), now: NOW })?.state,
    ).toBe("following");
  });

  it("calls a partly watched season watching for 60 days after its last play, then stopped", () => {
    const at = (days: number) =>
      seasonProgress({ season: 1, episodes: eps(8), plays: played([1, 2], days), now: NOW });
    expect(at(1)?.state).toBe("watching");
    expect(at(60)?.state).toBe("watching");
    expect(at(61)?.state).toBe("stopped");
    expect(at(61)).not.toHaveProperty("finishedAt");
  });

  it("never counts specials, and says nothing without a play", () => {
    expect(
      seasonProgress({ season: 0, episodes: eps(3), plays: played([1, 2, 3]), now: NOW }),
    ).toBeUndefined();
    expect(seasonProgress({ season: 1, episodes: eps(3), plays: {}, now: NOW })).toBeUndefined();
  });

  it("counts episodes watched and then removed from the server as part of the season", () => {
    // Episodes 1 to 8 were deleted after watching; the server still has 9 and 10.
    const p = seasonProgress({
      season: 3,
      episodes: [9, 10],
      plays: played([1, 2, 3, 4, 5, 6, 7, 8]),
      now: NOW,
    });
    expect(p).toMatchObject({ state: "watching", watched: 8, total: 10 });
  });

  it("never finishes a season nobody can count from its plays alone", () => {
    // The season is gone from the server and Sonarr does not know the show: three plays may be
    // all of it or a third of it.
    const p = seasonProgress({ season: 1, plays: played([1, 2, 3], 200), now: NOW });
    expect(p).toMatchObject({ state: "stopped", watched: 3, total: 3 });
    expect(seasonProgress({ season: 1, episodes: [], plays: played([1]), now: NOW })?.state).toBe(
      "watching",
    );
  });

  it("keeps a finished season finished when a new episode arrives", () => {
    const first = seasonProgress({ season: 4, episodes: eps(5), plays: played(eps(5)), now: NOW })!;
    expect(first.state).toBe("following");
    const later = seasonProgress({
      season: 4,
      episodes: eps(6),
      plays: played(eps(5)),
      now: NOW + 90 * DAY,
      was: first,
    });
    expect(later).toMatchObject({
      state: "following",
      finishedBy: "last-episode",
      finishedAt: first.finishedAt,
      watched: 5,
      total: 6,
    });
  });
});

describe("season following: a show's identity", () => {
  it("prefers TVDB, then TMDB, then IMDb, then the server's own id", () => {
    expect(showKeyOf({ tvdb: 121361, tmdb: 1399, imdb: "tt0944947" }, "plex-1", "200")).toBe(
      "tvdb:121361",
    );
    expect(showKeyOf({ tmdb: 1399 }, "plex-1", "200")).toBe("tmdb:1399");
    expect(showKeyOf({ imdb: "tt0944947" }, "plex-1", "200")).toBe("imdb:tt0944947");
    expect(showKeyOf({}, "plex-1", "200")).toBe("server:plex-1:200");
  });
});

describe("season following: the list", () => {
  const record = (over: Partial<SeasonFollowRecord>): SeasonFollowRecord => ({
    serviceId: "plex-1",
    app: "plex",
    accountId: "1",
    accountName: "Alex",
    showKey: "tvdb:990200",
    title: "Signal Hill",
    season: 1,
    state: "following",
    finishedBy: "last-episode",
    finishedAt: new Date(ago(40)).toISOString(),
    lastPlayedAt: new Date(ago(40)).toISOString(),
    watched: 3,
    total: 3,
    ...over,
  });
  const name = () => "Living Room Plex";

  it("gives one line per account and show, naming the latest season finished", () => {
    const entries = seasonFollowEntries(
      [
        record({}),
        record({
          season: 2,
          finishedAt: new Date(ago(10)).toISOString(),
          lastPlayedAt: new Date(ago(10)).toISOString(),
        }),
        record({
          season: 3,
          state: "watching",
          finishedBy: undefined,
          finishedAt: undefined,
          lastPlayedAt: new Date(ago(2)).toISOString(),
          watched: 1,
          total: 6,
        }),
      ],
      name,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      account: "Alex",
      server: "Living Room Plex",
      state: "following",
      season: 2,
      later: { season: 3, watched: 1, total: 6, state: "watching" },
    });
    expect(seasonFollowWords(entries[0]!)).toBe("Finished season 2");
  });

  it("lists followers first, then people still watching, then those who stopped", () => {
    const entries = seasonFollowEntries(
      [
        record({
          accountId: "3",
          accountName: "Kids",
          state: "stopped",
          finishedBy: undefined,
          finishedAt: undefined,
          watched: 1,
          lastPlayedAt: new Date(ago(120)).toISOString(),
        }),
        record({
          accountId: "2",
          accountName: "sam",
          state: "watching",
          finishedBy: undefined,
          finishedAt: undefined,
          watched: 2,
          lastPlayedAt: new Date(ago(3)).toISOString(),
        }),
        record({}),
      ],
      name,
    );
    expect(entries.map((e) => [e.account, e.state])).toEqual([
      ["Alex", "following"],
      ["sam", "watching"],
      ["Kids", "stopped"],
    ]);
    expect(seasonFollowWords(entries[1]!)).toBe("Watching season 1 (2 of 3)");
    expect(seasonFollowWords(entries[2]!)).toBe("Stopped in season 1 (1 of 3)");
  });
});
