import { describe, expect, it } from "vitest";
import {
  NEW_SEASONS,
  followerNames,
  nextSeason,
  rowTiles,
  shouldAsk,
  type NextSeasonFacts,
  type SonarrSeasonFacts,
} from "./season-news";

// Season following, part 2: the daily check's decisions. A followed show's next season is
// announced (with or without a date) or has premiered; the owner is asked once per season, and
// never when it is monitored already, in the library already, declined, or the show is over.

const TODAY = "2026-12-29";
const season = (number: number, over: Partial<SonarrSeasonFacts> = {}): SonarrSeasonFacts => ({
  number,
  monitored: false,
  files: 0,
  aired: 0,
  ...over,
});
/** Season 1 was finished; Sonarr has the show, unmonitored, with season 1 on disk. */
const facts = (over: Partial<NextSeasonFacts> = {}): NextSeasonFacts => ({
  lastFollowed: 1,
  today: TODAY,
  listed: [{ number: 1, airDate: "2025-06-04" }],
  showStatus: "Returning Series",
  sonarr: {
    inLibrary: true,
    seriesMonitored: false,
    status: "continuing",
    seasons: [season(1, { files: 10, aired: 10 })],
  },
  ...over,
});
const withSeason2 = (
  listed: { airDate?: string; out?: boolean },
  arr: Partial<SonarrSeasonFacts> = {},
  over: Partial<NextSeasonFacts> = {},
) =>
  facts({
    listed: [
      { number: 1, airDate: "2025-06-04" },
      { number: 2, ...listed },
    ],
    sonarr: {
      inLibrary: true,
      seriesMonitored: false,
      status: "continuing",
      seasons: [season(1, { files: 10, aired: 10 }), season(2, arr)],
    },
    ...over,
  });

describe("a followed show's next season", () => {
  it("asks about a season announced with a date", () => {
    expect(nextSeason(withSeason2({ airDate: "2027-03-04" }))).toEqual({
      status: "ask",
      season: 2,
      phase: "announced",
      airDate: "2027-03-04",
      inSonarr: true,
    });
  });

  it("asks about a season announced with no date yet", () => {
    expect(nextSeason(withSeason2({}))).toEqual({
      status: "ask",
      season: 2,
      phase: "announced",
      inSonarr: true,
    });
  });

  it("asks about a season that has premiered, today or earlier", () => {
    expect(nextSeason(withSeason2({ airDate: TODAY }))).toMatchObject({
      status: "ask",
      phase: "premiered",
      airDate: TODAY,
    });
    expect(nextSeason(withSeason2({ airDate: "2026-11-01" }))).toMatchObject({
      status: "ask",
      phase: "premiered",
    });
    // No date from TMDB: Sonarr's aired episodes, or its own first air date, say so.
    expect(nextSeason(withSeason2({}, { aired: 2 }))).toMatchObject({ phase: "premiered" });
    expect(nextSeason(withSeason2({}, { firstAir: "2026-12-01T02:00:00Z" }))).toMatchObject({
      phase: "premiered",
      airDate: "2026-12-01",
    });
    // TMDB left a gap before a dated season: it is out.
    expect(nextSeason(withSeason2({ out: true }))).toMatchObject({ phase: "premiered" });
  });

  it("does not ask when Sonarr already monitors the season", () => {
    const f = withSeason2({ airDate: "2027-03-04" }, { monitored: true });
    f.sonarr!.seriesMonitored = true;
    expect(nextSeason(f)).toMatchObject({ status: "monitored", season: 2, phase: "announced" });
  });

  it("asks when the season is ticked in a series Sonarr does not monitor", () => {
    // Sonarr grabs nothing for an unmonitored series, whatever its seasons say.
    expect(nextSeason(withSeason2({ airDate: "2027-03-04" }, { monitored: true }))).toMatchObject({
      status: "ask",
    });
  });

  it("does not ask when the season is in the library already", () => {
    expect(nextSeason(withSeason2({ airDate: "2026-11-01" }, { files: 3, aired: 3 }))).toEqual({
      status: "on-disk",
      season: 2,
      phase: "premiered",
      airDate: "2026-11-01",
      inSonarr: true,
    });
    // A media server has an episode of it (someone started it), and no Sonarr is linked.
    expect(
      nextSeason(withSeason2({ airDate: "2026-11-01" }, {}, { sonarr: undefined, onServer: [2] })),
    ).toMatchObject({ status: "on-disk", inSonarr: false });
    // Nothing lists it at all, but a media server has it: it exists, and it is there.
    expect(nextSeason(facts({ listed: undefined, sonarr: undefined, onServer: [2] }))).toEqual({
      status: "on-disk",
      season: 2,
      phase: "premiered",
      inSonarr: false,
    });
  });

  it("does not ask again about a season the owner declined, and asks about the one after", () => {
    expect(nextSeason(withSeason2({ airDate: "2027-03-04" }, {}, { declined: [2] }))).toMatchObject(
      { status: "declined", season: 2 },
    );
    // Somebody finished season 2 since: season 3 is a new question.
    const later = facts({
      lastFollowed: 2,
      declined: [2],
      listed: [
        { number: 1, airDate: "2025-06-04" },
        { number: 2, airDate: "2026-03-04" },
        { number: 3, airDate: "2027-03-04" },
      ],
      sonarr: {
        inLibrary: true,
        seriesMonitored: false,
        seasons: [season(1), season(2, { files: 8, aired: 8 }), season(3)],
      },
    });
    expect(nextSeason(later)).toMatchObject({ status: "ask", season: 3 });
  });

  it("says nothing for a cancelled or ended show with no new season", () => {
    expect(nextSeason(facts({ showStatus: "Canceled" }))).toEqual({
      status: "ended",
      season: 2,
      inSonarr: true,
    });
    expect(nextSeason(facts({ showStatus: "Ended" }))).toMatchObject({ status: "ended" });
    // No request app: Sonarr's own word for it.
    const arrOnly = facts({ listed: undefined, showStatus: undefined });
    arrOnly.sonarr!.status = "ended";
    expect(nextSeason(arrOnly)).toMatchObject({ status: "ended" });
    // A season that was announced and never made: no date, nothing aired, and the show is over.
    expect(nextSeason(withSeason2({}, {}, { showStatus: "Canceled" }))).toMatchObject({
      status: "ended",
      season: 2,
    });
    // A final season that did air is still worth asking about.
    expect(
      nextSeason(withSeason2({ airDate: "2026-10-01" }, {}, { showStatus: "Ended" })),
    ).toMatchObject({ status: "ask", phase: "premiered" });
  });

  it("says there is no new season yet for a show still running", () => {
    expect(nextSeason(facts())).toEqual({ status: "none", season: 2, inSonarr: true });
  });

  it("takes the lowest season after the last one followed, and never the specials", () => {
    const f = facts({
      listed: [
        { number: 0, airDate: "2026-12-01" },
        { number: 1, airDate: "2025-06-04" },
        { number: 2, airDate: "2026-03-04" },
        { number: 3, airDate: "2027-03-04" },
      ],
      sonarr: {
        inLibrary: true,
        seriesMonitored: false,
        seasons: [season(0), season(1, { files: 10 }), season(2), season(3)],
      },
    });
    expect(nextSeason(f)).toMatchObject({ status: "ask", season: 2, phase: "premiered" });
  });

  it("waits until Sonarr lists the season, and for a Sonarr at all", () => {
    const f = withSeason2({ airDate: "2027-03-04" });
    f.sonarr!.seasons = [season(1, { files: 10 })];
    expect(nextSeason(f)).toMatchObject({ status: "not-listed", season: 2 });
    expect(nextSeason({ ...f, sonarr: undefined })).toMatchObject({
      status: "no-sonarr",
      inSonarr: false,
    });
  });

  it("asks about a show Sonarr can find but does not have yet", () => {
    const f = withSeason2({ airDate: "2027-03-04" });
    f.sonarr = { inLibrary: false, seasons: [season(1), season(2)] };
    expect(nextSeason(f)).toMatchObject({ status: "ask", season: 2, inSonarr: false });
  });
});

