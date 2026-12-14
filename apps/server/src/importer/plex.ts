/**
 * Plex for the Media Importer: the music libraries there are, a scan after songs are filed, each
 * filed song found in Plex, and the importer's playlists made and kept in order. Plex's token
 * stays in the Secure Vault: every call goes through Hearth's Plex link (apps.plexChange).
 *
 * Writing a file into a folder never makes a playlist (the spec): playlists are made through
 * Plex's own playlist API, once Plex has scanned the songs in and given them ids. A playlist is
 * kept by its id, so syncing again updates it rather than making a second one.
 */

export type PlexMethod = "GET" | "PUT" | "POST" | "DELETE";
export type PlexCall = <R>(method: PlexMethod, path: string) => Promise<R>;
/** Runs work against one Plex (its service id) with its token. */
export type WithPlex = <T>(
  serviceId: string,
  purpose: string,
  work: (call: PlexCall) => Promise<T>,
) => Promise<T>;

export interface PlexMusicLibrary {
  serviceId: string;
  section: string;
  name: string;
  folders: string[];
}

interface Dir {
  key?: string;
  type?: string;
  title?: string;
  Location?: { path?: string }[];
}
interface Track {
  ratingKey?: string;
  title?: string;
  grandparentTitle?: string;
  parentTitle?: string;
  playlistItemID?: number | string;
  Media?: { Part?: { file?: string }[] }[];
}

/** The last parts of a path ("Queen/A Night at the Opera/11 - Bohemian Rhapsody.opus"), to compare
 * a file Hearth filed with the file Plex sees through its own mount. */
export function tailOf(p: string, parts = 3): string {
  return p.replaceAll("\\", "/").split("/").filter(Boolean).slice(-parts).join("/").toLowerCase();
}

const enc = encodeURIComponent;

export class ImporterPlex {
  constructor(
    private readonly withPlex: WithPlex,
    private readonly servers: () => Promise<{ serviceId: string; name: string }[]>,
  ) {}

  /** Every music library on every Plex Hearth knows. */
  async libraries(): Promise<PlexMusicLibrary[]> {
    const out: PlexMusicLibrary[] = [];
    for (const s of await this.servers()) {
      const dirs = await this.withPlex(
        s.serviceId,
        "list Plex's music libraries for the Media Importer",
        (call) => call<{ MediaContainer?: { Directory?: Dir[] } }>("GET", "/library/sections"),
      ).catch(() => undefined);
      for (const d of dirs?.MediaContainer?.Directory ?? [])
        if (d.type === "artist" && d.key)
          out.push({
            serviceId: s.serviceId,
            section: String(d.key),
            name: `${d.title ?? "Music"} (${s.name})`,
            folders: (d.Location ?? []).map((l) => l.path ?? "").filter(Boolean),
          });
    }
    return out;
  }

  /** Scan Library Files on the music library. */
  scan(serviceId: string, section: string): Promise<void> {
    return this.withPlex(serviceId, "scan the music library for imported songs", async (call) => {
      await call("GET", `/library/sections/${enc(section)}/refresh`);
    });
  }

  /**
   * Plex's ids for filed songs, found by title and matched on the file's last three path parts
   * (Artist/Album/file), so it works whatever Plex calls the folder through its own mount.
   */
  async resolve(
    serviceId: string,
    section: string,
    songs: { id: string; title: string; path: string }[],
  ): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    if (!songs.length) return found;
    await this.withPlex(serviceId, "find imported songs in Plex", async (call) => {
      for (const s of songs) {
        const r = await call<{ MediaContainer?: { Metadata?: Track[] } }>(
          "GET",
          `/library/sections/${enc(section)}/all?type=10&title=${enc(s.title)}`,
        ).catch(() => undefined);
        const want = tailOf(s.path);
        const hit = (r?.MediaContainer?.Metadata ?? []).find((m) =>
          (m.Media ?? []).some((md) =>
            (md.Part ?? []).some((p) => p.file && tailOf(p.file) === want),
          ),
        );
        if (hit?.ratingKey) found.set(s.id, String(hit.ratingKey));
      }
    });
    return found;
  }

  /**
   * Makes or updates a playlist so it holds exactly these songs (Plex ids) in this order. Returns
   * the playlist's id. A playlist Plex lost (deleted in Plex) is made again; one with the same
   * name that Hearth didn't make is never touched (a new one is made beside it).
   */
  async syncPlaylist(
    serviceId: string,
    playlist: string | undefined,
    title: string,
    keys: string[],
  ): Promise<string> {
    return this.withPlex(serviceId, `keep the playlist "${title}" in step`, async (call) => {
      const machine = (await call<{ MediaContainer?: { machineIdentifier?: string } }>("GET", "/"))
        .MediaContainer?.machineIdentifier;
      if (!machine) throw new Error("Plex didn't say which server it is.");
      const uri = (ks: string[]) =>
        enc(`server://${machine}/com.plexapp.plugins.library/library/metadata/${ks.join(",")}`);
      let id = playlist;
      if (id) {
        const exists = await call<{ MediaContainer?: { Metadata?: { ratingKey?: string }[] } }>(
          "GET",
          `/playlists/${enc(id)}`,
        ).catch(() => undefined);
        if (!exists?.MediaContainer?.Metadata?.length) id = undefined;
      }
      if (!id) {
        if (!keys.length) return "";
        const made = await call<{ MediaContainer?: { Metadata?: { ratingKey?: string }[] } }>(
          "POST",
          `/playlists?type=audio&smart=0&title=${enc(title)}&uri=${uri(keys.slice(0, 100))}`,
        );
        id = made.MediaContainer?.Metadata?.[0]?.ratingKey;
        if (!id) throw new Error("Plex didn't make the playlist.");
        for (let i = 100; i < keys.length; i += 100)
          await call("PUT", `/playlists/${enc(id)}/items?uri=${uri(keys.slice(i, i + 100))}`);
      }
      const items = async () =>
        (
          await call<{ MediaContainer?: { Metadata?: Track[] } }>(
            "GET",
            `/playlists/${enc(id!)}/items`,
          )
        ).MediaContainer?.Metadata ?? [];
      // Take out what shouldn't be there (and second copies), add what's missing, then order.
      let now = await items();
      const want = new Set(keys);
      const seen = new Set<string>();
      for (const m of now) {
        const k = String(m.ratingKey ?? "");
        if (!want.has(k) || seen.has(k)) {
          if (m.playlistItemID !== undefined)
            await call("DELETE", `/playlists/${enc(id)}/items/${enc(String(m.playlistItemID))}`);
        } else seen.add(k);
      }
      const missing = keys.filter((k) => !seen.has(k));
      for (let i = 0; i < missing.length; i += 100)
        await call("PUT", `/playlists/${enc(id)}/items?uri=${uri(missing.slice(i, i + 100))}`);
      now = await items();
      const itemOf = new Map(now.map((m) => [String(m.ratingKey), String(m.playlistItemID)]));
      const order = now.map((m) => String(m.ratingKey));
      if (order.join(",") !== keys.join(",")) {
        let after: string | undefined;
        for (const k of keys) {
          const pid = itemOf.get(k);
          if (!pid) continue;
          await call(
            "PUT",
            `/playlists/${enc(id)}/items/${enc(pid)}/move${after ? `?after=${enc(after)}` : ""}`,
          );
          after = pid;
        }
      }
      return id;
    });
  }
}
