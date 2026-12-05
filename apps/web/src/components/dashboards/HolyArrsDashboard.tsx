import type { HolyArrsDashboard as Data } from "@dragon-control/core";
import { useDashboard } from "../../data/dashboards";
import { ago, bytes } from "../../lib/format";
import { Skeleton, cx } from "../ui";

/**
 * HolyArrs from Hearth, one panel for everything it watches (12-04, the owner: "one panel that
 * monitors all their stuff"): what needs someone (requests, problems, decisions, reports), the
 * library, downloads, what arrived and what is coming, subtitles, media servers, jobs, disks and
 * updates. Reads only; acting stays in HolyArrs for now.
 */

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
const KIND: Record<Data["upcoming"][number]["kind"], string> = {
  episode: "New episode",
  cinema: "In cinemas",
  digital: "Out digitally",
  physical: "Out on disc",
  album: "New album",
};

const minutes = (s: number) =>
  s >= 3600
    ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`
    : `${Math.max(1, Math.round(s / 60))} min`;

function when(at: string, timed: boolean) {
  const d = new Date(at);
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(timed ? { hour: "numeric", minute: "2-digit" } : { timeZone: "UTC" }),
  });
}

const code = (s: number, e: number) =>
  `S${String(s).padStart(2, "0")}E${String(e).padStart(2, "0")}`;

function Section({
  label,
  children,
  testId,
}: {
  label: string;
  children: React.ReactNode;
  testId: string;
}) {
  return (
    <div className="rounded-xl border border-line bg-bg/50 p-3" data-testid={testId}>
      <p className="mb-1 text-[0.72rem] tracking-wide text-faint uppercase">{label}</p>
      {children}
    </div>
  );
}

export function HolyArrsDashboard({ serviceId, name }: { serviceId: string; name: string }) {
  const q = useDashboard(serviceId, true, 30_000);
  const d: Data | undefined = q.data?.data?.app === "holyarrs" ? q.data.data : undefined;
  if (q.isLoading) return <Skeleton className="h-64" />;
  if (q.error)
    return (
      <p className="text-[0.88rem] text-alert">
        Could not read {name}: {q.error.message}
      </p>
    );
  if (q.data?.error)
    return (
      <div
        className="rounded-xl border border-amber/40 p-4 text-[0.88rem]"
        data-testid="holyarrs-error"
      >
        <p className="text-amber">{name} could not be read right now.</p>
        <p className="mt-1 text-muted">{q.data.error.message}</p>
      </div>
    );
  if (!d) return null;
  const broken = d.parts.filter((p) => !p.ok);
  const badServers = d.mediaServers.filter((m) => !m.ok);
  const KINDS = { movie: "Movies", show: "Shows", artist: "Music" } as const;
  return (
    <section
      className="@container space-y-4"
      data-testid="holyarrs-dashboard"
      aria-label={`${name}: overview`}
    >
      {d.update && (
        <p
          className="rounded-xl border border-gold/40 px-3 py-2 text-[0.84rem] text-gold"
          data-testid="holyarrs-update"
        >
          HolyArrs {d.update.latest} is out (this one is {d.version ?? "older"}).
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 @md:grid-cols-4">
        {(
          [
            [
              "Waiting",
              d.totals.waiting,
              "for approval",
              "holyarrs-waiting-count",
              d.totals.waiting > 0,
            ],
            ["Being fetched", d.totals.working, "approved requests", undefined, false],
            ["Downloading", d.totals.downloading, "right now", "holyarrs-downloading-count", false],
            [
              "Stuck",
              d.totals.failing,
              d.totals.failing ? "won't arrive on their own" : "none",
              undefined,
              d.totals.failing > 0,
            ],
          ] as const
        ).map(([label, value, sub, testId, warn]) => (
          <div key={label} className="stat-tile rounded-xl border border-line bg-bg/50 p-3">
            <p className="text-[0.72rem] tracking-wide text-faint uppercase">{label}</p>
            <p
              className={cx("stat-value text-ink tabular", warn && "text-amber")}
              data-testid={testId}
            >
              {value}
            </p>
            <p className="text-[0.74rem] text-faint">{sub}</p>
          </div>
        ))}
      </div>

      {d.library.length > 0 && (
        <div className="grid grid-cols-1 gap-3 @md:grid-cols-3" data-testid="holyarrs-library">
          {d.library.map((l) => (
            <div key={l.kind} className="rounded-xl border border-line bg-bg/50 p-3">
              <p className="text-[0.72rem] tracking-wide text-faint uppercase">{KINDS[l.kind]}</p>
              <p className="stat-value text-ink tabular">{l.titles}</p>
              <p className="text-[0.74rem] text-faint">
                <span className={cx(l.missing > 0 && "text-amber")}>{l.missing} missing</span>
                {l.downloading ? ` · ${l.downloading} downloading` : ""} · {bytes(l.sizeBytes)}
              </p>
            </div>
          ))}
        </div>
      )}

      {(d.problems.length > 0 ||
        broken.length > 0 ||
        badServers.length > 0 ||
        d.decisions.count > 0 ||
        d.reports.count > 0) && (
        <Section label="Needs a look" testId="holyarrs-problems">
          <ul className="divide-y divide-line">
            {d.problems.map((p) => (
              <li key={p.key} className="py-2 text-[0.84rem]" data-testid="holyarrs-problem">
                <span className={p.level === "error" ? "text-alert" : "text-amber"}>
                  {p.subject}
                </span>
                <span className="text-muted">: {p.text}</span>
                {p.since && <span className="text-faint"> · since {ago(p.since)}</span>}
              </li>
            ))}
            {d.decisions.items.map((x, i) => (
              <li
                key={`decide-${i}`}
                className="py-2 text-[0.84rem]"
                data-testid="holyarrs-decision"
              >
                <span className="text-amber">Needs a decision: {x.title}</span>
                <span className="text-muted">: {x.why}</span>
              </li>
            ))}
            {d.decisions.count > d.decisions.items.length && (
              <li className="py-2 text-[0.8rem] text-faint">
                {d.decisions.count - d.decisions.items.length} more need a decision.
              </li>
            )}
            {d.reports.items.map((x, i) => (
              <li key={`report-${i}`} className="py-2 text-[0.84rem]" data-testid="holyarrs-report">
                <span className="text-amber">Reported: {x.what}</span>
                <span className="text-muted">
                  {" "}
                  on {x.title} · by {x.by}
                  {x.at ? ` ${ago(x.at)}` : ""}
                </span>
              </li>
            ))}
            {badServers.map((m) => (
              <li
                key={`server-${m.name}`}
                className="py-2 text-[0.84rem]"
                data-testid="holyarrs-server-problem"
              >
                <span className="text-amber">Media server {m.name}</span>
                <span className="text-muted">: {m.error ?? "not answering"}</span>
              </li>
            ))}
            {broken.map((p) => (
              <li
                key={`${p.kind}:${p.name}`}
                className="py-2 text-[0.84rem]"
                data-testid="holyarrs-part"
              >
                <span className="text-amber">
                  {p.kind === "source" ? "Source" : "Downloader"} {p.name}
                </span>
                <span className="text-muted">: {p.state}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <div className="grid gap-3 @2xl:grid-cols-2">
        <Section label={`Waiting for approval · ${d.totals.waiting}`} testId="holyarrs-asks">
          {d.waiting.length === 0 ? (
            <p className="py-1 text-[0.84rem] text-muted">Nobody is waiting.</p>
          ) : (
            <ul className="divide-y divide-line">
              {d.waiting.map((a) => (
                <li
                  key={a.id}
                  className="py-2"
                  data-testid="holyarrs-ask"
                  data-capture-item
                  data-capture-label={a.title}
                >
                  <p className="text-[0.88rem] break-words text-ink">
                    {a.title}
                    {a.year ? ` (${a.year})` : ""}
                  </p>
                  <p className="text-[0.76rem] text-muted">
                    {a.kind === "show" ? "Show" : a.kind === "artist" ? "Music" : "Movie"}
                    {a.what ? ` · ${a.what}` : ""} · asked by {a.by} {ago(a.at)}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {d.waiting.length > 0 && (
            <p className="pt-1 text-[0.74rem] text-faint">Approve or turn them down in HolyArrs.</p>
          )}
        </Section>

        <Section label="Downloads" testId="holyarrs-downloads">
          {d.downloads.length === 0 ? (
            <p className="py-1 text-[0.84rem] text-muted">Nothing downloading.</p>
          ) : (
            <ul className="divide-y divide-line">
              {d.downloads.map((x) => (
                <li key={x.id} className="space-y-1 py-2" data-testid="holyarrs-download">
                  <p className="text-[0.88rem] break-words text-ink">{x.title}</p>
                  <p className="text-[0.76rem] text-muted">
                    <span
                      className={cx(
                        (x.phase === "failed" || x.phase === "stalled") && "text-amber",
                      )}
                    >
                      {PHASE[x.phase] ?? x.phase}
                    </span>
                    {x.progressPct !== undefined ? ` · ${x.progressPct}%` : ""}
                    {x.etaS ? ` · about ${minutes(x.etaS)} left` : ""}
                    {x.downloader ? ` · ${x.downloader}` : ""}
                  </p>
                  {x.progressPct !== undefined && (
                    <div className="h-1.5 overflow-hidden rounded-full bg-line" aria-hidden>
                      <div
                        className="h-full rounded-full bg-gold"
                        style={{ width: `${x.progressPct}%` }}
                      />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section label="This week" testId="holyarrs-upcoming">
          {d.upcoming.length === 0 ? (
            <p className="py-1 text-[0.84rem] text-muted">
              Nothing airs or comes out in the next 7 days.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {d.upcoming.map((u, i) => (
                <li
                  key={`${u.title}-${u.at}-${i}`}
                  className="py-2"
                  data-testid="holyarrs-upcoming-item"
                >
                  <p className="text-[0.88rem] break-words text-ink">{u.title}</p>
                  <p className="text-[0.76rem] text-muted">
                    {KIND[u.kind]}
                    {u.episode
                      ? ` · ${code(u.episode.season, u.episode.episode)}${u.episode.name ? ` · ${u.episode.name}` : ""}`
                      : ""}
                    {" · "}
                    {when(u.at, u.timed)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section label="Disks" testId="holyarrs-disks">
          {d.disks.length === 0 ? (
            <p className="py-1 text-[0.84rem] text-muted">HolyArrs didn't report its disks.</p>
          ) : (
            <ul className="divide-y divide-line">
              {d.disks.map((k) => {
                const pct =
                  k.freeBytes !== undefined && k.totalBytes
                    ? Math.round((k.freeBytes / k.totalBytes) * 100)
                    : undefined;
                return (
                  <li
                    key={k.path || k.label}
                    className="py-2 text-[0.84rem]"
                    data-testid="holyarrs-disk"
                  >
                    <span className="text-ink">{k.label}</span>
                    <span
                      className={cx("text-muted", pct !== undefined && pct < 10 && "text-amber")}
                    >
                      {k.freeBytes !== undefined
                        ? ` · ${bytes(k.freeBytes)} free${k.totalBytes ? ` of ${bytes(k.totalBytes)}` : ""}`
                        : " · free space unknown"}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
        <Section label="Arrived lately" testId="holyarrs-arrived">
          {d.arrived.length === 0 ? (
            <p className="py-1 text-[0.84rem] text-muted">Nothing new lately.</p>
          ) : (
            <ul className="divide-y divide-line">
              {d.arrived.map((a, i) => (
                <li key={`${a.title}-${i}`} className="py-2" data-testid="holyarrs-arrived-item">
                  <p className="text-[0.88rem] break-words text-ink">{a.title}</p>
                  <p className="text-[0.76rem] text-muted">
                    {a.line ??
                      (a.kind === "show" ? "Show" : a.kind === "artist" ? "Music" : "Movie")}
                    {a.at ? ` · ${ago(a.at)}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section label="What it did lately" testId="holyarrs-activity">
          {d.activity.length === 0 ? (
            <p className="py-1 text-[0.84rem] text-muted">Nothing recorded yet.</p>
          ) : (
            <ul className="divide-y divide-line">
              {d.activity.map((a, i) => (
                <li key={i} className="py-1.5 text-[0.82rem]" data-testid="holyarrs-activity-item">
                  <span className="text-ink">{a.text}</span>
                  {a.at && <span className="text-faint"> · {ago(a.at)}</span>}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section label="Working on" testId="holyarrs-jobs">
          {d.jobs.length === 0 && d.held.count === 0 ? (
            <p className="py-1 text-[0.84rem] text-muted">Nothing running.</p>
          ) : (
            <ul className="divide-y divide-line">
              {d.jobs.map((j, i) => (
                <li key={`job-${i}`} className="py-1.5 text-[0.82rem]" data-testid="holyarrs-job">
                  <span className="text-ink">{j.label}</span>
                  <span className="text-muted">
                    {j.running
                      ? j.progressPct !== undefined
                        ? ` · ${j.progressPct}%`
                        : " · running"
                      : " · queued"}
                    {j.note ? ` · ${j.note}` : ""}
                  </span>
                </li>
              ))}
              {d.held.items.map((h, i) => (
                <li key={`held-${i}`} className="py-1.5 text-[0.82rem]" data-testid="holyarrs-held">
                  <span className="text-ink">Holding a release for {h.title}</span>
                  <span className="text-muted">
                    {h.until ? ` until ${when(h.until, true)}` : ""} · {h.release}
                  </span>
                </li>
              ))}
              {d.held.count > d.held.items.length && (
                <li className="py-1.5 text-[0.8rem] text-faint">
                  {d.held.count - d.held.items.length} more held.
                </li>
              )}
            </ul>
          )}
        </Section>

        <Section label="Subtitles and media servers" testId="holyarrs-extras">
          <p className="py-1 text-[0.84rem]" data-testid="holyarrs-subtitles">
            <span className="text-ink">Subtitles wanted: </span>
            <span className={cx("text-muted", d.subtitles.missing > 0 && "text-amber")}>
              {d.subtitles.missing
                ? `${d.subtitles.missing} for ${d.subtitles.titles} title${d.subtitles.titles === 1 ? "" : "s"}`
                : "none"}
            </span>
          </p>
          {d.mediaServers.length === 0 ? (
            <p className="py-1 text-[0.84rem] text-muted">No media server linked.</p>
          ) : (
            d.mediaServers.map((m) => (
              <p key={m.name} className="py-1 text-[0.84rem]" data-testid="holyarrs-server">
                <span className="text-ink">{m.name}: </span>
                <span className={m.ok ? "text-live" : "text-amber"}>
                  {m.ok ? "told about new files" : (m.error ?? "not answering")}
                </span>
              </p>
            ))
          )}
        </Section>
      </div>

      <p className="text-[0.74rem] text-faint" data-testid="holyarrs-version">
        HolyArrs {d.version ?? ""}
        {d.parts.length
          ? ` · ${d.parts.filter((p) => p.kind === "source").length} sources, ${d.parts.filter((p) => p.kind === "downloader").length} downloaders`
          : ""}
      </p>
    </section>
  );
}
