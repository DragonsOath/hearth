import { describe, expect, it } from "vitest";
import { fakeJellyfin } from "./fake-jellyfin";
import { fakePlex } from "./fake-plex";
import { fakeSonarr } from "./fake-sonarr";
import { jellyfinCall } from "./jellyfin";
import {
  JELLYFIN_FULL_EVERY_MS,
  JELLYFIN_PAGE,
  PLEX_PAGE,
  jellyfinPlaysOf,
  jellyfinShowIds,
  plexPlayOf,
  plexShowIds,
  readJellyfinPlays,
  readJellyfinShow,
  readPlexPlays,
  readPlexShow,
  sonarrAired,
  type Get,
  type JellyfinEpisode,
  type PlexHistoryRow,
} from "./season-history";

// Season following (docs/design/SEASON_FOLLOWING.md): reading each account's plays from Plex's
// history and from Jellyfin's and Emby's per-user played state, against the stand-ins, which
// answer with the real servers' field names.

const DAY = 86_400_000;

function plexGet(plex = fakePlex()) {
  const calls: string[] = [];
  const get: Get = async <T>(path: string) => {
    calls.push(path);
    const r = await plex.fetch(`http://plex.test:32400${path}`, {
      method: "GET",
      headers: { Accept: "application/json", "X-Plex-Token": "e2e-season" },
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw new Error(`Plex answered ${r.status} for ${path.split("?")[0]}.`);
    return (await r.json()) as T;
  };
  return { plex, get, calls };
}

function jellyfinGet(jf = fakeJellyfin()) {
  const calls: string[] = [];
  const get: Get = async <T>(path: string) => {
    calls.push(path);
    const r = await jellyfinCall<T>(jf.fetch, "http://jf.test:8096", "e2e-season", "GET", path);
    if (!r.ok) throw new Error(`Jellyfin answered ${r.status} for ${path.split("?")[0]}.`);
    return r.data;
  };
  return { get, calls };
}

describe("Plex: history rows", () => {
  const row: PlexHistoryRow = {
    historyKey: "/status/sessions/history/9",
    key: "/library/metadata/213",
    ratingKey: "213",
    librarySectionID: "2",
    parentKey: "/library/metadata/210",
    grandparentKey: "/library/metadata/200",
    title: "Episode 3",
    grandparentTitle: "Signal Hill",
    type: "episode",
    index: 3,
    parentIndex: 1,
    viewedAt: 1_798_000_000,
    accountID: 1,
    deviceID: 4,
  };

  it("reads an episode's play, with the show from grandparentKey", () => {
    expect(plexPlayOf(row)).toEqual({
      accountId: "1",
      serverShowId: "200",
      showTitle: "Signal Hill",
      season: 1,
      episode: 3,
      at: 1_798_000_000_000,
    });
    // A server that names the show by rating key instead.
    expect(
      plexPlayOf({ ...row, grandparentKey: undefined, grandparentRatingKey: "200" })?.serverShowId,
    ).toBe("200");
  });

  it("leaves out films, titles deleted since, and plays no account can be put to", () => {
    expect(plexPlayOf({ ...row, type: "movie" })).toBeUndefined();
    // Deleted from the library: Plex keeps the names, not the keys.
    expect(plexPlayOf({ ...row, grandparentKey: undefined, ratingKey: undefined })).toBeUndefined();
    expect(plexPlayOf({ ...row, accountID: undefined })).toBeUndefined();
    expect(plexPlayOf({ ...row, viewedAt: undefined })).toBeUndefined();
  });

  it("reads a show's ids from its Guid list, and from an old agent's guid", () => {
    expect(
      plexShowIds({
        guid: "plex://show/5d9c086c7d06d9001ffd27aa",
        Guid: [{ id: "imdb://tt0944947" }, { id: "tmdb://1399" }, { id: "tvdb://121361" }],
      }),
    ).toEqual({ tvdb: 121361, tmdb: 1399, imdb: "tt0944947" });
    expect(plexShowIds({ guid: "com.plexapp.agents.thetvdb://121361?lang=en" })).toEqual({
      tvdb: 121361,
    });
    expect(plexShowIds({ guid: "com.plexapp.agents.themoviedb://1399?lang=en" })).toEqual({
      tmdb: 1399,
    });
    expect(plexShowIds({ guid: "local://200" })).toEqual({});
  });
});

describe("Plex: reading plays", () => {
  it("reads every account's episode plays, the owner's included, and the accounts' names", async () => {
    const { get, calls } = plexGet();
    const read = await readPlexPlays(get, {});
    const who = (id: string) =>
      read.plays
        .filter((p) => p.accountId === id)
        .map((p) => `S${p.season}E${p.episode}`)
        .sort();
    // Account 1 is the server's owner: read like anyone else.
    expect(who("1")).toEqual(["S1E1", "S1E2", "S1E3"]);
    expect(who("2")).toEqual(["S1E1", "S1E2", "S1E3"]);
    expect(who("103")).toEqual(["S1E1", "S1E2"]);
    expect(read.plays.every((p) => p.serverShowId === "200")).toBe(true);
    expect(Object.fromEntries(read.accounts)).toEqual({ "1": "Alex", "2": "sam", "103": "Kids" });
    // One page of history and the accounts: nothing else.
    expect(calls).toEqual([
      `/status/sessions/history/all?sort=viewedAt:asc&X-Plex-Container-Start=0&X-Plex-Container-Size=${PLEX_PAGE}`,
      "/accounts",
    ]);
    // The newest play of any kind (the owner's film, three days ago) is where the next read starts.
    expect(read.cursor.plex).toBeGreaterThan(Date.now() / 1000 - 4 * 86_400);
  });

  it("asks only for plays since the last read", async () => {
    const { plex, get, calls } = plexGet();
    const first = await readPlexPlays(get, {});
    calls.length = 0;
    const second = await readPlexPlays(get, first.cursor);
    expect(calls[0]).toContain(`viewedAt%3E=${first.cursor.plex}`);
    expect(second.plays).toEqual([]);
    expect(second.cursor).toEqual(first.cursor);
    plex.watch(103, "213");
    const third = await readPlexPlays(get, second.cursor);
    expect(third.plays).toMatchObject([{ accountId: "103", season: 1, episode: 3 }]);
    expect(third.cursor.plex).toBeGreaterThanOrEqual(first.cursor.plex!);
  });

  it("reads a long history a page at a time, and trusts no filter it did not check", async () => {
    // 2,300 plays, served in pages; the server ignores viewedAt>= and sends everything.
    const rows: PlexHistoryRow[] = Array.from({ length: 2300 }, (_, i) => ({
      type: "episode",
      grandparentKey: "/library/metadata/7",
      parentIndex: 1 + Math.floor(i / 100),
      index: 1 + (i % 100),
      viewedAt: 1_700_000_000 + i,
      accountID: 1 + (i % 3),
    }));
    const starts: number[] = [];
    const get: Get = async <T>(path: string) => {
      if (path === "/accounts") return { MediaContainer: { Account: [] } } as T;
      const q = new URL(`http://x${path}`).searchParams;
      const start = Number(q.get("X-Plex-Container-Start"));
      starts.push(start);
      return {
        MediaContainer: { totalSize: rows.length, Metadata: rows.slice(start, start + PLEX_PAGE) },
      } as T;
    };
    const all = await readPlexPlays(get, {});
    expect(starts).toEqual([0, 1000, 2000]);
    expect(all.plays).toHaveLength(2300);
    expect(all.cursor.plex).toBe(1_700_002_299);
    const some = await readPlexPlays(get, { plex: 1_700_002_290 });
    expect(some.plays).toHaveLength(10);
  });

  it("reads a show's ids and each season's episodes, and nothing for a show that is gone", async () => {
    const { get } = plexGet();
    const show = await readPlexShow(get, "200", Date.now());
    expect(show).toMatchObject({
      title: "Signal Hill",
      year: 2018,
      ids: { tvdb: 990200, tmdb: 880200 },
    });
    expect(Object.fromEntries(show!.episodes)).toEqual({ 1: [1, 2, 3], 2: [1, 2, 3] });
    expect(await readPlexShow(get, "99999", Date.now())).toBeUndefined();
    expect(await readPlexShow(get, "not-a-key", Date.now())).toBeUndefined();
  });
});

describe("Jellyfin and Emby: played episodes", () => {
  const item: JellyfinEpisode = {
    Id: "e1",
    Type: "Episode",
    SeriesId: "series-ferry",
    SeriesName: "Night Ferry",
    ParentIndexNumber: 1,
    IndexNumber: 5,
    IndexNumberEnd: 6,
    UserData: { Played: true, LastPlayedDate: "2026-12-01T20:00:00.0000000Z", PlayCount: 1 },
  };

  it("reads a played episode, and both halves of a double episode", () => {
    const at = Date.parse("2026-12-01T20:00:00Z");
    expect(jellyfinPlaysOf(item, "u1")).toEqual([
      {
        accountId: "u1",
        serverShowId: "series-ferry",
        showTitle: "Night Ferry",
        season: 1,
        episode: 5,
        at,
      },
      {
        accountId: "u1",
        serverShowId: "series-ferry",
        showTitle: "Night Ferry",
        season: 1,
        episode: 6,
        at,
      },
    ]);
  });

  it("counts only what the server says was played, with no date when it gives none", () => {
    expect(jellyfinPlaysOf({ ...item, UserData: { Played: false } }, "u1")).toEqual([]);
    expect(jellyfinPlaysOf({ ...item, UserData: undefined }, "u1")).toEqual([]);
    expect(jellyfinPlaysOf({ ...item, SeriesId: undefined }, "u1")).toEqual([]);
    const byHand = jellyfinPlaysOf(
      { ...item, IndexNumberEnd: undefined, UserData: { Played: true } },
      "u1",
    );
    expect(byHand).toHaveLength(1);
    expect(byHand[0]).not.toHaveProperty("at");
  });

  it("reads provider ids whatever their case", () => {
    expect(jellyfinShowIds({ Tvdb: "990002", Tmdb: "880002", Imdb: "tt9900002" })).toEqual({
      tvdb: 990002,
      tmdb: 880002,
      imdb: "tt9900002",
    });
    expect(jellyfinShowIds({ tvdb: "121361" })).toEqual({ tvdb: 121361 });
    expect(jellyfinShowIds(undefined)).toEqual({});
  });

  it("reads every user's played episodes, the administrator's included", async () => {
    const { get, calls } = jellyfinGet();
    const now = Date.now();
    const read = await readJellyfinPlays(get, {}, now);
    const who = (id: string) =>
      read.plays
        .filter((p) => p.accountId === id)
        .map((p) => `S${p.season}E${p.episode}`)
        .sort();
    // u1 is the administrator: the special too (the rules leave season 0 out, not the reader).
    expect(who("u1")).toEqual(["S0E1", "S1E1", "S1E2", "S1E3", "S1E4", "S1E5", "S1E6"]);
    expect(who("u2")).toEqual(["S1E1", "S1E2"]);
    expect(who("u3")).toEqual([]);
    expect(Object.fromEntries(read.accounts)).toEqual({ u1: "Alex", u2: "sam", u3: "kim" });
    expect(calls[0]).toBe("/Users");
    expect(calls[1]).toBe(
      `/Items?UserId=u1&Recursive=true&IncludeItemTypes=Episode&Filters=IsPlayed&SortBy=DatePlayed&SortOrder=Descending&EnableUserData=true&EnableImages=false&StartIndex=0&Limit=${JELLYFIN_PAGE}`,
    );
    expect(calls).toHaveLength(4);
    expect(read.cursor.fullAt).toBe(now);
    expect(read.cursor.users?.u1).toBeGreaterThan(now - 26 * DAY);
  });

  it("stops at the first page with nothing new, and reads everything again once a day", async () => {
    // One user with 450 played episodes, newest first, a page at a time.
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const items: JellyfinEpisode[] = Array.from({ length: 450 }, (_, i) => ({
      SeriesId: `s${i % 9}`,
      ParentIndexNumber: 1,
      IndexNumber: 1 + Math.floor(i / 9),
      UserData: { Played: true, LastPlayedDate: new Date(t0 - i * 3_600_000).toISOString() },
    }));
    const starts: number[] = [];
    const get: Get = async <T>(path: string) => {
      if (path === "/Users") return [{ Id: "u1", Name: "Alex" }] as T;
      const q = new URL(`http://x${path}`).searchParams;
      const start = Number(q.get("StartIndex"));
      starts.push(start);
      return { Items: items.slice(start, start + Number(q.get("Limit"))) } as T;
    };
    const first = await readJellyfinPlays(get, {}, t0);
    expect(starts).toEqual([0, 200, 400]);
    expect(first.plays).toHaveLength(450);
    expect(first.cursor).toEqual({ users: { u1: t0 }, fullAt: t0 });

    // An hour later, nothing new: one page.
    starts.length = 0;
    const second = await readJellyfinPlays(get, first.cursor, t0 + 3_600_000);
    expect(starts).toEqual([0]);
    expect(second.cursor).toEqual(first.cursor);

    // One new play: still one page, and the place moves on.
    items.unshift({
      SeriesId: "s1",
      ParentIndexNumber: 2,
      IndexNumber: 1,
      UserData: { Played: true, LastPlayedDate: new Date(t0 + 1_800_000).toISOString() },
    });
    starts.length = 0;
    const third = await readJellyfinPlays(get, second.cursor, t0 + 2 * 3_600_000);
    expect(starts).toEqual([0]);
    expect(third.cursor.users?.u1).toBe(t0 + 1_800_000);

    // A day after the full read: everything again.
    starts.length = 0;
    const fourth = await readJellyfinPlays(get, third.cursor, t0 + JELLYFIN_FULL_EVERY_MS);
    expect(starts).toEqual([0, 200, 400]);
    expect(fourth.cursor.fullAt).toBe(t0 + JELLYFIN_FULL_EVERY_MS);
  });

  it("reads a show's ids and the episodes it has files for", async () => {
    const { get } = jellyfinGet();
    const show = await readJellyfinShow(get, "series-ferry", "u1", Date.now());
    expect(show).toMatchObject({
      title: "Night Ferry",
      year: 2024,
      ids: { tvdb: 990002, tmdb: 880002, imdb: "tt9900002" },
    });
    // Five files, six episodes: the last file is a double episode.
    expect(Object.fromEntries(show!.episodes)).toEqual({ 0: [1], 1: [1, 2, 3, 4, 5, 6] });
    expect(await readJellyfinShow(get, "series-nowhere", "u1", Date.now())).toBeUndefined();
  });
});

describe("Sonarr: which episodes have aired", () => {
  it("lists a show's aired episodes by season, and nothing for a show Sonarr does not have", async () => {
    const sonarr = fakeSonarr();
    const get: Get = async <T>(path: string) => {
      const r = await sonarr.fetch(`http://sonarr.test:8989${path}`, {
        method: "GET",
        headers: { "X-Api-Key": "e2e-season", Accept: "application/json" },
        signal: AbortSignal.timeout(5000),
      });
      return (await r.json()) as T;
    };
    const series = await get<{ id: number; tvdbId: number }[]>("/api/v3/series");
    const tvdb = series[0]!.tvdbId;
    const all = await get<{ seasonNumber: number; episodeNumber: number; airDateUtc?: string }[]>(
      `/api/v3/episode?seriesId=${series[0]!.id}`,
    );
    const now = Date.now();
    const aired = await sonarrAired(get, tvdb, now);
    const expected = all.filter((e) => e.airDateUtc && Date.parse(e.airDateUtc) <= now).length;
    expect([...aired!.values()].flat()).toHaveLength(expected);
    expect(await sonarrAired(get, 1, now)).toBeUndefined();
  });
});
