import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ShowIds } from "@dragon-control/core";
import { emberRefusal, planRefusal } from "../agent/hearth-api";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations } from "../db/client";
import * as t from "../db/schema";
import { fakeJellyfin } from "./fake-jellyfin";
import { fakePlex } from "./fake-plex";
import { jellyfinCall } from "./jellyfin";
import { SEASON_SYNC_EVERY_MS, SeasonFollows, type FollowServer } from "./season-follows";

// Season following, part 1 (docs/design/SEASON_FOLLOWING.md): an account that finishes a season
// follows the show. Every account counts, the server's owner included. Reads are incremental,
// change nothing on the server, and a read that stops halfway is simply made again.

const DAY = 86_400_000;
const PLEX: FollowServer = { id: "plex-1", name: "Living Room Plex", app: "plex" };
const JELLYFIN: FollowServer = { id: "jf-1", name: "Den Jellyfin", app: "jellyfin" };

async function setup(
  opts: {
    servers?: FollowServer[];
    aired?: (ids: ShowIds) => Promise<Map<number, number[]> | undefined>;
  } = {},
) {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  const plex = fakePlex();
  const jellyfin = fakeJellyfin();
  let servers = opts.servers ?? [PLEX];
  let known: string[] | undefined;
  let clock = 0;
  const calls: string[] = [];
  /** Changes what a server answers, for one test's purpose. */
  let rewrite: ((path: string, data: unknown) => unknown) | undefined;
  let failOn: RegExp | undefined;
  const follows = new SeasonFollows(handle, {
    servers: async () => servers,
    known: async () => known ?? servers.map((s) => s.id),
    plexGet: async <T>(_id: string, p: string) => {
      calls.push(p);
      if (failOn?.test(p)) throw new Error("Plex did not answer.");
      const r = await plex.fetch(`http://plex.test:32400${p}`, {
        method: "GET",
        headers: { Accept: "application/json", "X-Plex-Token": "e2e-season" },
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) throw new Error(`Plex answered ${r.status} for ${p.split("?")[0]}.`);
      const data = await r.json();
      return (rewrite ? rewrite(p, data) : data) as T;
    },
    jellyfinGet: async <T>(_id: string, p: string) => {
      calls.push(p);
      const r = await jellyfinCall<T>(
        jellyfin.fetch,
        "http://jf.test:8096",
        "e2e-season",
        "GET",
        p,
      );
      if (!r.ok) throw new Error(`Jellyfin answered ${r.status} for ${p.split("?")[0]}.`);
      return r.data;
    },
    ...(opts.aired ? { aired: opts.aired } : {}),
    now: () => Date.now() + clock,
  });
  const line = async (account: string, title = "Signal Hill") =>
    (await follows.view()).entries.find((e) => e.account === account && e.title === title);
  return {
    handle,
    plex,
    follows,
    calls,
    line,
    later: (ms: number) => (clock += ms),
    setServers: (s: FollowServer[]) => (servers = s),
    setKnown: (ids: string[]) => (known = ids),
    setRewrite: (fn: typeof rewrite) => (rewrite = fn),
    setFailOn: (re: RegExp | undefined) => (failOn = re),
  };
}

describe("season following on Plex", () => {
  it("makes everyone who finished a season a follower, the server's owner included", async () => {
    const s = await setup();
    expect(await s.follows.sync(PLEX)).toEqual({ plays: 8, changed: 3 });
    const view = await s.follows.view();
    expect(view.servers).toMatchObject([{ serviceId: "plex-1", name: "Living Room Plex" }]);
    expect(view.servers[0]!.lastSyncAt).toBeTruthy();
    expect(view.servers[0]).not.toHaveProperty("error");

    // Alex is Plex's account 1, the server's owner: a follower like anyone else.
    const alex = await s.line("Alex");
    expect(alex).toMatchObject({
      accountId: "1",
      server: "Living Room Plex",
      app: "plex",
      showKey: "tvdb:990200",
      tvdb: 990200,
      tmdb: 880200,
      year: 2018,
      state: "following",
      season: 1,
      finishedBy: "last-episode",
      watched: 3,
      total: 3,
    });
    expect(Date.parse(alex!.finishedAt!)).toBeLessThan(Date.now() - 10 * DAY);
    expect(await s.line("sam")).toMatchObject({ accountId: "2", state: "following", season: 1 });
    // Kids, a managed user, is two episodes into a season of three.
    expect(await s.line("Kids")).toMatchObject({
      accountId: "103",
      state: "watching",
      season: 1,
      watched: 2,
      total: 3,
    });
    // The episode of a show deleted since is nobody's follow, and films are no part of this.
    expect(view.entries).toHaveLength(3);
    const rows = await s.handle.db.select().from(t.seasonFollows);
    expect(rows.every((r) => r.source === "plex-history" && r.serverShowId === "200")).toBe(true);
    // The list never carries the plays themselves.
    expect(JSON.stringify(view)).not.toContain("plays");
  });

  it("asks only for what is new, and looks a show up only when it has a new play", async () => {
    const s = await setup();
    await s.follows.sync(PLEX);
    expect(s.calls.filter((c) => c.startsWith("/library/metadata/"))).toEqual([
      "/library/metadata/200?includeGuids=1",
      "/library/metadata/200/allLeaves",
    ]);

    // Nothing new: one small question about history and the accounts' names.
    s.calls.length = 0;
    expect(await s.follows.sync(PLEX)).toEqual({ plays: 0, changed: 0 });
    expect(s.calls).toHaveLength(2);
    expect(s.calls[0]).toMatch(
      /^\/status\/sessions\/history\/all\?sort=viewedAt:asc&viewedAt%3E=\d+&/,
    );
    expect(s.calls[1]).toBe("/accounts");

    // Kids finishes the season: one new play, one show looked up, one season changed.
    s.plex.watch(103, "213");
    s.calls.length = 0;
    expect(await s.follows.sync(PLEX)).toEqual({ plays: 1, changed: 1 });
    expect(s.calls.filter((c) => c.startsWith("/library/metadata/"))).toHaveLength(2);
    expect(await s.line("Kids")).toMatchObject({
      state: "following",
      season: 1,
      finishedBy: "last-episode",
      watched: 3,
    });
    expect(Date.parse((await s.line("Kids"))!.finishedAt!)).toBeGreaterThan(Date.now() - 60_000);
  });

  it("the timer reads a server once an hour, not at every look", async () => {
    const s = await setup();
    expect(await s.follows.tick()).toEqual([]);
    const after = s.calls.length;
    expect(after).toBeGreaterThan(0);
    await s.follows.tick();
    expect(s.calls).toHaveLength(after);
    s.later(SEASON_SYNC_EVERY_MS + 1000);
    await s.follows.tick();
    expect(s.calls.length).toBeGreaterThan(after);
  });

  it("a read that fails keeps its place, says why, and the next one picks up everything", async () => {
    const s = await setup();
    s.setFailOn(/allLeaves/);
    expect(await s.follows.tick()).toEqual(["Living Room Plex: Plex did not answer."]);
    const sync = await s.handle.db.select().from(t.seasonFollowSync).get();
    expect(sync).toMatchObject({ error: "Plex did not answer.", cursor: null, lastSyncAt: null });
    expect((await s.follows.view()).servers[0]).toMatchObject({ error: "Plex did not answer." });
    expect((await s.follows.view()).entries).toEqual([]);

    s.setFailOn(undefined);
    const view = await s.follows.checkNow();
    expect(view.entries).toHaveLength(3);
    expect(view.servers[0]).not.toHaveProperty("error");
    // Taking everything in again (a restart before the place was saved) changes nothing.
    const before = await s.handle.db.select().from(t.seasonFollows);
    await s.handle.db.delete(t.seasonFollowSync);
    expect(await s.follows.sync(PLEX)).toEqual({ plays: 8, changed: 0 });
    expect(await s.handle.db.select().from(t.seasonFollows)).toEqual(before);
  });

  it("calls a partly watched season stopped after 60 days without a play; a follower stays one", async () => {
    const s = await setup();
    await s.follows.sync(PLEX);
    // Kids last played 15 days ago.
    s.later(44 * DAY);
    await s.follows.tick();
    expect((await s.line("Kids"))?.state).toBe("watching");
    s.later(2 * DAY);
    await s.follows.tick();
    expect((await s.line("Kids"))?.state).toBe("stopped");
    expect((await s.line("Alex"))?.state).toBe("following");
  });

  it("uses Sonarr's aired episodes for what a season holds, when Sonarr has the show", async () => {
    // Sonarr knows season 1 has ten aired episodes; the server has files for three.
    const asked: ShowIds[] = [];
    const s = await setup({
      aired: async (ids) => {
        asked.push(ids);
        return new Map([[1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]]]);
      },
    });
    await s.follows.sync(PLEX);
    expect(asked).toEqual([{ tvdb: 990200, tmdb: 880200, imdb: "tt880200" }]);
    expect(await s.line("Alex")).toMatchObject({ state: "watching", watched: 3, total: 10 });
  });

  it("carries on with the server's own episodes when Sonarr cannot be read", async () => {
    const s = await setup({
      aired: async () => {
        throw new Error("Sonarr did not answer");
      },
    });
    await s.follows.sync(PLEX);
    expect(await s.line("Alex")).toMatchObject({ state: "following", total: 3 });
  });

  it("renames an account that was renamed on the server", async () => {
    const s = await setup();
    await s.follows.sync(PLEX);
    s.setRewrite((p, data) =>
      p === "/accounts"
        ? {
            MediaContainer: {
              Account: [
                { id: 1, name: "Alexandra" },
                { id: 2, name: "sam" },
              ],
            },
          }
        : data,
    );
    await s.follows.sync(PLEX);
    expect(await s.line("Alexandra")).toMatchObject({ accountId: "1", state: "following" });
    expect(await s.line("Alex")).toBeUndefined();
  });

  it("keeps a show's followers when the server matches it to a different id", async () => {
    const s = await setup();
    // First seen with no match at all: known only by the server's own id.
    s.setRewrite((p, data) => {
      if (p !== "/library/metadata/200?includeGuids=1") return data;
      const d = data as { MediaContainer: { Metadata: Record<string, unknown>[] } };
      const { Guid: _guids, guid: _guid, ...rest } = d.MediaContainer.Metadata[0]!;
      return { MediaContainer: { Metadata: [rest] } };
    });
    await s.follows.sync(PLEX);
    expect((await s.line("Alex"))?.showKey).toBe("server:plex-1:200");

    // The match is fixed, and Kids plays the last episode.
    s.setRewrite(undefined);
    s.plex.watch(103, "213");
    await s.follows.sync(PLEX);
    const view = await s.follows.view();
    expect(view.entries).toHaveLength(3);
    expect(view.entries.every((e) => e.showKey === "tvdb:990200")).toBe(true);
    expect(await s.line("Alex")).toMatchObject({ state: "following", season: 1, watched: 3 });
    expect(await s.line("Kids")).toMatchObject({ state: "following", watched: 3 });
  });

  it("keeps what it had when the show has left the library, and finishes nothing from plays alone", async () => {
    const s = await setup();
    await s.follows.sync(PLEX);
    // The show is deleted; Kids' last play arrives afterwards.
    s.setRewrite((p, data) => {
      if (p.startsWith("/library/metadata/200")) throw new Error("Plex answered 404 for " + p);
      return data;
    });
    s.plex.watch(103, "213");
    await s.follows.sync(PLEX);
    expect(await s.line("Alex")).toMatchObject({ state: "following", showKey: "tvdb:990200" });
    expect(await s.line("Kids")).toMatchObject({
      state: "watching",
      showKey: "tvdb:990200",
      watched: 3,
    });
  });

  it("deletes what it kept for a media server removed from Hearth", async () => {
    const s = await setup();
    await s.follows.sync(PLEX);
    expect(await s.handle.db.select().from(t.seasonFollows)).not.toHaveLength(0);
    s.setServers([]);
    s.setKnown(["some-other-service"]);
    await s.follows.tick();
    expect(await s.handle.db.select().from(t.seasonFollows)).toHaveLength(0);
    expect(await s.handle.db.select().from(t.seasonFollowSync)).toHaveLength(0);
    expect(await s.follows.view()).toEqual({ servers: [], entries: [] });
  });
});

