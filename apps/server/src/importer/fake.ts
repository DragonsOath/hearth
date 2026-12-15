import { scoreCandidate, type MatchCandidate, type MatchQuery } from "@dragon-control/core";
import type { Identify } from "./importer";
import type { PlexCall, PlexMethod, WithPlex } from "./plex";
import { FakeTools } from "./tools";

/**
 * The Media Importer's stand-ins, for tests and the sample Hearth (fake apps): two playlists of
 * made-up songs by made-up artists (one song unavailable, one that fails once, one that needs a
 * look, one live take), a MusicBrainz that knows the studio songs, and a Plex with one music
 * library that "scans" what was filed and keeps playlists as the real API does.
 */

interface Song {
  key: string;
  artist: string;
  title: string;
  album: string;
  year: number;
  track: number;
  length: number;
  /** In MusicBrainz? (false: it waits for review) */
  known?: boolean;
  videoTitle?: string;
}

const SONGS: Song[] = [
  {
    key: "sample:a1",
    artist: "The Lanterns",
    title: "Harbour Lights",
    album: "Low Tide",
    year: 2019,
    track: 1,
    length: 214,
  },
  {
    key: "sample:a2",
    artist: "The Lanterns",
    title: "Paper Boats",
    album: "Low Tide",
    year: 2019,
    track: 2,
    length: 198,
  },
  {
    key: "sample:a3",
    artist: "Marigold Avenue",
    title: "Neon Orchard",
    album: "Night Fruit",
    year: 2021,
    track: 4,
    length: 241,
  },
  {
    key: "sample:a4",
    artist: "Marigold Avenue",
    title: "Slow Comet",
    album: "Night Fruit",
    year: 2021,
    track: 7,
    length: 260,
    videoTitle: "Marigold Avenue - Slow Comet (Live at the Riverside Hall)",
  },
  {
    key: "sample:a5",
    artist: "Juniper Coast",
    title: "Saltwater Radio",
    album: "Coastline",
    year: 2016,
    track: 3,
    length: 187,
  },
  {
    key: "sample:a6",
    artist: "Juniper Coast",
    title: "Lighthouse Keeper",
    album: "Coastline",
    year: 2016,
    track: 9,
    length: 230,
  },
  {
    key: "sample:a7",
    artist: "Ada Fennimore",
    title: "Garden Party Waltz",
    album: "Home Recordings",
    year: 2023,
    track: 1,
    length: 176,
    known: false,
  },
  {
    key: "sample:a8",
    artist: "Ada Fennimore",
    title: "Kettle Song",
    album: "Home Recordings",
    year: 2023,
    track: 2,
    length: 150,
  },
];

export const SAMPLE_PLAYLISTS = {
  "https://music.example.com/playlist?list=road-trip": {
    title: "Road Trip",
    keys: ["sample:a1", "sample:a3", "sample:a5", "sample:a6", "sample:a4"],
  },
  "https://music.example.com/playlist?list=kitchen": {
    title: "Kitchen Radio",
    keys: ["sample:a2", "sample:a5", "sample:a7", "sample:a8", "sample:gone"],
  },
} as const;

const uuid = (n: number, kind: string) =>
  `00000000-0000-4000-8000-${kind}${String(n).padStart(11, "0")}`.slice(0, 36);

export function fakeImporterTools(): FakeTools {
  const tools = new FakeTools();
  const entry = (k: string) => {
    const s = SONGS.find((x) => x.key === k);
    return s
      ? {
          key: s.key,
          url: `https://music.example.com/watch?v=${s.key.slice(7)}`,
          title: s.videoTitle ?? `${s.artist} - ${s.title} (Official Audio)`,
          duration: s.length + 1,
        }
      : { key: k, url: `https://music.example.com/watch?v=${k.slice(7)}`, title: "Deleted video" };
  };
  for (const [url, p] of Object.entries(SAMPLE_PLAYLISTS))
    tools.listings.set(url, { kind: "playlist", title: p.title, entries: p.keys.map(entry) });
  for (const s of SONGS)
    tools.listings.set(entry(s.key).url, {
      kind: "single",
      title: entry(s.key).title,
      entries: [entry(s.key)],
    });
  tools.unavailable.add("sample:gone");
  tools.flaky.add("sample:a6");
  return tools;
}

