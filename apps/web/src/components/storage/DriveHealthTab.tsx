import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  Gauge,
  HardDrive,
  Moon,
  OctagonAlert,
  RefreshCw,
  ShieldCheck,
  Thermometer,
} from "lucide-react";
import type {
  DriveHealthView,
  DriveHistoryPoint,
  DriveSign,
  SmartReport,
} from "@dragon-control/core";
import { api } from "../../data/api";
import { ago, tb } from "../../lib/format";
import { BlockerCard } from "../blockers/BlockerCard";
import { ApproveDialog, useApproveHere } from "../jobs/ApproveHere";
import { useCave } from "../shell/cave-context";
import { EmberMark } from "../ember/EmberMark";
import { Button, Skeleton, cx } from "../ui";
import { onPc, useStoragePc } from "./pc";

/**
 * Drive Health (Storage and Files): a card per drive with its verdict in plain words (Good,
 * Caution, Bad), its warning signs and how they moved, history graphs, and the drive actions you
 * approve (a quick self-test, a full surface test, and behind Advanced a read speed test). Read
 * through Hearth's admin helper, read-only; Hearth never opens a drive itself and never shows a
 * made-up health percentage. Status colors keep their meaning in every theme.
 */

const VERDICT = {
  healthy: {
    word: "Good",
    tone: "text-live",
    ring: "border-live/45 bg-live/10",
    Icon: CircleCheck,
  },
  warning: {
    word: "Caution",
    tone: "text-amber",
    ring: "border-amber/50 bg-amber/10",
    Icon: CircleAlert,
  },
  failing: {
    word: "Bad",
    tone: "text-alert",
    ring: "border-alert/55 bg-alert/10",
    Icon: OctagonAlert,
  },
  unknown: {
    word: "Unknown",
    tone: "text-muted",
    ring: "border-line-strong bg-raised/40",
    Icon: CircleHelp,
  },
} as const;

const SIGN_TONE: Record<DriveSign["tone"], string> = {
  good: "text-live",
  caution: "text-amber",
  bad: "text-alert",
};

const HOST = "this-host";

/** A drive by your name for it ("Film"); the system drive says so; otherwise its model. */
export function driveTitle(r: SmartReport, names: Record<string, string>) {
  const mine = (r.mounts ?? []).map((m) => names[m.replace(/\/+$/, "") || m]).filter(Boolean);
  if (mine.length) return mine.join(", ");
  if (r.mounts?.includes("/")) return "System drive";
  return r.model ?? r.device;
}

const years = (hours: number) => {
  const y = hours / 8766;
  return y >= 1
    ? `about ${y.toFixed(1)} years of running`
    : `${Math.round(hours / 24)} days of running`;
};

