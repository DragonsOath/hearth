/**
 * Who has watched what, for the Crucible's after-watching rules (owner, 12-02): the last time each
 * movie was watched to the end by anyone on the lab's Plex, Jellyfin or Emby servers, by TMDB id.
 * Only that date is kept: never who watched it. Read-only.
 */

export interface WatchServer {
  id: string;
  name: string;
  app: "plex" | "jellyfin" | "emby";
}

export interface WatchedDeps {
  servers: () => Promise<WatchServer[]>;
  plexGet: <T>(serviceId: string, path: string, purpose: string) => Promise<T>;
  jellyfinGet: <T>(serviceId: string, path: string, purpose: string) => Promise<T>;
}

export interface Watched {
  /** TMDB id: the last time it was watched to the end (milliseconds). */
  last: Map<number, number>;
  /** The servers read ("Plex", "Jellyfin"). */
  sources: string[];
  /** Servers that couldn't be read, with why. */
  failed: string[];
}

const PURPOSE = "read what has been watched (the Crucible, after watching)";

const tmdbOf = (guids: { id?: string }[] | undefined) => {
  const n = Number(
    (guids ?? []).map((g) => /^tmdb:\/\/(\d+)$/.exec(g.id ?? "")?.[1]).find(Boolean),
  );
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** Plex: its movie libraries (TMDB ids) and its history, every account's (the owner's token). */
async function plexWatched(
  deps: WatchedDeps,
  s: WatchServer,
  keep: (tmdb: number, at: number) => void,
) {
  const secs = await deps.plexGet<{
    MediaContainer?: { Directory?: { key?: string; type?: string }[] };
  }>(s.id, "/library/sections", PURPOSE);
  const byKey = new Map<string, number>();
  for (const d of secs.MediaContainer?.Directory ?? []) {
    if (!d.key || d.type !== "movie") continue;
    const r = await deps.plexGet<{
      MediaContainer?: {
        Metadata?: { ratingKey?: string; lastViewedAt?: number; Guid?: { id?: string }[] }[];
      };
    }>(s.id, `/library/sections/${encodeURIComponent(d.key)}/all?type=1&includeGuids=1`, PURPOSE);
    for (const m of r.MediaContainer?.Metadata ?? []) {
      const tmdb = tmdbOf(m.Guid);
      if (!tmdb || !m.ratingKey) continue;
      byKey.set(String(m.ratingKey), tmdb);
      if (m.lastViewedAt) keep(tmdb, m.lastViewedAt * 1000);
    }
  }
  // History lists a view once it counts as watched (near the end), for every account.
  const h = await deps.plexGet<{
    MediaContainer?: { Metadata?: { ratingKey?: string; type?: string; viewedAt?: number }[] };
  }>(
    s.id,
    "/status/sessions/history/all?sort=viewedAt:desc&X-Plex-Container-Start=0&X-Plex-Container-Size=20000",
    PURPOSE,
  );
  for (const v of h.MediaContainer?.Metadata ?? []) {
    if (v.type !== "movie" || !v.ratingKey || !v.viewedAt) continue;
    const tmdb = byKey.get(String(v.ratingKey));
    if (tmdb) keep(tmdb, v.viewedAt * 1000);
  }
}

/** Jellyfin or Emby: each user's played movies (the API key sees every user). */
async function jellyfinWatched(
  deps: WatchedDeps,
  s: WatchServer,
  keep: (tmdb: number, at: number) => void,
  now: number,
) {
  const users = await deps.jellyfinGet<{ Id?: string }[]>(s.id, "/Users", PURPOSE);
  for (const u of Array.isArray(users) ? users : []) {
    if (!u.Id) continue;
    const r = await deps.jellyfinGet<{
      Items?: {
        ProviderIds?: Record<string, string>;
        UserData?: { Played?: boolean; LastPlayedDate?: string };
      }[];
    }>(
      s.id,
      `/Items?UserId=${encodeURIComponent(u.Id)}&Recursive=true&IncludeItemTypes=Movie&Filters=IsPlayed&Fields=ProviderIds&EnableUserData=true&EnableImages=false`,
      PURPOSE,
    );
    for (const it of r?.Items ?? []) {
      const ids = it.ProviderIds ?? {};
      const tmdb = Number(ids.Tmdb ?? ids.tmdb ?? ids.TMDB);
      if (!Number.isFinite(tmdb) || tmdb <= 0) continue;
      const at = it.UserData?.LastPlayedDate ? Date.parse(it.UserData.LastPlayedDate) : NaN;
      // Marked played by hand with no date: counts as watched, as of now (so its wait starts now).
      keep(tmdb, Number.isNaN(at) ? now : at);
    }
  }
}

/** Every server's watching, merged: the latest date for each movie wins. */
export async function readWatched(deps: WatchedDeps, now = Date.now()): Promise<Watched> {
  const last = new Map<number, number>();
  const keep = (tmdb: number, at: number) => {
    if (at > (last.get(tmdb) ?? 0)) last.set(tmdb, at);
  };
  const sources: string[] = [];
  const failed: string[] = [];
  for (const s of await deps.servers()) {
    try {
      if (s.app === "plex") await plexWatched(deps, s, keep);
      else await jellyfinWatched(deps, s, keep, now);
      sources.push(s.name);
    } catch (e) {
      failed.push(`${s.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { last, sources, failed };
}
