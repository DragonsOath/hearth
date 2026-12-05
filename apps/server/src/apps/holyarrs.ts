import type { AppIssue, AppReport, HolyArrsDashboard } from "@dragon-control/core";
import { AppKeyError, AppUnreachableError, joinUrl, TIMEOUT_MS, worst, type Fetch } from "./http";

/**
 * HolyArrs (holyarrs.com): one app in place of Sonarr, Radarr, Lidarr, Prowlarr, Bazarr and Seerr.
 * Reads only, with a key of the read scope sent as X-Api-Key, from its documented JSON API under
 * /api/v1 (shapes checked against its source and openapi.json, 1.3.26). One panel for everything
 * HolyArrs watches (12-04, the owner: "one panel that monitors all their stuff"): /health,
 * /health/checks, /health/states, /health/disks, /home (library counts, arrivals), /asks,
 * /downloads/view, /needs-decision, /held, /reports, /subtitles/missing, /events, /media-servers,
 * /jobs/active, /app/update and /calendar. Backups need an admin key, so their health check
 * stands in for them.
 */

type Report = Omit<AppReport, "serviceId" | "checkedAt">;

interface Health {
  version?: string;
  uptime_s?: number;
  sources?: { name?: string; state?: string }[] | null;
  downloaders?: { name?: string; state?: string }[] | null;
}
interface Check {
  key?: string;
  kind?: string;
  subject?: string;
  state?: string;
  confirmed?: string;
  message?: string;
  since?: string;
}
interface Ask {
  id?: number;
  kind?: string;
  name?: string;
  year?: number;
  state?: string;
  season_words?: string;
  album_words?: string;
  asked_by?: { name?: string; display_name?: string };
  asked_at?: string;
}
interface Download {
  id?: number;
  phase?: string;
  title?: string;
  name?: string;
  year?: number;
  label?: string;
  text?: string;
  progress?: number;
  eta?: number;
  active?: boolean;
  downloader?: string;
}
interface CalendarRow {
  name?: string;
  year?: number;
  kind?: string;
  date?: string;
  timed?: boolean;
  season?: number;
  episode?: number;
  episode_name?: string;
}
interface Stage {
  key?: string;
  kind?: string;
  name?: string;
  state?: string;
  reason?: string;
  since?: string;
  stuck?: boolean;
}
interface HomeCard {
  kind?: string;
  name?: string;
  year?: number;
  line?: string;
  at?: string;
}
interface HomeLib {
  titles?: number;
  on_disk?: number;
  missing?: number;
  downloading?: number;
  size?: number;
}
interface Decision {
  title?: string;
  year?: number;
  why?: string;
  reason?: string;
  episode?: { season?: number; episode?: number } | null;
}
interface Held {
  title_name?: string;
  name?: string;
  hold_until?: string;
}
interface ReportRow {
  title_name?: string;
  where?: string;
  kind_label?: string;
  state?: string;
  made_by?: { name?: string; display_name?: string } | null;
  created_at?: string;
}
interface EventRow {
  At?: string;
  Summary?: string;
  title_name?: string;
  episode?: string;
}
interface MediaServer {
  name?: string;
  kind?: string;
  enabled?: boolean;
  last_error?: string;
}
interface Job {
  label?: string;
  state?: string;
  progress?: number;
  note?: string;
}
interface Disk {
  path?: string;
  label?: string;
  free_bytes?: number;
  total_bytes?: number;
}