export function DriveHealthTab({
  names,
  volumes,
  renderFolder,
  fallback,
}: {
  names: Record<string, string>;
  volumes: { mount: string; usedTb: number; totalTb: number }[];
  /** A folder with your name for it, editable (the panel's own control). */
  renderFolder?: (mount: string) => React.ReactNode;
  /** Where SMART can't be read (Windows, the helper not set up): the drives as the system lists them. */
  fallback?: React.ReactNode;
}) {
  const pc = useStoragePc();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["storage-center", "drive-health", pc],
    queryFn: () => api<DriveHealthView>("GET", onPc(pc, "/api/storage-center/drive-health")),
    refetchInterval: (query) =>
      query.state.data?.reports.some((r) => r.testRunning) ? 20_000 : 5 * 60_000,
  });
  const [reading, setReading] = useState(false);
  const c = useApproveHere(HOST, "From Storage > Drive Health.", pc || undefined);
  const focus = useMemo(
    () =>
      typeof window === "undefined"
        ? null
        : new URLSearchParams(window.location.search).get("drive"),
    [],
  );
  const readAgain = async () => {
    setReading(true);
    try {
      await api("GET", onPc(pc, "/api/storage-center/drive-health?refresh=1"));
      await qc.invalidateQueries({ queryKey: ["storage-center"] });
    } finally {
      setReading(false);
    }
  };
  // A finished test or speed test shows on its card at once.
  useEffect(() => {
    if (c.job?.status === "succeeded" || c.job?.status === "failed")
      void qc.invalidateQueries({ queryKey: ["storage-center", "drive-health"] });
  }, [c.job?.status, qc]);

  if (q.isLoading) return <Skeleton className="h-72" />;
  if (q.error || !q.data)
    return (
      <p
        className="rounded-xl border border-amber/40 p-4 text-[0.86rem] text-amber"
        data-testid="drive-health-error"
      >
        Drive health could not be read right now: {q.error?.message ?? "no answer"}.
      </p>
    );
  const v = q.data;
  const counts = { healthy: 0, warning: 0, failing: 0, unknown: 0 };
  for (const r of v.reports) counts[r.verdict] += 1;
  const order = { failing: 0, warning: 1, unknown: 2, healthy: 3 } as const;
  const reports = [...v.reports].sort(
    (a, b) =>
      order[a.verdict] - order[b.verdict] ||
      driveTitle(a, names).localeCompare(driveTitle(b, names)),
  );

  return (
    <div className="space-y-4" data-testid="drive-health">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="text-[1.05rem] text-ink" data-testid="drive-health-summary">
            {v.reports.length === 0
              ? "No drives read yet"
              : [
                  counts.failing && (
                    <span key="b" className="text-alert">
                      {counts.failing} Bad
                    </span>
                  ),
                  counts.warning && (
                    <span key="c" className="text-amber">
                      {counts.warning} Caution
                    </span>
                  ),
                  counts.healthy && (
                    <span key="g" className="text-live">
                      {counts.healthy} Good
                    </span>
                  ),
                  counts.unknown && (
                    <span key="u" className="text-muted">
                      {counts.unknown} not read
                    </span>
                  ),
                ]
                  .filter(Boolean)
                  .flatMap((x, i) =>
                    i
                      ? [
                          <span key={`s${i}`} className="text-faint">
                            {" "}
                            ·{" "}
                          </span>,
                          x,
                        ]
                      : [x],
                  )}
            {v.reports.length > 0 && (
              <span className="text-muted">
                {" "}
                of {v.reports.length} drive{v.reports.length === 1 ? "" : "s"}
              </span>
            )}
          </h3>
          <p className="max-w-[70ch] text-[0.8rem] text-muted">
            Each drive's own health figures (SMART), read through Hearth's admin helper without
            changing anything. Hard drives have no single health percentage, so none is shown.
          </p>
        </div>
        <Button
          tone="outline"
          disabled={reading}
          onClick={() => void readAgain()}
          data-testid="drive-health-refresh"
        >
          <RefreshCw
            className={cx("h-4 w-4", reading && "animate-spin motion-reduce:animate-none")}
            aria-hidden
          />
          {reading ? "Reading…" : "Read drives again"}
        </Button>
      </div>

      {v.blocker && <BlockerCard blocker={v.blocker} serviceName="Drive Health" />}
      {v.monitor && <Monitor m={v.monitor} canSetUp={Boolean(v.actions?.monitor)} c={c} />}

      {reports.length === 0 && fallback}
      {reports.length > 0 && (
        <ul className="space-y-3">
          {reports.map((r) => (
            <DriveCard
              key={r.driveKey ?? r.device}
              r={r}
              names={names}
              volumes={volumes}
              history={r.driveKey ? (v.history?.[r.driveKey] ?? []) : []}
              speed={r.driveKey ? v.speed?.[r.driveKey] : undefined}
              actions={v.actions}
              focused={Boolean(focus && (focus === r.driveKey || focus === r.device))}
              c={c}
              renderFolder={renderFolder}
            />
          ))}
        </ul>
      )}
      {(c.error || c.approveError) && (
        <p className="text-[0.82rem] text-amber" data-testid="drive-action-error">
          {c.error ?? c.approveError?.message}
        </p>
      )}
      <ApproveDialog c={c} />
    </div>
  );
}

