import type { Fetch } from "./http";

/**
 * A stand-in HolyArrs 1.3.26 (port 6262) for tests and safe previews (DC_FAKE_APPS=1, never in a
 * real install). Its answers copy HolyArrs' own JSON (field names from its Go source): the health
 * feed with one paused Source, a disk warning, two requests waiting (one approved), downloads, the
 * calendar and the disks. Like HolyArrs, a wrong key gets 401 and a bad calendar range 400.
 */

export interface FakeHolyArrs {
  fetch: Fetch;
  reset(): void;
}

const iso = (ms: number) => new Date(ms).toISOString();

export function fakeHolyArrs(): FakeHolyArrs {
  const reply = (status: number, data: unknown) => ({
    ok: status < 400,
    status,
    json: async () => data,
  });
  const fetchImpl: Fetch = async (url, init) => {
    const u = new URL(url);
    const now = Date.now();
    const headers = (init.headers ?? {}) as Record<string, string>;
    if (!headers["X-Api-Key"]?.startsWith("e2e-")) return reply(401, { error: "sign in first" });
    if ((init.method ?? "GET") !== "GET") return reply(405, { error: "method not allowed" });
    switch (u.pathname) {
      case "/api/v1/health":
        return reply(200, {
          ok: true,
          version: "1.3.26",
          schema: 212,
          uptime_s: 3 * 86_400,
          sources: [
            { name: "Indexer A", state: "enabled" },
            { name: "Indexer B", state: "paused" },
          ],
          downloaders: [{ name: "qBittorrent", state: "ok" }],
          live_clients: 1,
          url_base: "",
        });
      case "/api/v1/health/checks":
        return reply(200, {
          worst: "warning",
          checks: [
            {
              id: 3,
              key: "disk_space:/tv",
              kind: "disk_space",
              subject: "TV disk",
              state: "warning",
              message: "Less than 10% free",
              since: iso(now - 20 * 3_600_000),
              checked_at: iso(now - 60_000),
              confirmed: "warning",
            },
            {
              id: 1,
              key: "backups",
              kind: "backups",
              subject: "Backups",
              state: "ok",
              message: "Last backup 2 hours ago",
              since: iso(now - 86_400_000),
              checked_at: iso(now - 60_000),
              confirmed: "ok",
            },
          ],
          sync: null,
        });
      case "/api/v1/health/disks":
        return reply(200, {
          disks: [
            {
              path: "/movies",
              kind: "movie",
              label: "Movies",
              free_bytes: 2.1e12,
              total_bytes: 8e12,
            },
            { path: "/tv", kind: "show", label: "TV", free_bytes: 6e11, total_bytes: 8e12 },
          ],
        });
      case "/api/v1/asks": {
        const who = (id: number, name: string) => ({ id, name });
        const asks = [
          {
            id: 42,
            kind: "show",
            tmdb_id: "95396",
            ref: "tmdb:95396",
            seasons: [2],
            season_words: "Season 2",
            name: "Severance",
            year: 2022,
            state: "asked",
            state_label: "Waiting",
            asked_by: who(3, "Sam"),
            asked_at: iso(now - 3 * 3_600_000),
            mine: false,
          },
          {
            id: 41,
            kind: "movie",
            tmdb_id: "329865",
            ref: "tmdb:329865",
            seasons: [],
            name: "Arrival",
            year: 2016,
            state: "asked",
            state_label: "Waiting",
            asked_by: who(2, "Alex"),
            asked_at: iso(now - 30 * 3_600_000),
            mine: false,
          },
          {
            id: 40,
            kind: "movie",
            tmdb_id: "693134",
            ref: "tmdb:693134",
            seasons: [],
            name: "Dune: Part Two",
            year: 2024,
            state: "approved",
            state_label: "Getting it",
            asked_by: who(2, "Alex"),
            asked_at: iso(now - 50 * 3_600_000),
            mine: false,
          },
        ];
        return reply(200, {
          asks,
          counts: { pending: 2, processing: 1, done: 0, failed: 0 },
          total: asks.length,
        });
      }
      case "/api/v1/downloads/view":
        return reply(200, {
          downloads: [
            {
              id: 7,
              state: "downloading",
              label: "Downloading",
              text: "2160p WEB-DL",
              progress: 0.64,
              speed: 12_500_000,
              up_speed: 0,
              seeds: 40,
              peers: 3,
              eta: 1260,
              active: true,
              phase: "downloading",
              name: "Dune.Part.Two.2024.2160p.WEB-DL",
              title_id: 12,
              title: "Dune: Part Two",
              year: 2024,
              version: "4K",
              downloader: "qBittorrent",
              size: 21_000_000_000,
              updated_at: iso(now - 30_000),
              can_act: true,
            },
            {
              id: 6,
              state: "completed",
              label: "Done",
              text: "",
              progress: 1,
              speed: 0,
              up_speed: 0,
              seeds: 0,
              peers: 0,
              active: false,
              phase: "done",
              name: "Arrival.2016.1080p",
              title: "Arrival",
              version: "HD",
              downloader: "qBittorrent",
              size: 9_000_000_000,
              updated_at: iso(now - 3_600_000),
              can_act: true,
            },
          ],
          totals: {},
          clients: [],
          outside_total: 0,
          next_cursor: "",
          outside_rest: 0,
        });
      case "/api/v1/calendar": {
        const from = u.searchParams.get("from") ?? "";
        const to = u.searchParams.get("to") ?? "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to <= from)
          return reply(400, { error: "to must be after from, at most a year later" });
        return reply(200, {
          from,
          to,
          titles: "all",
          dates: [
            {
              title_id: 20,
              name: "Ghosts",
              kind: "episode",
              date: iso(now + 30 * 3_600_000),
              season: 5,
              episode: 9,
              episode_name: "The Return",
              timed: true,
              network: "CBS",
            },
            {
              title_id: 21,
              name: "Wicked: For Good",
              year: 2025,
              kind: "digital",
              date: `${iso(now + 80 * 3_600_000).slice(0, 10)}T00:00:00Z`,
              timed: false,
            },
            {
              title_id: 22,
              name: "Far Off",
              kind: "cinema",
              date: iso(now + 20 * 86_400_000),
              timed: false,
            },
          ],
          my_follows: [],
          people: [],
        });
      }
      case "/api/v1/health/states":
        return reply(200, {
          safe_mode: false,
          states: [
            {
              key: "search",
              kind: "stage",
              name: "Search",
              state: "running",
              restarts: 0,
              stuck: false,
            },
            {
              key: "subtitles",
              kind: "stage",
              name: "Subtitles",
              state: "retrying",
              reason: "Subtitle site answered 429",
              since: iso(now - 2 * 3_600_000),
              restarts: 2,
              stuck: false,
            },
            {
              key: "source:2",
              kind: "source",
              name: "Indexer B",
              state: "retrying",
              restarts: 1,
              stuck: false,
            },
          ],
        });
      case "/api/v1/home":
        return reply(200, {
          rows: [],
          owner: true,
          kid: false,
          arrived: [
            {
              key: "t12",
              kind: "movie",
              title_id: 12,
              name: "Conclave",
              year: 2024,
              href: "/title/12",
              at: iso(now - 5 * 3_600_000),
            },
          ],
          new_seasons: [
            {
              key: "t20s5",
              kind: "show",
              title_id: 20,
              name: "Ghosts",
              line: "Season 5 is here",
              href: "/title/20",
              season: 5,
              at: iso(now - 2 * 3_600_000),
            },
          ],
          following: [],
          soon: [],
          ask_progress: {},
          library: {
            movie: {
              titles: 412,
              parts: 412,
              items: 412,
              on_disk: 398,
              missing: 14,
              downloading: 1,
              size: 5.2e12,
            },
            show: {
              titles: 61,
              parts: 380,
              items: 5120,
              on_disk: 4990,
              missing: 130,
              downloading: 0,
              size: 9.8e12,
            },
          },
        });
      case "/api/v1/needs-decision":
        return reply(200, {
          count: 1,
          items: [
            {
              slot_id: 90,
              title_id: 30,
              kind: "movie",
              title: "Nosferatu",
              year: 2024,
              version: "HD",
              versions: 1,
              why: "ran_out",
              reason: "",
              has_copy: false,
              since: iso(now - 26 * 3_600_000),
            },
          ],
        });
      case "/api/v1/held":
        return reply(200, {
          limit: 5,
          offset: 0,
          total: 1,
          releases: [
            {
              id: 501,
              title_id: 31,
              title_name: "The Brutalist",
              name: "The.Brutalist.2024.1080p.WEB",
              state: "held",
              hold_until: iso(now + 6 * 3_600_000),
            },
          ],
        });
      case "/api/v1/reports":
        return reply(200, {
          open: 1,
          reports: [
            {
              id: 3,
              title_id: 12,
              title_name: "Conclave",
              title_kind: "movie",
              kind: "sound",
              kind_label: "No sound",
              state: "open",
              state_label: "Open",
              made_by: { id: 2, name: "Alex" },
              created_at: iso(now - 4 * 3_600_000),
              mine: false,
            },
            {
              id: 2,
              title_id: 9,
              title_name: "Arrival",
              kind: "subtitles",
              kind_label: "Subtitles",
              state: "fixed",
              made_by: { id: 3, name: "Sam" },
              created_at: iso(now - 90 * 3_600_000),
              mine: false,
            },
          ],
        });
      case "/api/v1/subtitles/missing":
        return reply(200, {
          missing: [],
          titles: [
            { id: 12, kind: "movie", name: "Conclave", count: 1 },
            { id: 20, kind: "show", name: "Ghosts", count: 3 },
          ],
          total: 4,
        });
      case "/api/v1/events":
        return reply(200, {
          limit: 10,
          offset: 0,
          total: 2,
          events: [
            {
              ID: 77,
              At: iso(now - 5 * 3_600_000),
              Kind: "import_done",
              Summary: "Imported Conclave (2024) in HD",
              TitleID: 12,
            },
            {
              ID: 76,
              At: iso(now - 6 * 3_600_000),
              Kind: "download_sent",
              Summary: "Sent Conclave (2024) to qBittorrent",
              TitleID: 12,
            },
          ],
        });
      case "/api/v1/media-servers":
        return reply(200, {
          media_servers: [
            {
              id: 1,
              kind: "plex",
              name: "Plex",
              enabled: true,
              url: "http://10.0.0.5:32400",
              token: "****",
              last_error: "",
              last_ok_at: iso(now - 600_000),
            },
          ],
        });
      case "/api/v1/jobs/active":
        return reply(200, {
          jobs: [
            {
              id: 900,
              kind: "refresh_metadata",
              label: "Refresh titles",
              state: "running",
              progress: 0.4,
              note: "164/410",
              queued_at: iso(now - 300_000),
              by_person: false,
            },
          ],
        });
      case "/api/v1/app/update":
        return reply(200, {
          on: true,
          feed: "",
          newer: true,
          latest: "1.3.27",
          link: "https://github.com/HolyArrs/HolyArrs/releases",
        });
      default:
        return reply(404, { error: "not found" });
    }
  };
  return { fetch: fetchImpl, reset() {} };
}