async function get<T>(fetchImpl: Fetch, base: string, key: string, path: string): Promise<T> {
  let res: Awaited<ReturnType<Fetch>>;
  try {
    res = await fetchImpl(joinUrl(base, path), {
      headers: { "X-Api-Key": key, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new AppUnreachableError(
      `HolyArrs did not answer at ${base}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (res.status === 401)
    throw new AppKeyError("HolyArrs refused the API key. Make a new one under Settings > API.");
  if (res.status === 403)
    throw new AppKeyError(
      "HolyArrs' key can't read this. Make a key with the read scope under Settings > API.",
    );
  if (!res.ok)
    throw new AppUnreachableError(`HolyArrs answered ${res.status} for ${path.split("?")[0]}.`);
  return (await res.json()) as T;
}

/** A Source or Downloader's state in plain words, and whether it is a problem. */
function part(state: string | undefined): { ok: boolean; words: string } {
  switch (state) {
    case "enabled":
    case "ok":
    case undefined:
    case "":
      return { ok: true, words: "Working" };
    case "disabled":
      return { ok: true, words: "Turned off" };
    case "paused":
      return { ok: false, words: "Paused" };
    case "unreachable":
      return { ok: false, words: "Can't reach it" };
    case "auth_failed":
      return { ok: false, words: "Sign-in refused" };
    default:
      return { ok: false, words: state };
  }
}

const checkLevel = (c: Check) => c.confirmed || c.state;
const ACTIVE = new Set([
  "downloading",
  "stalled",
  "waiting",
  "paused",
  "importing",
  "waiting_to_import",
  "needs_a_decision",
  "failed",
]);
const PHASE: Record<string, string> = {
  waiting: "Waiting",
  downloading: "Downloading",
  stalled: "Stalled",
  paused: "Paused",
  failed: "Failed",
  waiting_to_import: "Waiting to import",
  importing: "Importing",
  needs_a_decision: "Needs a decision",
};
const titleOf = (d: Download) =>
  `${d.title || d.name || "A download"}${d.year && d.title ? ` (${d.year})` : ""}`;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

async function readAll(fetchImpl: Fetch, base: string, key: string, now: number) {
  const g = <T>(path: string) => get<T>(fetchImpl, base, key, path);
  const opt = <T>(path: string) => g<T>(path).catch(() => undefined);
  // The health feed decides whether HolyArrs answers at all; the rest are optional extras.
  const health = await g<Health>("/api/v1/health");
  const [
    checks,
    states,
    asks,
    downloads,
    calendar,
    disks,
    home,
    decisions,
    held,
    reports,
    subs,
    events,
    servers,
    jobs,
    update,
  ] = await Promise.all([
    opt<{ checks?: Check[] }>("/api/v1/health/checks"),
    opt<{ states?: Stage[] }>("/api/v1/health/states"),
    opt<{ asks?: Ask[]; counts?: { pending?: number; processing?: number; failed?: number } }>(
      "/api/v1/asks?limit=200",
    ),
    opt<{ downloads?: Download[] }>("/api/v1/downloads/view?limit=100"),
    opt<{ dates?: CalendarRow[] }>(
      `/api/v1/calendar?from=${day(now)}&to=${day(now + 8 * 86_400_000)}`,
    ),
    opt<{ disks?: Disk[] }>("/api/v1/health/disks"),
    opt<{ arrived?: HomeCard[]; new_seasons?: HomeCard[]; library?: Record<string, HomeLib> }>(
      "/api/v1/home",
    ),
    opt<{ count?: number; items?: Decision[] }>("/api/v1/needs-decision"),
    opt<{ total?: number; releases?: Held[] }>("/api/v1/held?limit=5"),
    opt<{ open?: number; reports?: ReportRow[] }>("/api/v1/reports"),
    opt<{ total?: number; titles?: unknown[] }>("/api/v1/subtitles/missing"),
    opt<{ events?: EventRow[] }>("/api/v1/events?limit=10"),
    opt<{ media_servers?: MediaServer[] }>("/api/v1/media-servers"),
    opt<{ jobs?: Job[] }>("/api/v1/jobs/active"),
    opt<{ newer?: boolean; latest?: string; link?: string }>("/api/v1/app/update"),
  ]);
  return {
    health,
    checks: checks?.checks ?? [],
    states: states?.states ?? [],
    asks,
    downloads,
    calendar,
    disks,
    home,
    decisions,
    held,
    reports,
    subs,
    events,
    servers,
    jobs,
    update,
  };
}

const WHY: Record<string, string> = {
  ran_out: "Ran out of releases to try",
  conflict: "Clashes with a copy you already have",
  not_replaced: "Didn't replace the copy you have",
  not_sent: "Couldn't be sent to the downloader",
};
const STAGE_KIND: Record<string, string> = {
  stage: "Part",
  source: "Source",
  downloader: "Downloader",
  subtitle_site: "Subtitle site",
  media_server: "Media server",
};

/** The Diagnostics read: version, problems, what it is busy with. */
export async function readHolyArrs(base: string, key: string, fetchImpl: Fetch): Promise<Report> {
  const d = await holyarrsDashboard(fetchImpl, base, key);
  const issues: AppIssue[] = [
    ...d.problems.map((p) => ({
      level: p.level,
      key: `check:${p.key}`,
      text: `${p.subject}: ${p.text}`,
      ...(p.since ? { since: p.since } : {}),
    })),
    ...(d.decisions.count
      ? [
          {
            level: "warning" as const,
            key: "needs-decision",
            text: `${d.decisions.count} download${d.decisions.count === 1 ? "" : "s"} need${d.decisions.count === 1 ? "s" : ""} a decision.`,
          },
        ]
      : []),
    ...(d.reports.count
      ? [
          {
            level: "warning" as const,
            key: "reports",
            text: `${d.reports.count} problem report${d.reports.count === 1 ? "" : "s"} still open.`,
          },
        ]
      : []),
    ...d.mediaServers
      .filter((m) => !m.ok)
      .map((m) => ({
        level: "warning" as const,
        key: `media-server:${m.name}`,
        text: `Media server ${m.name}: ${m.error ?? "not answering"}.`,
      })),
    ...d.parts
      .filter((p) => !p.ok)
      .map((p) => ({
        level: "warning" as const,
        key: `${p.kind}:${p.name}`,
        text: `${p.kind === "source" ? "Source" : "Downloader"} ${p.name}: ${p.state}.`,
      })),
  ];
  return {
    app: "holyarrs",
    ...(d.version ? { version: d.version } : {}),
    status: worst(issues),
    issues,
    facts: [
      { label: "Waiting for approval", value: String(d.totals.waiting) },
      { label: "Being fetched", value: String(d.totals.working) },
      { label: "Downloading now", value: String(d.totals.downloading) },
      ...(d.totals.failing ? [{ label: "Requests stuck", value: String(d.totals.failing) }] : []),
      ...d.library.map((l) => ({
        label: l.kind === "movie" ? "Movies" : l.kind === "show" ? "Shows" : "Artists",
        value: `${l.titles} (${l.missing} missing)`,
      })),
      ...(d.subtitles.missing
        ? [{ label: "Subtitles wanted", value: String(d.subtitles.missing) }]
        : []),
      ...(d.update ? [{ label: "Update", value: `${d.update.latest} is out` }] : []),
    ],
    activity: d.activity.map((a) => ({ ...(a.at ? { at: a.at } : {}), text: a.text })),
    queue: d.downloads.map((x) => ({
      title: x.title,
      status: PHASE[x.phase] ?? x.phase,
      ...(x.progressPct !== undefined ? { progressPct: x.progressPct } : {}),
      ...(x.downloader ? { via: x.downloader } : {}),
    })),
    connections: d.parts.map((p) => ({
      name: `${p.kind === "source" ? "Source" : "Downloader"}: ${p.name}`,
      ok: p.ok,
      detail: p.state,
    })),
  };
}

/** The panel's data. */
export async function holyarrsDashboard(
  fetchImpl: Fetch,
  base: string,
  key: string,
  now = Date.now(),
): Promise<HolyArrsDashboard> {
  const r = await readAll(fetchImpl, base, key, now);
  const asks = r.asks?.asks ?? [];
  const waiting = asks
    .filter((a) => a.state === "asked" && a.id !== undefined)
    .sort((a, b) => (a.asked_at ?? "").localeCompare(b.asked_at ?? ""));
  const rows = (r.downloads?.downloads ?? []).filter(
    (x) => x.id !== undefined && ACTIVE.has(x.phase ?? ""),
  );
  rows.sort((a, b) => Number(b.phase === "downloading") - Number(a.phase === "downloading"));
  const parts = [
    ...(r.health.sources ?? []).map((s) => ({ kind: "source" as const, s })),
    ...(r.health.downloaders ?? []).map((s) => ({ kind: "downloader" as const, s })),
  ].map(({ kind, s }) => {
    const p = part(s.state);
    return {
      kind,
      name: s.name || (kind === "source" ? "A source" : "A downloader"),
      ok: p.ok,
      state: p.words,
    };
  });
  const until = now + 7 * 86_400_000;
  const KINDS = new Set(["cinema", "digital", "physical", "episode", "album"]);
  return {
    app: "holyarrs",
    ...(r.health.version ? { version: r.health.version } : {}),
    ...(typeof r.health.uptime_s === "number" ? { uptimeS: r.health.uptime_s } : {}),
    totals: {
      waiting: r.asks?.counts?.pending ?? waiting.length,
      working: r.asks?.counts?.processing ?? 0,
      failing: r.asks?.counts?.failed ?? 0,
      downloading: rows.filter((x) => x.phase === "downloading").length,
    },
    problems: r.checks
      .filter((c) => checkLevel(c) === "warning" || checkLevel(c) === "error")
      .map((c) => ({
        key: c.key || c.kind || "check",
        level: checkLevel(c) === "error" ? ("error" as const) : ("warning" as const),
        subject: c.subject || c.kind || "HolyArrs",
        text: c.message || "Needs a look",
        ...(c.since && !c.since.startsWith("0001") ? { since: c.since } : {}),
      }))
      .concat(
        r.states
          .filter((x) => x.state === "failed" || x.state === "retrying" || x.stuck)
          // Sources and Downloaders are listed under parts already.
          .filter((x) => x.kind !== "source" && x.kind !== "downloader")
          .map((x) => ({
            key: `state:${x.key || x.name}`,
            level: x.state === "failed" ? ("error" as const) : ("warning" as const),
            subject: `${STAGE_KIND[x.kind ?? ""] ?? "Part"} ${x.name || x.key || ""}`.trim(),
            text:
              x.reason ||
              (x.stuck ? "Stuck" : x.state === "failed" ? "Stopped working" : "Retrying"),
            ...(x.since && !x.since.startsWith("0001") ? { since: x.since } : {}),
          })),
      )
      .sort((a, b) => Number(b.level === "error") - Number(a.level === "error")),
    parts,
    waiting: waiting.slice(0, 10).map((a) => ({
      id: a.id!,
      kind: a.kind === "show" || a.kind === "artist" ? a.kind : "movie",
      title: a.name || "A title",
      ...(a.year ? { year: a.year } : {}),
      ...(a.season_words || a.album_words ? { what: (a.season_words || a.album_words)! } : {}),
      by: a.asked_by?.display_name || a.asked_by?.name || "Someone",
      at: a.asked_at ?? new Date(0).toISOString(),
    })),
    downloads: rows.slice(0, 10).map((x) => ({
      id: x.id!,
      title: titleOf(x),
      phase: x.phase!,
      ...(x.text || x.label ? { text: (x.text || x.label)! } : {}),
      ...(typeof x.progress === "number"
        ? { progressPct: Math.round(Math.min(1, Math.max(0, x.progress)) * 100) }
        : {}),
      ...(typeof x.eta === "number" && x.eta > 0 ? { etaS: x.eta } : {}),
      ...(x.downloader ? { downloader: x.downloader } : {}),
    })),
    upcoming: (r.calendar?.dates ?? [])
      .filter(
        (c) =>
          c.date &&
          KINDS.has(c.kind ?? "") &&
          Date.parse(c.date) >= now - 86_400_000 &&
          Date.parse(c.date) < until,
      )
      .sort((a, b) => a.date!.localeCompare(b.date!))
      .slice(0, 12)
      .map((c) => ({
        title: `${c.name || "A title"}${c.year && c.kind !== "episode" ? ` (${c.year})` : ""}`,
        kind: c.kind as HolyArrsDashboard["upcoming"][number]["kind"],
        at: c.date!,
        timed: Boolean(c.timed),
        ...(c.kind === "episode" && typeof c.season === "number" && typeof c.episode === "number"
          ? {
              episode: {
                season: c.season,
                episode: c.episode,
                ...(c.episode_name ? { name: c.episode_name } : {}),
              },
            }
          : {}),
      })),
    disks: (r.disks?.disks ?? []).map((k) => ({
      path: k.path ?? "",
      label: k.label || k.path || "A disk",
      ...(typeof k.free_bytes === "number" && k.free_bytes >= 0 ? { freeBytes: k.free_bytes } : {}),
      ...(typeof k.total_bytes === "number" && k.total_bytes > 0
        ? { totalBytes: k.total_bytes }
        : {}),
    })),
    ...(r.update?.newer && r.update.latest
      ? { update: { latest: r.update.latest, ...(r.update.link ? { link: r.update.link } : {}) } }
      : {}),
    library: (["movie", "show", "artist"] as const)
      .filter((k) => r.home?.library?.[k])
      .map((k) => {
        const l = r.home!.library![k]!;
        return {
          kind: k,
          titles: l.titles ?? 0,
          onDisk: l.on_disk ?? 0,
          missing: l.missing ?? 0,
          downloading: l.downloading ?? 0,
          sizeBytes: l.size ?? 0,
        };
      }),
    arrived: [...(r.home?.new_seasons ?? []), ...(r.home?.arrived ?? [])]
      .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))
      .slice(0, 8)
      .map((c) => ({
        title: `${c.name || "A title"}${c.year ? ` (${c.year})` : ""}`,
        kind: c.kind ?? "movie",
        ...(c.line ? { line: c.line } : {}),
        ...(c.at ? { at: c.at } : {}),
      })),
    decisions: {
      count: r.decisions?.count ?? r.decisions?.items?.length ?? 0,
      items: (r.decisions?.items ?? []).slice(0, 5).map((x) => ({
        title: `${x.title || "A title"}${
          typeof x.episode?.season === "number" && typeof x.episode?.episode === "number"
            ? ` S${String(x.episode.season).padStart(2, "0")}E${String(x.episode.episode).padStart(2, "0")}`
            : x.year
              ? ` (${x.year})`
              : ""
        }`,
        why: x.reason || WHY[x.why ?? ""] || "Needs a choice",
      })),
    },
    held: {
      count: r.held?.total ?? r.held?.releases?.length ?? 0,
      items: (r.held?.releases ?? []).slice(0, 5).map((x) => ({
        title: x.title_name || "A title",
        release: x.name || "A release",
        ...(x.hold_until ? { until: x.hold_until } : {}),
      })),
    },
    reports: (() => {
      const open = (r.reports?.reports ?? []).filter((x) => x.state === "open");
      return {
        count: r.reports?.open ?? open.length,
        items: open.slice(0, 5).map((x) => ({
          title: `${x.title_name || "A title"}${x.where ? ` · ${x.where}` : ""}`,
          what: x.kind_label || "A problem",
          by: x.made_by?.display_name || x.made_by?.name || "Someone",
          ...(x.created_at ? { at: x.created_at } : {}),
        })),
      };
    })(),
    subtitles: { missing: r.subs?.total ?? 0, titles: r.subs?.titles?.length ?? 0 },
    activity: (r.events?.events ?? [])
      .filter((e) => e.Summary)
      .slice(0, 10)
      .map((e) => ({ ...(e.At ? { at: e.At } : {}), text: e.Summary! })),
    mediaServers: (r.servers?.media_servers ?? [])
      .filter((m) => m.enabled !== false)
      .map((m) => ({
        name: m.name || m.kind || "A media server",
        kind: m.kind ?? "plex",
        ok: !m.last_error,
        ...(m.last_error ? { error: m.last_error } : {}),
      })),
    jobs: (r.jobs?.jobs ?? []).slice(0, 6).map((j) => ({
      label: j.label || "A job",
      running: j.state === "running",
      ...(j.state === "running" && typeof j.progress === "number" && j.progress > 0
        ? { progressPct: Math.round(Math.min(1, j.progress) * 100) }
        : {}),
      ...(j.note ? { note: j.note } : {}),
    })),
  };
}