export function fakeMusicBrainz(): Identify & { searches: MatchQuery[] } {
  const searches: MatchQuery[] = [];
  return {
    searches,
    async search(q) {
      searches.push(q);
      const out: MatchCandidate[] = [];
      for (const [i, s] of SONGS.entries()) {
        if (s.known === false) continue;
        const base = {
          recordingId: uuid(i + 1, "1"),
          releaseId: uuid(i + 1, "2"),
          artist: s.artist,
          title: s.title,
          album: s.album,
          albumArtist: s.artist,
          year: s.year,
          track: s.track,
          trackCount: 10,
          disc: 1,
          length: s.length,
          releaseKind: "Album",
        };
        const sc = scoreCandidate(q, base);
        if (sc.confidence >= 40) out.push({ ...base, ...sc });
      }
      return out.sort((a, b) => b.confidence - a.confidence).slice(0, 5);
    },
    async cover() {
      // A 1x1 JPEG.
      return Buffer.from(
        "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
        "base64",
      );
    },
  };
}

/**
 * A Plex with one music library ("Music", section 9). A scan adds every file the importer filed
 * (read through `files`, as relative paths under its folder "/music"); playlists behave as Plex's.
 */
export function fakeImporterPlex(files: () => Promise<{ path: string; title: string }[]>) {
  let next = 1000;
  const tracks = new Map<string, { title: string; file: string }>();
  const playlists = new Map<string, { title: string; items: { key: string; pid: number }[] }>();
  const calls: string[] = [];
  let pid = 1;
  const call: PlexCall = async <R>(method: PlexMethod, p: string): Promise<R> => {
    calls.push(`${method} ${p.split("?")[0]}`);
    const u = new URL(p, "http://plex.invalid");
    const r = (x: unknown) => x as R;
    if (method === "GET" && u.pathname === "/")
      return r({ MediaContainer: { machineIdentifier: "sample-machine" } });
    if (method === "GET" && u.pathname === "/library/sections")
      return r({
        MediaContainer: {
          Directory: [
            { key: "9", type: "artist", title: "Music", Location: [{ path: "/music" }] },
            { key: "1", type: "movie", title: "Movies" },
          ],
        },
      });
    if (method === "GET" && u.pathname === "/library/sections/9/refresh") {
      for (const f of await files())
        if (![...tracks.values()].some((t) => t.file === `/music/${f.path}`))
          tracks.set(String(next++), { title: f.title, file: `/music/${f.path}` });
      return r({});
    }
    if (method === "GET" && u.pathname === "/library/sections/9/all") {
      const title = u.searchParams.get("title") ?? "";
      return r({
        MediaContainer: {
          Metadata: [...tracks.entries()]
            .filter(([, t]) => t.title.toLowerCase().includes(title.toLowerCase()))
            .map(([k, t]) => ({
              ratingKey: k,
              title: t.title,
              Media: [{ Part: [{ file: t.file }] }],
            })),
        },
      });
    }
    const keysOf = () =>
      (u.searchParams.get("uri") ?? "")
        .replace(/^.*\/library\/metadata\//, "")
        .split(",")
        .filter(Boolean);
    if (method === "POST" && u.pathname === "/playlists") {
      const id = String(next++);
      playlists.set(id, {
        title: u.searchParams.get("title") ?? "",
        items: keysOf().map((key) => ({ key, pid: pid++ })),
      });
      return r({ MediaContainer: { Metadata: [{ ratingKey: id }] } });
    }
    const m = /^\/playlists\/(\d+)(\/items(?:\/(\d+)(\/move)?)?)?$/.exec(u.pathname);
    const pl = m ? playlists.get(m[1]!) : undefined;
    if (m && !pl) throw new Error(`Plex answered 404 for /playlists/${m[1]}.`);
    if (m && pl) {
      if (method === "GET" && !m[2])
        return r({ MediaContainer: { Metadata: [{ ratingKey: m[1] }] } });
      if (method === "GET" && m[2] === "/items")
        return r({
          MediaContainer: {
            Metadata: pl.items.map((i) => ({ ratingKey: i.key, playlistItemID: i.pid })),
          },
        });
      if (method === "PUT" && m[2] === "/items") {
        for (const key of keysOf()) pl.items.push({ key, pid: pid++ });
        return r({});
      }
      if (method === "DELETE" && m[3]) {
        pl.items = pl.items.filter((i) => String(i.pid) !== m[3]);
        return r({});
      }
      if (method === "PUT" && m[4]) {
        const item = pl.items.find((i) => String(i.pid) === m[3]);
        if (!item) throw new Error("Plex answered 404.");
        pl.items = pl.items.filter((i) => i !== item);
        const after = u.searchParams.get("after");
        const at = after ? pl.items.findIndex((i) => String(i.pid) === after) + 1 : 0;
        pl.items.splice(at, 0, item);
        return r({});
      }
    }
    throw new Error(`Plex answered 404 for ${u.pathname}.`);
  };
  const withPlex: WithPlex = (_id, _purpose, work) => work(call);
  return {
    withPlex,
    servers: async () => [{ serviceId: "sample-plex", name: "Plex" }],
    tracks,
    playlists,
    calls,
  };
}