function Monitor({
  m,
  canSetUp,
  c,
}: {
  m: NonNullable<DriveHealthView["monitor"]>;
  canSetUp: boolean;
  c: ReturnType<typeof useApproveHere>;
}) {
  if (m.state === "unknown") return null;
  return (
    <div
      className={cx(
        "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-3 py-2 text-[0.82rem]",
        m.state === "on" ? "border-line" : "border-gold/35",
      )}
      data-testid="drive-monitor"
    >
      <ShieldCheck
        className={cx("h-4 w-4 shrink-0", m.state === "on" ? "text-live" : "text-gold")}
        aria-hidden
      />
      <span className="min-w-0 flex-1 text-muted">{m.words}</span>
      {m.state !== "on" && canSetUp && (
        <Button
          tone="outline"
          disabled={c.busy}
          onClick={() =>
            void c.propose(
              "storage-drive",
              { action: "monitor-setup" },
              "Install smartmontools and switch on smartd",
            )
          }
          data-testid="drive-monitor-setup"
        >
          {m.state === "missing" ? "Set up smartd" : "Switch smartd on"}
        </Button>
      )}
    </div>
  );
}

function Fact({
  label,
  children,
  tone,
}: {
  label: string;
  children: React.ReactNode;
  tone?: string;
}) {
  return (
    <>
      <dt className="text-faint">{label}</dt>
      <dd className={cx("min-w-0 break-words text-ink tabular-nums", tone)}>{children}</dd>
    </>
  );
}

