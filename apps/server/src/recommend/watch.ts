/**
 * Watch it (Curator, the owner 11-24): a title you have, opened in the app that holds it. Plex
 * through app.plex.tv (works wherever you're signed in to Plex), Jellyfin and Emby at the
 * server's own address (its public https one when it has one).
 */

export type WatchApp = "plex" | "jellyfin" | "emby";

export interface WatchPlace {
  serviceId: string;
  /** The server's name in Hearth. */
  server: string;
  app: WatchApp;
  url: string;
  watched: boolean;
  /** A show: the episode the link opens, where you left off (else the first one). */
  episode?: NextUp;
}

/** One episode as a server lists it, with the owner's watch state. */
export interface EpisodeWatch {
  id: string;
  season: number;
  episode: number;
  title?: string;
  watched: boolean;
  /** Stopped part way through. */
  partway: boolean;
  /** When it was last played (ms), if the server says. */
  lastPlayed?: number;
}

export interface NextUp {
  id: string;
  season: number;
  episode: number;
  title?: string;
  /** "resume": stopped part way; "next": the one after the last watched; "start": nothing watched yet. */
  how: "resume" | "next" | "start";
}

/**
 * Where to pick a show up (owner 11-28): the episode stopped part way through, else the one after
 * the last watched, else the first. Specials are left out. All watched starts it over.
 */
export function nextToWatch(list: EpisodeWatch[]): NextUp | undefined {
  const eps = list
    .filter((e) => e.season > 0)
    .sort((a, b) => a.season - b.season || a.episode - b.episode);
  if (!eps.length) return undefined;
  // The most recently played (ties: the later episode).
  const latest = (xs: EpisodeWatch[]) =>
    xs.reduce<EpisodeWatch | undefined>(
      (best, e) =>
        !best ||
        (e.lastPlayed ?? 0) > (best.lastPlayed ?? 0) ||
        ((e.lastPlayed ?? 0) === (best.lastPlayed ?? 0) && eps.indexOf(e) > eps.indexOf(best))
          ? e
          : best,
      undefined,
    );
  const pick = (e: EpisodeWatch, how: NextUp["how"]): NextUp => ({
    id: e.id,
    season: e.season,
    episode: e.episode,
    ...(e.title && !/^tba$/i.test(e.title.trim()) ? { title: e.title.trim() } : {}),
    how,
  });
  const partway = latest(eps.filter((e) => e.partway && !e.watched));
  const last = latest(eps.filter((e) => e.watched));
  if (partway && (!last || (partway.lastPlayed ?? 0) >= (last.lastPlayed ?? 0)))
    return pick(partway, "resume");
  if (last) {
    const after = eps[eps.indexOf(last) + 1];
    if (after) return pick(after, after.partway ? "resume" : "next");
  }
  return pick(eps[0]!, last ? "next" : "start");
}

export function watchUrl(
  app: WatchApp,
  o: { id: string; machine?: string; base?: string },
): string | undefined {
  if (app === "plex")
    return o.machine
      ? `https://app.plex.tv/desktop/#!/server/${encodeURIComponent(o.machine)}/details?key=${encodeURIComponent(`/library/metadata/${o.id}`)}`
      : undefined;
  const base = o.base?.replace(/\/+$/, "");
  if (!base || !/^https?:\/\//i.test(base)) return undefined;
  return app === "jellyfin"
    ? `${base}/web/#/details?id=${encodeURIComponent(o.id)}`
    : `${base}/web/index.html#!/item?id=${encodeURIComponent(o.id)}`;
}

/** The address a browser opens a Jellyfin or Emby at: its public https one, else its own. */
export const browserBase = (s: { publicUrl?: string | null; localUrl?: string | null }) =>
  (s.publicUrl && /^https:\/\//i.test(s.publicUrl) ? s.publicUrl : undefined) ??
  (s.localUrl || undefined);
