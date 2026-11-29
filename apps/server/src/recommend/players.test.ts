import { describe, expect, it } from "vitest";
import type { Player } from "@dragon-control/core";
import { fillPlayerLink, platformOf, safePlayerLink } from "@dragon-control/core";
import { kodiPlay, playerLinks, type PlayerPlace } from "./players";

const player = (kind: Player["kind"], o: Partial<Player> = {}): Player => ({
  id: kind,
  kind,
  name: kind[0]!.toUpperCase() + kind.slice(1),
  platforms: [],
  ...o,
});
const plex: PlayerPlace = {
  app: "plex",
  serviceId: "p",
  server: "Plex",
  id: "100",
  machine: "abc",
};
const jf: PlayerPlace = { app: "jellyfin", serviceId: "j", server: "Jellyfin", id: "jf-show" };
const ep = { id: "jf-ep", season: 2, episode: 5, how: "resume" as const };

describe("player buttons (Settings > Players)", () => {
  it("builds each app's own link for a movie", () => {
    const links = playerLinks(
      [player("plezy"), player("infuse"), player("streamyfin"), player("fladder"), player("kodi")],
      { kind: "movie", title: "Heat", year: 1995, tmdb: 949, places: [plex, jf] },
    );
    expect(links.map((l) => l.url ?? "kodi")).toEqual([
      "plezy://play?type=movie&tmdb=949",
      "infuse://movie/949?play",
      "streamyfin://topshelf/play?id=jf-show",
      "fladder://details?id=jf-show",
      "kodi",
    ]);
    expect(links[0]!.label).toBe("Watch in Plezy");
    expect(links[4]!.label).toBe("Watch on Kodi");
  });

  it("opens a show at the episode you left off on", () => {
    const links = playerLinks(
      [player("infuse"), player("streamyfin"), player("kodi"), player("plezy")],
      {
        kind: "show",
        title: "Show",
        tmdb: 42,
        places: [{ ...jf, episode: ep }],
      },
    );
    expect(links[0]).toMatchObject({
      url: "infuse://series/42-2-5?play",
      label: "Resume S02E05 in Infuse",
    });
    expect(links[1]!.url).toBe("streamyfin://topshelf/play?id=jf-ep");
    expect(links[2]).toMatchObject({
      play: { season: 2, episode: 5 },
      label: "Resume S02E05 on Kodi",
    });
    expect(links[3]!.url).toBe("plezy://play?type=show&tmdb=42&mode=next");
  });

  it("leaves out a player that can't reach the title", () => {
    // No TMDB number: Plezy and Infuse can't find it. Only Plex has it: no Jellyfin apps.
    expect(
      playerLinks([player("plezy"), player("infuse"), player("fladder")], {
        kind: "movie",
        title: "Heat",
        places: [plex],
      }),
    ).toEqual([]);
  });

  it("fills a custom player's link, one per server when it uses the server's ids", () => {
    const custom = player("custom", {
      name: "MyApp",
      movieUrl: "myapp://movie?tmdb={tmdb}&t={title}",
      showUrl: "myapp://item/{server}/{id}",
      server: "plex",
    });
    expect(
      playerLinks([custom], {
        kind: "movie",
        title: "Fast & Loose",
        tmdb: 7,
        places: [plex, jf],
      })[0]!.url,
    ).toBe("myapp://movie?tmdb=7&t=Fast%20%26%20Loose");
    const show = playerLinks([custom], { kind: "show", title: "S", places: [plex, jf] });
    expect(show.map((l) => l.url)).toEqual(["myapp://item/abc/100"]);
    // A placeholder it can't fill: no button rather than a broken link.
    expect(fillPlayerLink("x://{tmdb}", {})).toBeUndefined();
  });

  it("never opens script or data links", () => {
    expect(safePlayerLink("javascript:alert(1)")).toBe(false);
    expect(safePlayerLink("data:text/html,hi")).toBe(false);
    expect(safePlayerLink("plezy://play")).toBe(true);
    expect(safePlayerLink("https://example.com/x")).toBe(true);
  });

  it("tells devices apart", () => {
    expect(platformOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("ios");
    expect(platformOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", true)).toBe("ios");
    expect(platformOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("mac");
    expect(platformOf("Mozilla/5.0 (Linux; Android 14)")).toBe("android");
    expect(platformOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
  });
});

describe("playing on Kodi", () => {
  const kodi = (
    answers: Record<string, unknown>,
    calls: { method: string; params: { item?: unknown } }[] = [],
  ) =>
    (async (_url: string, init?: RequestInit) => {
      const { method, params } = JSON.parse(String(init?.body));
      calls.push({ method, params });
      return new Response(JSON.stringify({ result: answers[method] ?? "OK" }));
    }) as typeof fetch;

  it("plays the movie with the same TMDB number, resuming", async () => {
    const calls: { method: string; params: { item?: unknown } }[] = [];
    const r = await kodiPlay(
      { address: "http://kodi:8080/" },
      { kind: "movie", title: "Heat", tmdb: 949 },
      kodi(
        {
          "VideoLibrary.GetMovies": {
            movies: [
              { movieid: 1, label: "Heat", year: 1986, uniqueid: { tmdb: "1" } },
              { movieid: 2, label: "Heat", year: 1995, uniqueid: { tmdb: "949" } },
            ],
          },
        },
        calls,
      ),
    );
    expect(r.played).toBe("Heat");
    expect(calls[1]).toEqual({
      method: "Player.Open",
      params: { item: { movieid: 2 }, options: { resume: true } },
    });
  });

  it("plays the asked episode, else the first unwatched", async () => {
    const answers = {
      "VideoLibrary.GetTVShows": { tvshows: [{ tvshowid: 9, label: "Show" }] },
      "VideoLibrary.GetEpisodes": {
        episodes: [
          { episodeid: 11, season: 1, episode: 1, playcount: 1 },
          { episodeid: 12, season: 1, episode: 2, playcount: 0 },
          { episodeid: 21, season: 2, episode: 1 },
        ],
      },
    };
    const a: { method: string; params: { item?: unknown } }[] = [];
    await kodiPlay(
      { address: "http://k" },
      { kind: "show", title: "Show", season: 2, episode: 1 },
      kodi(answers, a),
    );
    expect(a.at(-1)!.params.item).toEqual({ episodeid: 21 });
    const b: { method: string; params: { item?: unknown } }[] = [];
    const r = await kodiPlay(
      { address: "http://k" },
      { kind: "show", title: "Show" },
      kodi(answers, b),
    );
    expect(b.at(-1)!.params.item).toEqual({ episodeid: 12 });
    expect(r.played).toBe("Show S01E02");
  });

  it("says plainly when Kodi can't be reached or refuses the login", async () => {
    await expect(
      kodiPlay({ address: "http://k" }, { kind: "movie", title: "X" }, (async () => {
        throw new Error("ECONNREFUSED");
      }) as typeof fetch),
    ).rejects.toThrow(/Couldn't reach Kodi/);
    await expect(
      kodiPlay(
        { address: "http://k", user: "kodi", password: "pw" },
        { kind: "movie", title: "X" },
        (async () => new Response("", { status: 401 })) as typeof fetch,
      ),
    ).rejects.toThrow(/user name or password/);
  });
});