describe("season following on Jellyfin and Emby", () => {
  it("makes every user who finished a season a follower, the administrator included; specials never count", async () => {
    const s = await setup({ servers: [JELLYFIN] });
    await s.follows.sync(JELLYFIN);
    // u1 is the administrator. The double episode counts as two: six of six.
    expect(await s.line("Alex", "Night Ferry")).toMatchObject({
      accountId: "u1",
      app: "jellyfin",
      server: "Den Jellyfin",
      showKey: "tvdb:990002",
      state: "following",
      season: 1,
      finishedBy: "last-episode",
      watched: 6,
      total: 6,
    });
    expect(await s.line("sam", "Night Ferry")).toMatchObject({
      state: "watching",
      season: 1,
      watched: 2,
      total: 6,
    });
    const rows = await s.handle.db.select().from(t.seasonFollows);
    // Alex also played a special: season 0 is never kept.
    expect(rows.map((r) => r.season)).toEqual([1, 1]);
    expect(rows.every((r) => r.source === "jellyfin-played")).toBe(true);
  });

  it("reads little when nothing is new, and names Emby as the source on Emby", async () => {
    const emby: FollowServer = { id: "emby-1", name: "Emby", app: "emby" };
    const s = await setup({ servers: [emby] });
    await s.follows.sync(emby);
    expect(
      (await s.handle.db.select().from(t.seasonFollows)).every((r) => r.source === "emby-played"),
    ).toBe(true);
    s.calls.length = 0;
    expect(await s.follows.sync(emby)).toMatchObject({ changed: 0 });
    // The users, and one page of played episodes for each of the three: no show is looked up.
    expect(s.calls).toHaveLength(4);
    expect(s.calls.some((c) => c.startsWith("/Shows/"))).toBe(false);
  });

  it("counts an episode marked played with no date from the moment Hearth first sees it", async () => {
    const handle = openDatabase(":memory:");
    await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
    const now = Date.parse("2026-12-29T12:00:00Z");
    const follows = new SeasonFollows(handle, {
      servers: async () => [JELLYFIN],
      plexGet: async () => {
        throw new Error("not Plex");
      },
      jellyfinGet: async <T>(_id: string, p: string) => {
        if (p === "/Users") return [{ Id: "u9", Name: "Robin" }] as T;
        if (p.startsWith("/Items?Ids="))
          return { Items: [{ Name: "Low Tide", ProviderIds: { Tmdb: "42" } }] } as T;
        if (p.startsWith("/Shows/"))
          return {
            Items: [1, 2].map((n) => ({ ParentIndexNumber: 1, IndexNumber: n })),
          } as T;
        return {
          Items: [1, 2].map((n) => ({
            SeriesId: "s1",
            SeriesName: "Low Tide",
            ParentIndexNumber: 1,
            IndexNumber: n,
            UserData: { Played: true },
          })),
        } as T;
      },
      now: () => now,
    });
    await follows.sync(JELLYFIN);
    const [entry] = (await follows.view()).entries;
    expect(entry).toMatchObject({
      account: "Robin",
      title: "Low Tide",
      showKey: "tmdb:42",
      state: "following",
      finishedAt: new Date(now).toISOString(),
    });
  });
});

describe("season following stays the owner's", () => {
  it("is never read or run by Ember, directly or through a plan", () => {
    // Other people's viewing never goes to an AI without their consent (the owner, 11-13).
    expect(emberRefusal("GET", "/api/season-follows")).toBeTruthy();
    expect(emberRefusal("POST", "/api/season-follows/check")).toBeTruthy();
    expect(planRefusal("POST", "/api/season-follows/check")).toBeTruthy();
  });
});