function DriveCard({
  r,
  names,
  volumes,
  history,
  speed,
  actions,
  focused,
  c,
  renderFolder,
}: {
  renderFolder?: (mount: string) => React.ReactNode;
  r: SmartReport;
  names: Record<string, string>;
  volumes: { mount: string; usedTb: number; totalTb: number }[];
  history: DriveHistoryPoint[];
  speed?: NonNullable<DriveHealthView["speed"]>[string];
  actions: DriveHealthView["actions"];
  focused: boolean;
  c: ReturnType<typeof useApproveHere>;
}) {
  const cave = useCave();
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [focused]);
  const title = driveTitle(r, names);
  const v = VERDICT[r.asleep && r.verdict === "unknown" ? "unknown" : r.verdict];
  const space = volumes.filter((x) => r.mounts?.includes(x.mount));
  const used = space.reduce((n, x) => n + x.usedTb, 0);
  const total = space.reduce((n, x) => n + x.totalTb, 0);
  const worrying = r.signs?.filter((s) => s.tone !== "good") ?? [];
  const fine = r.signs?.filter((s) => s.tone === "good") ?? [];
  const summary = r.unavailable
    ? r.unavailable
    : worrying.length
      ? r.verdict === "failing"
        ? "Back up what's on it now, then replace it."
        : "Back up what's on it, then plan to replace it. Run a quick test to see if it finds more."
      : r.limited
        ? "Its own pass/fail check says it is fine."
        : "No warning signs in its own figures.";
  const plan = (action: string, label: string) =>
    void c.propose("storage-drive", { action, device: r.device }, `${label}: ${title}`);
  const testable = actions?.test && !r.limited && !r.unavailable;

  return (
    <li
      ref={ref}
      id={`drive-${(r.driveKey ?? r.device).replace(/[^A-Za-z0-9_-]/g, "_")}`}
      className={cx(
        "scroll-mt-4 rounded-2xl border bg-bg/40 p-3 @md:p-4",
        focused ? "border-gold ring-1 ring-gold/40" : "border-line",
      )}
      data-testid="drive-card"
      data-verdict={r.verdict}
    >
      <div className="flex flex-wrap items-start gap-3">
        <HardDrive className="mt-1 h-5 w-5 shrink-0 text-gold" aria-hidden />
        <div className="min-w-0 flex-1">
          <h4
            className="text-[1.05rem] leading-snug text-ink break-words"
            data-testid="drive-card-name"
          >
            {title}
          </h4>
          <p className="text-[0.76rem] text-faint break-words">
            {[
              r.model,
              r.connection &&
                `${r.connection}${r.via && r.connection === "USB" ? ` (${r.via.replace(/^USB \(|\)$/g, "")})` : ""}`,
              r.sizeBytes && tb(r.sizeBytes / 1e12),
              r.mounts?.join(", "),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <div
          className={cx("flex items-center gap-2 rounded-xl border px-3 py-1.5", v.ring)}
          data-testid="drive-verdict"
        >
          <v.Icon className={cx("h-5 w-5", v.tone)} aria-hidden />
          <span className={cx("text-[1.25rem] font-medium leading-none", v.tone)}>{v.word}</span>
        </div>
      </div>

      <p
        className={cx("mt-2 max-w-[75ch] text-[0.86rem]", worrying.length ? v.tone : "text-ink")}
        data-testid="drive-summary"
      >
        {r.asleep && (
          <Moon className="mr-1 inline h-3.5 w-3.5 align-[-2px] text-muted" aria-hidden />
        )}
        {summary}
      </p>
      {r.limited && (
        <p className="mt-1 max-w-[75ch] text-[0.8rem] text-muted" data-testid="drive-limited">
          {r.limited}
        </p>
      )}

      <div className="mt-3 grid gap-4 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
        <div className="space-y-3">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[0.82rem]">
            <Fact label="Temperature" tone={r.hot ? "text-amber" : undefined}>
              {r.temperatureC !== undefined ? (
                <span className="inline-flex items-center gap-1">
                  <Thermometer className="h-3.5 w-3.5 text-faint" aria-hidden />
                  {r.temperatureC} °C{r.hot ? ": running hot, give it more air" : ""}
                </span>
              ) : (
                "Not shared"
              )}
            </Fact>
            <Fact label="Powered on">
              {r.powerOnHours !== undefined
                ? `${r.powerOnHours.toLocaleString()} hours (${years(r.powerOnHours)})`
                : "Not shared"}
            </Fact>
            <Fact label="Power cycles">
              {r.powerCycles !== undefined ? r.powerCycles.toLocaleString() : "Not shared"}
            </Fact>
            {r.wearPercent !== undefined && <Fact label="Rated life used">{r.wearPercent}%</Fact>}
            <Fact label="How full">
              {total > 0
                ? `${Math.round((used / total) * 100)}% full, ${tb(total - used)} free of ${tb(total)}`
                : "No volume on it Hearth watches"}
            </Fact>
            <Fact label="Connection">{r.via ?? r.connection ?? "Not reported"}</Fact>
            {r.mounts?.length ? (
              <Fact label="Holds">
                <span className="flex flex-col gap-0.5">
                  {r.mounts.map((m) => (
                    <span key={m}>{renderFolder ? renderFolder(m) : m}</span>
                  ))}
                </span>
              </Fact>
            ) : null}
            <Fact label="Serial">{r.serial ?? "Not shared"}</Fact>
            <Fact label="Firmware">{r.firmware ?? "Not shared"}</Fact>
          </dl>

          {(worrying.length > 0 || fine.length > 0) && (
            <div data-testid="drive-signs">
              <h5 className="mb-1 text-[0.84rem] text-ink">Warning signs</h5>
              <ul className="space-y-1.5">
                {worrying.map((s) => (
                  <li key={s.key} className="text-[0.82rem]" data-testid="drive-sign">
                    <span className={cx("inline-flex items-start gap-1.5", SIGN_TONE[s.tone])}>
                      <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span>
                        <span className="sr-only">{s.tone === "bad" ? "Bad: " : "Caution: "}</span>
                        {s.words}
                      </span>
                    </span>
                    <span className="block pl-5 text-[0.76rem] text-muted">{s.meaning}</span>
                  </li>
                ))}
              </ul>
              {fine.length > 0 && (
                <p
                  className="mt-1 flex items-start gap-1.5 text-[0.8rem] text-muted"
                  data-testid="drive-clear"
                >
                  <CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-live" aria-hidden />
                  <span>{fine.map((s) => s.words.replace(/\.$/, "")).join(" · ")}.</span>
                </p>
              )}
            </div>
          )}
        </div>

        <History r={r} history={history} />
      </div>

      <div className="mt-3 space-y-2 border-t border-line pt-3" data-testid="drive-tests">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 text-[0.82rem] text-muted">
            {r.testRunning ? (
              <span className="text-ink" data-testid="drive-test-running">
                {r.testRunning.words}
              </span>
            ) : r.lastSelfTest ? (
              <>
                Last self-test ({r.lastSelfTest.kind.toLowerCase()}):{" "}
                <span className={r.lastSelfTest.passed ? "text-live" : "text-alert"}>
                  {r.lastSelfTest.result}
                </span>
                {r.lastSelfTest.atHours !== undefined
                  ? ` (at ${r.lastSelfTest.atHours.toLocaleString()} powered-on hours)`
                  : ""}
              </>
            ) : r.limited ? (
              "Self-tests can't be run through this enclosure."
            ) : (
              "No self-test on record."
            )}
          </span>
          {testable && !r.testRunning && (
            <>
              <Button
                tone="outline"
                disabled={c.busy}
                onClick={() => plan("test-short", "Quick self-test")}
                data-testid="drive-test-short"
              >
                <Activity className="h-4 w-4" aria-hidden /> Quick test
              </Button>
              <Button
                tone="outline"
                disabled={c.busy}
                onClick={() => plan("test-long", "Full surface test")}
                data-testid="drive-test-long"
              >
                <Gauge className="h-4 w-4" aria-hidden /> Full surface test
              </Button>
            </>
          )}
          {testable && r.testRunning && (
            <Button
              tone="outline"
              disabled={c.busy}
              onClick={() => plan("test-abort", "Stop the self-test")}
              data-testid="drive-test-abort"
            >
              Stop the test
            </Button>
          )}
        </div>
        {r.testRunning?.remainingPercent !== undefined && (
          <div
            className="h-1.5 overflow-hidden rounded-full bg-raised"
            role="progressbar"
            aria-label="Self-test progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={100 - r.testRunning.remainingPercent}
          >
            <div
              className="h-full rounded-full bg-gold"
              style={{ width: `${100 - r.testRunning.remainingPercent}%` }}
            />
          </div>
        )}
        {!testable && !r.limited && !r.unavailable && actions?.why && (
          <p className="text-[0.76rem] text-faint">{actions.why}</p>
        )}
        <p className="text-[0.76rem] text-faint">
          A quick test takes about 2 minutes; a full surface test reads the whole drive and can take
          many hours. The drive keeps working meanwhile and your files are not changed. Both need
          your approval.
        </p>
      </div>

      <details className="mt-2 rounded-lg border border-line px-3 py-2" data-testid="drive-raw">
        <summary className="cursor-pointer text-[0.82rem] text-ink">All of its figures</summary>
        <RawTable r={r} />
      </details>

      <details
        className="mt-2 rounded-lg border border-line px-3 py-2"
        data-testid="drive-advanced"
      >
        <summary className="cursor-pointer text-[0.82rem] text-ink">
          Advanced: read speed test
        </summary>
        <div className="mt-2 space-y-2 text-[0.8rem]">
          <p className="max-w-[75ch] text-muted">
            Reads 512 MB at the start, the middle and the end of the drive, straight from the drive
            (nothing is written). It takes a few minutes and slows the drive a little while it runs.
            A hard drive is fastest at its start.
          </p>
          {speed && (
            <p className="text-ink" data-testid="drive-speed-result">
              {speed.samples.map((s) => `${s.where} ${s.mbPerSecond} MB/s`).join(" · ")}
              <span className="text-faint">, measured {ago(speed.at)}</span>
            </p>
          )}
          {actions?.speed && !r.unavailable ? (
            <Button
              tone="outline"
              disabled={c.busy}
              onClick={() => plan("speed", "Read speed test")}
              data-testid="drive-speed"
            >
              <Gauge className="h-4 w-4" aria-hidden /> Run a speed test
            </Button>
          ) : (
            actions?.why && <p className="text-faint">{actions.why}</p>
          )}
        </div>
      </details>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.74rem] text-faint">
        <span>
          {r.device}, read {ago(r.readAt)} by Hearth's admin helper (read only)
        </span>
        <button
          type="button"
          className="inline-flex items-center gap-1 text-gold hover:underline"
          onClick={() =>
            cave.ask(
              `How is my ${title} drive (${r.device}, ${r.model ?? "unknown model"})? Drive Health says ${v.word}. Use drive_health to read it with its history, explain what its signs mean for my files, and suggest what to do. Investigate only.`,
            )
          }
          data-testid="drive-ask"
        >
          Ask Ember <EmberMark />
        </button>
      </div>
    </li>
  );
}

