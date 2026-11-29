import {
  fillPlayerLink,
  type Player,
  type PlayerPlatform,
  type PlayerServer,
} from "@dragon-control/core";
import type { NextUp, WatchApp } from "./watch";

/**
 * Players (owner 11-28): a button for each app added in Settings > Players, beside Watch on Plex.
 * Links follow each app's own documented grammar:
 * - Plezy: plezy://play?type=movie|show&tmdb=<n>[&mode=next] (lib/services/deep_links/deep_link.dart)
 * - Infuse: infuse://movie/<tmdb>, infuse://series/<tmdb>-<season>-<episode>, ?play to start
 *   (support.firecore.com, "Deep Linking to Infuse Library Items")
 * - Streamyfin: streamyfin://topshelf/play?id=<Jellyfin item id> (utils/tvDiscovery/payload.ts)
 * - Fladder: fladder://details?id=<Jellyfin item id> (lib/util/deep_link_helper.dart)
 * Kodi has no link: Hearth asks the Kodi box to play it (kodiPlay).
 */

/** One server holding the title (from /api/recommend/watch). */
export interface PlayerPlace {
  app: WatchApp;
  serviceId: string;
  server: string;
  /** The movie or show's id on that server. */
  id: string;
  /** A Plex server's id. */
  machine?: string;
  episode?: NextUp;
}

export interface PlayerLink {
  playerId: string;
  /** The devices it shows on; none: every device. */
  platforms: PlayerPlatform[];
  name: string;
  /** What the button says. */
  label: string;
  /** The link it opens; none for Kodi, which Hearth asks to play. */
  url?: string;
  play?: { season?: number; episode?: number };
  /** The server it came from, when the player is tied to one. */
  serviceId?: string;
  server?: string;
}

export interface PlayerTitle {
  kind: "movie" | "show";
  title: string;
  year?: number;
  tmdb?: number;
  places: PlayerPlace[];
}

const code = (s: number, e: number) =>
  `S${String(s).padStart(2, "0")}E${String(e).padStart(2, "0")}`;
const HOW = { resume: "Resume", next: "Watch", start: "Start" } as const;

const serves = (server: PlayerServer | undefined, app: WatchApp) =>
  !server || server === "any" || (server === "plex" ? app === "plex" : app !== "plex");

/** The buttons the added players give one title. */
export function playerLinks(players: Player[], t: PlayerTitle): PlayerLink[] {
  const out: PlayerLink[] = [];
  // The episode a show opens at: the first server's that knows one.
  const ep = t.places.find((p) => p.episode)?.episode;
  const verb = (name: string, prep = "in") =>
    ep && t.kind === "show"
      ? `${HOW[ep.how]} ${code(ep.season, ep.episode)} ${prep} ${name}`
      : `Watch ${prep} ${name}`;
  const many = (list: unknown[]) => list.length > 1;
  for (const p of players) {
    const base = { playerId: p.id, name: p.name, platforms: p.platforms };
    switch (p.kind) {
      case "plezy":
        // Plezy finds it on any of its servers by TMDB, and picks a show up at its next episode.
        if (t.tmdb)
          out.push({
            ...base,
            label: `Watch in ${p.name}`,
            url: `plezy://play?type=${t.kind}&tmdb=${t.tmdb}${t.kind === "show" ? "&mode=next" : ""}`,
          });
        break;
      case "infuse":
        if (t.tmdb)
          out.push({
            ...base,
            label: verb(p.name),
            url:
              t.kind === "movie"
                ? `infuse://movie/${t.tmdb}?play`
                : ep
                  ? `infuse://series/${t.tmdb}-${ep.season}-${ep.episode}?play`
                  : `infuse://series/${t.tmdb}`,
          });
        break;
      case "kodi":
        out.push({
          ...base,
          label: verb(p.name, "on"),
          play: ep && t.kind === "show" ? { season: ep.season, episode: ep.episode } : {},
        });
        break;
      case "streamyfin":
      case "fladder": {
        const jf = t.places.filter((x) => x.app !== "plex");
        for (const x of jf) {
          const id = x.episode?.id ?? x.id;
          out.push({
            ...base,
            label:
              p.kind === "fladder"
                ? `Open in ${p.name}${many(jf) ? ` (${x.server})` : ""}`
                : `${verb(p.name)}${many(jf) ? ` (${x.server})` : ""}`,
            url:
              p.kind === "streamyfin"
                ? `streamyfin://topshelf/play?id=${encodeURIComponent(id)}`
                : `fladder://details?id=${encodeURIComponent(id)}`,
            serviceId: x.serviceId,
            server: x.server,
          });
        }
        break;
      }
      case "custom": {
        const template = (t.kind === "show" && p.showUrl) || p.movieUrl;
        if (!template) break;
        const fits = t.places.filter((x) => serves(p.server, x.app));
        // A link that uses no server id works once, from the title alone.
        const needsServer = /\{(id|showId|server)\}/.test(template);
        const from: (PlayerPlace | undefined)[] = needsServer ? fits : [undefined];
        for (const x of from) {
          const e = x?.episode;
          const url = fillPlayerLink(template, {
            title: t.title,
            type: t.kind,
            ...(t.year ? { year: t.year } : {}),
            ...(t.tmdb ? { tmdb: t.tmdb } : {}),
            ...(x ? { id: e?.id ?? x.id, showId: x.id } : {}),
            ...(x?.machine ? { server: x.machine } : {}),
            ...(e ? { season: e.season, episode: e.episode } : {}),
          });
          if (!url) continue;
          out.push({
            ...base,
            label: `${verb(p.name)}${x && many(from) ? ` (${x.server})` : ""}`,
            url,
            ...(x ? { serviceId: x.serviceId, server: x.server } : {}),
          });
        }
        break;
      }
    }
  }
  return out;
}