describe("when to put a card in front of the owner", () => {
  const now = Date.parse("2026-12-29T12:00:00Z");
  const DAY = 86_400_000;
  const base = { status: "ask" as const, followers: 2, now, phase: "announced" as const };

  it("asks once, and never while a card waits or after a yes or a no", () => {
    expect(shouldAsk(base)).toBe(true);
    for (const card of ["waiting", "approved", "declined"] as const)
      expect(shouldAsk({ ...base, card, askedAt: now - 30 * DAY })).toBe(false);
  });

  it("does not ask without a follower, or when there is nothing to ask", () => {
    expect(shouldAsk({ ...base, followers: 0 })).toBe(false);
    for (const status of ["monitored", "on-disk", "declined", "ended", "none"] as const)
      expect(shouldAsk({ ...base, status })).toBe(false);
  });

  it("brings back a card nobody answered after a week, or the day the season premieres", () => {
    const expired = { ...base, card: "expired" as const, askedPhase: "announced" as const };
    expect(shouldAsk({ ...expired, askedAt: now - 2 * DAY })).toBe(false);
    expect(shouldAsk({ ...expired, askedAt: now - NEW_SEASONS.reaskDays * DAY })).toBe(true);
    expect(shouldAsk({ ...expired, askedAt: now - 2 * DAY, phase: "premiered" })).toBe(true);
  });

  it("asks again after a plan that failed or was taken back", () => {
    expect(shouldAsk({ ...base, card: "failed", askedAt: now - DAY })).toBe(true);
    expect(shouldAsk({ ...base, card: "withdrawn", askedAt: now - DAY })).toBe(true);
  });
});

describe("the New seasons row", () => {
  const now = Date.parse("2026-12-29T12:00:00Z");
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const tile = (showId: string, title: string, days: number, s = 2) => ({
    showId,
    showKey: `tvdb:${showId}`,
    title,
    season: s,
    at: ago(days),
  });

  it("holds one tile per show, newest first", () => {
    const tiles = [
      tile("1", "Night Ferry", 9),
      tile("2", "Signal Hill", 2),
      tile("1", "Night Ferry", 1, 3),
    ];
    expect(rowTiles(tiles, now, 4).map((t) => `${t.title} S${t.season}`)).toEqual([
      "Night Ferry S3",
      "Signal Hill S2",
    ]);
  });

  it("drops a tile after four weeks, or however long the owner chose", () => {
    const tiles = [tile("1", "Night Ferry", 27), tile("2", "Signal Hill", 29)];
    expect(rowTiles(tiles, now, NEW_SEASONS.rowWeeks).map((t) => t.title)).toEqual(["Night Ferry"]);
    expect(rowTiles(tiles, now, 6)).toHaveLength(2);
    expect(rowTiles(tiles, now, 1)).toHaveLength(0);
  });
});

describe("who finished it, in words", () => {
  it("names up to three, then counts the rest", () => {
    expect(followerNames(["jordan_p"])).toBe("jordan_p");
    expect(followerNames(["jordan_p", "Alex"])).toBe("jordan_p and Alex");
    expect(followerNames(["jordan_p", "Alex", "sam"])).toBe("jordan_p, Alex and sam");
    expect(followerNames(["a", "b", "c", "d", "a"])).toBe("a, b and 2 others");
    expect(followerNames([])).toBe("Someone");
  });
});