function RawTable({ r }: { r: SmartReport }) {
  if (!r.table?.length)
    return (
      <p className="mt-2 text-[0.8rem] text-muted">
        {r.limited ?? r.unavailable ?? "The drive shared no figures."}
      </p>
    );
  const ata = r.table.some((x) => x.id !== undefined);
  return (
    // Fits the card at any width (no sideways scrolling): on a narrow card, Worst and Threshold
    // tuck away and the drive's own value and raw figure stay.
    <div className="mt-2">
      <table
        className="w-full table-fixed text-left text-[0.76rem] tabular-nums"
        data-testid="drive-raw-table"
      >
        <thead className="text-faint">
          <tr>
            {ata && <th className="w-10 py-1 pr-2 font-normal">ID</th>}
            <th className="py-1 pr-2 font-normal">Figure</th>
            {ata && <th className="w-14 py-1 pr-2 text-right font-normal">Value</th>}
            {ata && (
              <th className="hidden w-14 py-1 pr-2 text-right font-normal @md:table-cell">Worst</th>
            )}
            {ata && (
              <th className="hidden w-20 py-1 pr-2 text-right font-normal @md:table-cell">
                Threshold
              </th>
            )}
            <th className="w-24 py-1 text-right font-normal">Raw</th>
          </tr>
        </thead>
        <tbody>
          {r.table.map((x) => (
            <tr
              key={`${x.id ?? ""}-${x.name}`}
              className={cx("border-t border-line", x.failed ? "text-alert" : "text-ink")}
            >
              {ata && <td className="py-1 pr-2 text-faint">{x.id}</td>}
              <td className="py-1 pr-2 break-words">{x.name}</td>
              {ata && <td className="py-1 pr-2 text-right">{x.value ?? ""}</td>}
              {ata && (
                <td className="hidden py-1 pr-2 text-right @md:table-cell">{x.worst ?? ""}</td>
              )}
              {ata && (
                <td className="hidden py-1 pr-2 text-right @md:table-cell">{x.threshold ?? ""}</td>
              )}
              <td className="py-1 text-right break-all">{x.raw}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The last 30 days: temperature always, each warning sign only when it ever counted something. */
function History({ r, history }: { r: SmartReport; history: DriveHistoryPoint[] }) {
  const pts = history.filter((p) => Date.parse(p.at) > 0);
  if (pts.length < 2)
    return (
      <p className="text-[0.8rem] text-muted" data-testid="drive-history-empty">
        Hearth reads each drive every 30 minutes (leaving sleeping drives asleep). Its graphs appear
        after a few readings.
      </p>
    );
  const series: {
    key: keyof DriveHistoryPoint;
    label: string;
    unit: string;
    limit?: number;
    always?: boolean;
  }[] = [
    {
      key: "temperatureC",
      label: "Temperature",
      unit: "°C",
      limit: r.rotational === false ? 70 : 50,
      always: true,
    },
    { key: "reallocated", label: "Bad spots", unit: "" },
    { key: "pending", label: "Unreadable spots", unit: "" },
    { key: "uncorrectable", label: "Lost spots", unit: "" },
    { key: "crcErrors", label: "Connection errors", unit: "" },
    { key: "mediaErrors", label: "Data errors", unit: "" },
    { key: "wearPercent", label: "Rated life used", unit: "%" },
  ];
  const shown = series.filter((s) => {
    const vals = pts.map((p) => p[s.key]).filter((x): x is number => typeof x === "number");
    if (!vals.length) return false;
    return s.always || Math.max(...vals) > 0;
  });
  const flat = series.filter(
    (s) => !shown.includes(s) && pts.some((p) => typeof p[s.key] === "number"),
  );
  return (
    <div className="space-y-3" data-testid="drive-history">
      {shown.map((s) => (
        <DriveChart
          key={s.key}
          label={s.label}
          unit={s.unit}
          limit={s.limit}
          points={pts}
          pick={(p) => p[s.key] as number | undefined}
        />
      ))}
      {flat.length > 0 && (
        <p className="text-[0.78rem] text-muted">
          Steady at 0 for the last{" "}
          {Math.max(
            1,
            Math.round((Date.parse(pts.at(-1)!.at) - Date.parse(pts[0]!.at)) / 86_400_000),
          )}{" "}
          days: {flat.map((s) => s.label.toLowerCase()).join(", ")}.
        </p>
      )}
    </div>
  );
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/**
 * One series over time: a 2px line, a hover crosshair that reads the value and time, the hot
 * limit dashed where it applies, and the latest, lowest and highest values in words beside it.
 */
function DriveChart({
  label,
  unit,
  limit,
  points,
  pick,
}: {
  label: string;
  unit: string;
  limit?: number;
  points: DriveHistoryPoint[];
  pick: (p: DriveHistoryPoint) => number | undefined;
}) {
  const [hover, setHover] = useState<number>();
  const W = 600;
  const H = 96;
  const data = points
    .map((p) => ({ t: Date.parse(p.at), v: pick(p), at: p.at }))
    .filter((p): p is { t: number; v: number; at: string } => typeof p.v === "number");
  if (data.length < 2) return null;
  const t0 = data[0]!.t;
  const t1 = data.at(-1)!.t;
  const vals = data.map((p) => p.v);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  // The hot line is drawn when it is near enough to matter, without flattening the line.
  const top = limit !== undefined && limit > hi && limit - hi <= 15 ? limit : hi;
  const bottom = unit === "°C" ? Math.max(0, Math.min(lo, top) - 5) : 0;
  const span = Math.max(1, top - bottom);
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => H - 6 - ((v - bottom) / span) * (H - 14);
  const line = data.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const latest = data.at(-1)!;
  const h = hover !== undefined ? data[hover] : undefined;
  const fmt = (n: number) => `${n.toLocaleString()}${unit === "%" ? "%" : unit ? ` ${unit}` : ""}`;
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = t0 + ((e.clientX - box.left) / box.width) * (t1 - t0);
    let best = 0;
    for (let i = 1; i < data.length; i++)
      if (Math.abs(data[i]!.t - t) < Math.abs(data[best]!.t - t)) best = i;
    setHover(best);
  };
  return (
    <figure data-testid="drive-chart">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3 text-[0.8rem]">
        <span className="text-ink">{label}</span>
        <span className="text-faint tabular-nums" aria-live="polite">
          {h
            ? `${fmt(h.v)} at ${when(h.at)}`
            : `now ${fmt(latest.v)} · low ${fmt(lo)} · high ${fmt(hi)}`}
        </span>
      </figcaption>
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="h-24 w-full touch-none rounded-lg border border-line bg-bg/50"
          role="img"
          aria-label={`${label} from ${day(data[0]!.at)} to ${day(latest.at)}: now ${fmt(latest.v)}, lowest ${fmt(lo)}, highest ${fmt(hi)}.`}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(undefined)}
        >
          {limit !== undefined && limit <= top && (
            <line
              x1={0}
              x2={W}
              y1={y(limit)}
              y2={y(limit)}
              className="stroke-amber/60"
              strokeDasharray="5 4"
              vectorEffect="non-scaling-stroke"
            />
          )}
          <polyline
            points={line}
            fill="none"
            className="stroke-gold"
            strokeWidth={2}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          {h && (
            <>
              <line
                x1={x(h.t)}
                x2={x(h.t)}
                y1={0}
                y2={H}
                className="stroke-line-strong"
                vectorEffect="non-scaling-stroke"
              />
              <circle
                cx={x(h.t)}
                cy={y(h.v)}
                r={3.5}
                className="fill-gold stroke-bg"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
            </>
          )}
        </svg>
      </div>
      <div className="mt-0.5 flex justify-between text-[0.7rem] text-faint">
        <span>{day(data[0]!.at)}</span>
        {limit !== undefined && limit <= top && <span>dashed: running hot from {limit} °C</span>}
        <span>{day(latest.at)}</span>
      </div>
    </figure>
  );
}