type Fetch = typeof fetch;

export class KodiError extends Error {}

/**
 * Plays a title on a Kodi box from Kodi's own library (JSON-RPC): the movie, or the show's
 * episode (else its first unwatched one), resuming where Kodi left off.
 */
export async function kodiPlay(
  k: { address: string; user?: string; password?: string },
  t: {
    kind: "movie" | "show";
    title: string;
    year?: number;
    tmdb?: number;
    season?: number;
    episode?: number;
  },
  doFetch: Fetch = fetch,
): Promise<{ played: string }> {
  const url = `${k.address.replace(/\/+$/, "")}/jsonrpc`;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (k.user || k.password)
    headers.authorization = `Basic ${Buffer.from(`${k.user ?? "kodi"}:${k.password ?? ""}`).toString("base64")}`;
  const rpc = async <T>(method: string, params: unknown): Promise<T> => {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new KodiError(
        `Couldn't reach Kodi at ${k.address}. Is it on, with remote control over HTTP turned on?`,
      );
    }
    if (res.status === 401) throw new KodiError("Kodi turned down the user name or password.");
    if (!res.ok) throw new KodiError(`Kodi answered ${res.status}.`);
    const body = (await res.json()) as { result?: T; error?: { message?: string } };
    if (body.error) throw new KodiError(`Kodi: ${body.error.message ?? "it refused"}.`);
    return body.result as T;
  };
  type Entry = { label: string; year?: number; uniqueid?: Record<string, string> };
  const pick = <E extends Entry>(list: E[] = []): E | undefined =>
    list.find((x) => t.tmdb && x.uniqueid?.tmdb === String(t.tmdb)) ??
    list.find((x) => !t.year || !x.year || Math.abs(x.year - t.year) <= 1);
  const filter = { field: "title", operator: "is", value: t.title };
  if (t.kind === "movie") {
    const r = await rpc<{ movies?: (Entry & { movieid: number })[] }>("VideoLibrary.GetMovies", {
      filter,
      properties: ["year", "uniqueid"],
    });
    const m = pick(r.movies);
    if (!m) throw new KodiError(`${t.title} isn't in Kodi's library.`);
    await rpc("Player.Open", { item: { movieid: m.movieid }, options: { resume: true } });
    return { played: m.label };
  }
  const r = await rpc<{ tvshows?: (Entry & { tvshowid: number })[] }>("VideoLibrary.GetTVShows", {
    filter,
    properties: ["year", "uniqueid"],
  });
  const show = pick(r.tvshows);
  if (!show) throw new KodiError(`${t.title} isn't in Kodi's library.`);
  type Ep = { episodeid: number; season: number; episode: number; playcount?: number };
  const eps = (
    await rpc<{ episodes?: Ep[] }>("VideoLibrary.GetEpisodes", {
      tvshowid: show.tvshowid,
      properties: ["season", "episode", "playcount"],
      sort: { method: "episode", order: "ascending" },
    })
  ).episodes
    ?.filter((e) => e.season > 0)
    .sort((a, b) => a.season - b.season || a.episode - b.episode);
  if (!eps?.length) throw new KodiError(`Kodi has no episodes of ${show.label}.`);
  const want =
    eps.find((e) => e.season === t.season && e.episode === t.episode) ??
    eps.find((e) => !e.playcount) ??
    eps[0]!;
  await rpc("Player.Open", { item: { episodeid: want.episodeid }, options: { resume: true } });
  return { played: `${show.label} ${code(want.season, want.episode)}` };
}
