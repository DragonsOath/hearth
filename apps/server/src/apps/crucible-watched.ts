/**
 * Who has watched what, for First-Watch Quality (owner, 12-02): each person's last full watch of
 * each movie on the lab's Plex, Jellyfin and Emby servers, by TMDB id, and their favourites.
 * People are matched across servers by name. It's used to decide when a movie's first watch is
 * done for the people who count; it's never shown per person outside the owner's own Hearth.
 * Read-only.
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
  /** TMDB id: person (lower-case name): the last time they watched it to the end (ms). */
  byMovie: Map<number, Map<string, number>>;
  /** Person: the last time they watched any movie (ms). */
  lastSeen: Map<string, number>;
  /** Person (lower-case): their name as the server shows it. */
  names: Map<string, string>;
  /** Movies someone marked a favourite (Jellyfin) or rated 4 stars or more (Plex). */
  favorites: Set<number>;
  /** The servers read ("Plex", "Jellyfin"). */
  sources: string[];
  /** Servers that couldn't be read, with why. */
  failed: string[];
}

const PURPOSE = "read what has been watched (the Crucible, First-Watch Quality)";

const tmdbOf = (guids: { id?: string }[] | undefined) => {
  const n = Number(
    (guids ?? []).map((g) => /^tmdb:\/\/(\d+)$/.exec(g.id ?? "")?.[1]).find(Boolean),
  );
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

type Keep = (tmdb: number, person: string, at: number) => void;

/** Plex: its movie libraries (TMDB ids), its accounts, and every account's history. */
async function plexWatched(
  deps: WatchedDeps,
  s: WatchServer,
  keep: Keep,
  fav: (tmdb: number) => void,
) {
  const secs = await deps.plexGet<{
    MediaContainer?: { Directory?: { key?: string; type?: string }[] };
  }>(s.id, "/library/sections", PURPOSE);
  const byKey = new Map<string, number>();
  for (const d of secs.MediaContainer?.Directory ?? []) {
    if (!d.key || d.type !== "movie") continue;
    const r = await deps.plexGet<{
      MediaContainer?: {
        Metadata?: { ratingKey?: string; userRating?: number; Guid?: { id?: string }[] }[];
      };
    }>(s.id, `/library/sections/${encodeURIComponent(d.key)}/all?type=1&includeGuids=1`, PURPOSE);
    for (const m of r.MediaContainer?.Metadata ?? []) {
      const tmdb = tmdbOf(m.Guid);
      if (!tmdb || !m.ratingKey) continue;
      byKey.set(String(m.ratingKey), tmdb);
      // The owner's own star rating (0 to 10): 4 stars or more counts as a favourite.
      if ((m.userRating ?? 0) >= 8) fav(tmdb);
    }
  }
  const accounts = await deps
    .plexGet<{ MediaContainer?: { Account?: { id?: number; name?: string }[] } }>(
      s.id,
      "/accounts",
      PURPOSE,
    )
    .catch(() => ({ MediaContainer: { Account: [] } }));
  const nameOf = new Map(
    (accounts.MediaContainer?.Account ?? [])
      .filter((a) => a.id !== undefined && a.name)
      .map((a) => [String(a.id), a.name!]),
  );
  // History lists a view once it counts as watched (near the end), for every account.
  const h = await deps.plexGet<{
    MediaContainer?: {
      Metadata?: { ratingKey?: string; type?: string; viewedAt?: number; accountID?: number }[];
    };
  }>(
    s.id,
    "/status/sessions/history/all?sort=viewedAt:desc&X-Plex-Container-Start=0&X-Plex-Container-Size=20000",
    PURPOSE,
  );
  for (const v of h.MediaContainer?.Metadata ?? []) {
    if (v.type !== "movie" || !v.ratingKey || !v.viewedAt) continue;
    const tmdb = byKey.get(String(v.ratingKey));
    // A view no account can be put to doesn't count for anyone (it can't be attributed).
    const person = v.accountID !== undefined ? nameOf.get(String(v.accountID)) : undefined;
    if (tmdb && person) keep(tmdb, person, v.viewedAt * 1000);
  }
}

/** Jellyfin or Emby: each user's played and favourite movies (the API key sees every user). */
async function jellyfinWatched(
  deps: WatchedDeps,
  s: WatchServer,
  keep: Keep,
  fav: (tmdb: number) => void,
  now: number,
) {
  const users = await deps.jellyfinGet<{ Id?: string; Name?: string }[]>(s.id, "/Users", PURPOSE);
  const tmdbFrom = (ids: Record<string, string> | undefined) => {
    const n = Number(ids?.Tmdb ?? ids?.tmdb ?? ids?.TMDB);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  type Items = {
    Items?: {
      ProviderIds?: Record<string, string>;
      UserData?: { Played?: boolean; LastPlayedDate?: string; IsFavorite?: boolean };
    }[];
  };
  for (const u of Array.isArray(users) ? users : []) {
    if (!u.Id || !u.Name) continue;
    const q = (filter: string) =>
      `/Items?UserId=${encodeURIComponent(u.Id!)}&Recursive=true&IncludeItemTypes=Movie&Filters=${filter}&Fields=ProviderIds&EnableUserData=true&EnableImages=false`;
    const played = await deps.jellyfinGet<Items>(s.id, q("IsPlayed"), PURPOSE);
    for (const it of played?.Items ?? []) {
      const tmdb = tmdbFrom(it.ProviderIds);
      if (!tmdb) continue;
      const at = it.UserData?.LastPlayedDate ? Date.parse(it.UserData.LastPlayedDate) : NaN;
      // Marked played by hand with no date: counts as watched, as of now (its wait starts now).
      keep(tmdb, u.Name, Number.isNaN(at) ? now : at);
    }
    const favs = await deps
      .jellyfinGet<Items>(s.id, q("IsFavorite"), PURPOSE)
      .catch(() => ({ Items: [] }) as Items);
    for (const it of favs?.Items ?? []) {
      const tmdb = tmdbFrom(it.ProviderIds);
      if (tmdb) fav(tmdb);
    }
  }
}

/** Every server's watching, merged by person: the latest date for each wins. */
export async function readWatched(deps: WatchedDeps, now = Date.now()): Promise<Watched> {
  const w: Watched = {
    byMovie: new Map(),
    lastSeen: new Map(),
    names: new Map(),
    favorites: new Set(),
    sources: [],
    failed: [],
  };
  const keep: Keep = (tmdb, person, at) => {
    const key = person.trim().toLowerCase();
    if (!key) return;
    if (!w.names.has(key)) w.names.set(key, person.trim());
    const m = w.byMovie.get(tmdb) ?? new Map<string, number>();
    if (at > (m.get(key) ?? 0)) m.set(key, at);
    w.byMovie.set(tmdb, m);
    if (at > (w.lastSeen.get(key) ?? 0)) w.lastSeen.set(key, at);
  };
  const fav = (tmdb: number) => void w.favorites.add(tmdb);
  for (const s of await deps.servers()) {
    try {
      if (s.app === "plex") await plexWatched(deps, s, keep, fav);
      else await jellyfinWatched(deps, s, keep, fav, now);
      w.sources.push(s.name);
    } catch (e) {
      w.failed.push(`${s.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return w;
}
