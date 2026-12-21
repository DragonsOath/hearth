import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import {
  ACTIONS,
  type DriveHealthView,
  type DriveHistoryPoint,
  type DriveSign,
  type JobStepInput,
  type SmartReport,
  THIS_HOST,
} from "@dragon-control/core";
import { and, asc, eq, gte, lt } from "drizzle-orm";
import type { Elevation } from "../admin/elevation";
import type { DbHandle } from "../db/client";
import type { PlannedStep, StepOutcome, StepRun } from "../jobs/operations";
import * as t from "../db/schema";
import { getSetting, setSetting } from "../store/settings";
import type { LayoutNode } from "./center";
import { HOT_HDD_C, HOT_SSD_C, type SmartReader } from "./smart";

/**
 * Drive Health (Storage and Files, Drive Health tab): every drive's SMART verdict in plain words,
 * its warning signs with how they moved, history graphs, and the drive actions the owner approves
 * (a self-test, a read-only speed test, setting up smartd). Reads go through the admin helper's
 * read-only drive.health.read; Hearth's own account never opens a drive. The actions are plan
 * steps (storage-drive), approved by the owner and signed with their passkey like every root
 * action.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** One sample per drive per half hour; after two weeks one a day; gone after two years. */
export const SAMPLE_EVERY_MS = 30 * MIN;
const THIN_AFTER_MS = 14 * DAY;
const KEEP_MS = 730 * DAY;
/** What the cards compare with: a week ago. */
const TREND_MS = 7 * DAY;
/** The graphs: the last 30 days, at most this many points per drive. */
const GRAPH_DAYS = 30;
const GRAPH_POINTS = 240;

type Exec = (cmd: string, args: string[]) => Promise<{ code: number; out: string }>;

const realExec: Exec = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 15_000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      const code =
        error && typeof (error as { code?: unknown }).code === "number"
          ? ((error as { code: number }).code as number)
          : error
            ? 1
            : 0;
      resolve({ code, out: String(stdout ?? "") });
    });
  });

/** The step's own words for a drive action. */
const ACTION_WORDS: Record<DriveAction, string> = {
  "test-short": "Run the drive's quick self-test (about 2 minutes)",
  "test-long": "Run the drive's full surface test (hours; the drive keeps working meanwhile)",
  "test-abort": "Stop the self-test running on the drive",
  speed: "Run a read speed test (reads only, a few minutes)",
  "monitor-setup": "Install smartmontools and switch on smartd, the system's own drive monitor",
};

export type DriveAction = "test-short" | "test-long" | "test-abort" | "speed" | "monitor-setup";
const DRIVE_ACTIONS = Object.keys(ACTION_WORDS) as DriveAction[];

/** The admin helper's request for a drive action: what the owner's passkey signs, exactly. */
export function driveRequest(
  action: DriveAction,
  device?: string,
): { op: "drive.test" | "drive.speed" | "drive.monitor"; params: Record<string, unknown> } {
  if (action === "monitor-setup") return { op: "drive.monitor", params: {} };
  if (action === "speed") return { op: "drive.speed", params: { device } };
  return {
    op: "drive.test",
    params: {
      device,
      test: action === "test-short" ? "short" : action === "test-long" ? "long" : "abort",
    },
  };
}

const DEVICE = /^\/dev\/(sd[a-z]{1,3}|nvme\d{1,2}n\d{1,2}|vd[a-z]{1,2}|hd[a-z])$/;

/** One sample's figures from a report (only what the graphs and trends use). */
function sampleOf(r: SmartReport) {
  const raw = (id: number) => r.attributes.find((a) => a.id === id)?.value;
  return {
    verdict: r.verdict,
    temperatureC: r.temperatureC ?? null,
    powerOnHours: r.powerOnHours ?? null,
    powerCycles: r.powerCycles ?? null,
    reallocated: raw(5) ?? null,
    pending: raw(197) ?? null,
    uncorrectable: raw(198) ?? null,
    crcErrors: raw(199) ?? null,
    mediaErrors: r.mediaErrors ?? null,
    wearPercent: r.wearPercent ?? null,
    kernelErrors: r.kernel?.errors ?? null,
  };
}

const SIGN_COLUMN: Partial<Record<DriveSign["key"], keyof DriveHistoryPoint>> = {
  reallocated: "reallocated",
  pending: "pending",
  uncorrectable: "uncorrectable",
  crc: "crcErrors",
  media: "mediaErrors",
  wear: "wearPercent",
};

const dayWords = (iso: string, now: number) => {
  const days = Math.round((now - Date.parse(iso)) / DAY);
  if (days >= 6 && days <= 8) return "last week";
  if (days <= 1) return "yesterday";
  return `on ${new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
};

/**
 * The signs with how they moved since a week ago (or Hearth's oldest sample if newer), and new
 * connection errors made a Caution (old ones are history: a cable already replaced).
 */
export function withTrends(r: SmartReport, history: DriveHistoryPoint[], now: number): SmartReport {
  if (!r.signs?.length || !history.length) return r;
  const target = now - TREND_MS;
  const before = history.filter((p) => Date.parse(p.at) <= target).at(-1);
  const oldest = history[0]!;
  const then = before ?? (now - Date.parse(oldest.at) >= DAY ? oldest : undefined);
  if (!then) return r;
  let verdict = r.verdict;
  const reasons = [...r.reasons];
  const signs = r.signs.map((s) => {
    const col = SIGN_COLUMN[s.key];
    const was = col ? (then[col] as number | undefined) : undefined;
    if (was === undefined || was === null || was === s.value) return s;
    const when = dayWords(then.at, now);
    const moved =
      s.value > was
        ? `up from ${was.toLocaleString("en-US")} ${when}`
        : `down from ${was.toLocaleString("en-US")} ${when}`;
    const base = s.words.replace(/\.$/, "");
    if (s.key === "crc" && s.value > was) {
      const fresh = s.value - was;
      if (verdict === "healthy") verdict = "warning";
      reasons.push(
        `${fresh.toLocaleString("en-US")} new connection error${fresh === 1 ? "" : "s"} since ${when === "last week" ? "last week" : when.replace(/^on /, "")}: check the cable or the enclosure.`,
      );
      return {
        ...s,
        tone: "caution" as const,
        was,
        wasAt: then.at,
        words: `${base}, up from ${was.toLocaleString("en-US")} ${when}.`,
      };
    }
    return { ...s, was, wasAt: then.at, words: `${base}, ${moved}.` };
  });
  return { ...r, signs, verdict, reasons };
}

/** smartd's attribute logs (attrlog.MODEL-SERIAL.ata.csv), readable by everyone: older history. */
export function parseAttrlog(text: string): DriveHistoryPoint[] {
  const out: DriveHistoryPoint[] = [];
  for (const line of text.split("\n")) {
    const parts = line.split(";").map((p) => p.trim());
    const at = parts[0];
    if (!at || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(at)) continue;
    const raw = new Map<number, number>();
    for (let i = 1; i + 2 < parts.length; i += 3) {
      const id = Number(parts[i]);
      const value = Number(parts[i + 2]);
      if (Number.isInteger(id) && Number.isFinite(value)) raw.set(id, value);
    }
    // A bridge that blanks SMART leaves only the time: nothing to learn from those lines.
    if (!raw.size) continue;
    const temp = raw.get(194);
    out.push({
      at: new Date(at.replace(" ", "T")).toISOString(),
      verdict: "unknown",
      ...(temp !== undefined ? { temperatureC: temp & 0xff } : {}),
      ...(raw.has(5) ? { reallocated: raw.get(5) } : {}),
      ...(raw.has(197) ? { pending: raw.get(197) } : {}),
      ...(raw.has(198) ? { uncorrectable: raw.get(198) } : {}),
      ...(raw.has(199) ? { crcErrors: raw.get(199) } : {}),
      ...(raw.has(9) ? { powerOnHours: (raw.get(9) ?? 0) & 0xffffffff } : {}),
    });
  }
  return out;
}

export class DriveHealthService {
  private lastSample = 0;
  private importedAt = 0;

  constructor(
    private readonly handle: DbHandle,
    private readonly reader: SmartReader,
    private readonly layout: () => Promise<LayoutNode[]>,
    private readonly elevation?: Elevation,
    private readonly opts: {
      now?: () => number;
      exec?: Exec;
      /** smartd's log folder (tests stand in). */
      attrlogDir?: string;
      platform?: NodeJS.Platform;
      /** A simulated machine (demo and browser tests): its smartd and its seeded history. */
      sample?: {
        monitor(): NonNullable<DriveHealthView["monitor"]>;
        seed(handle: DbHandle): Promise<void>;
      };
    } = {},
  ) {}

  private seeded = false;

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  private exec(cmd: string, args: string[]) {
    return (this.opts.exec ?? realExec)(cmd, args);
  }

  /** Each drive's report with its trends, its history, smartd's state and the actions on offer. */
  async view(refresh = false): Promise<DriveHealthView> {
    if (this.opts.sample && !this.seeded) {
      this.seeded = true;
      await this.opts.sample.seed(this.handle);
    }
    const blocker = await this.reader.blocker();
    const [monitor, actions] = await Promise.all([this.monitor(), this.actions()]);
    if (blocker) return { reports: [], blocker, monitor, actions };
    const reports = await this.reader.read(await this.layout(), refresh);
    if (refresh || this.now() - this.lastSample >= SAMPLE_EVERY_MS) await this.record(reports);
    const history = await this.history(reports);
    const now = this.now();
    const speed = (await getSetting(this.handle.db, "drive_speed")) ?? {};
    return {
      reports: reports.map((r) => (r.driveKey ? withTrends(r, history[r.driveKey] ?? [], now) : r)),
      monitor,
      actions,
      history,
      speed,
    };
  }

  /** The last reading of each drive, without touching any drive (Ember's context). */
  cached(): SmartReport[] {
    return this.reader.cached();
  }

  /** One drive's report (Ember, the alerts), by its device or its driveKey. */
  async report(which: string): Promise<SmartReport | undefined> {
    const v = await this.view();
    return v.reports.find((r) => r.device === which || r.driveKey === which);
  }

  /** Every 30 minutes (the storage analyzer): a sample per awake drive, old samples thinned. */
  async sample(): Promise<SmartReport[] | undefined> {
    if ((this.opts.platform ?? process.platform) === "win32") return undefined;
    if (await this.reader.blocker()) return undefined;
    const reports = await this.reader.read(await this.layout());
    await this.record(reports);
    await this.importAttrlogs(reports).catch((e: unknown) => {
      this.importedAt = 0; // tried again next time, not tomorrow
      console.warn(
        `Hearth: could not import smartd's history: ${e instanceof Error ? e.message : String(e)}`,
      );
    });
    const history = await this.history(reports);
    const now = this.now();
    return reports.map((r) => (r.driveKey ? withTrends(r, history[r.driveKey] ?? [], now) : r));
  }

  private async record(reports: SmartReport[]) {
    const now = this.now();
    this.lastSample = now;
    const at = new Date(now).toISOString();
    const db = this.handle.db;
    for (const r of reports) {
      if (!r.driveKey || r.asleep || r.unavailable) continue;
      // At most one sample per half hour per drive, whatever asked.
      const last = await db
        .select({ at: t.driveHealthSamples.at })
        .from(t.driveHealthSamples)
        .where(
          and(
            eq(t.driveHealthSamples.driveKey, r.driveKey),
            gte(t.driveHealthSamples.at, new Date(now - SAMPLE_EVERY_MS + MIN).toISOString()),
          ),
        )
        .get();
      if (last) continue;
      await db
        .insert(t.driveHealthSamples)
        .values({ driveKey: r.driveKey, at, ...sampleOf(r) })
        .onConflictDoNothing();
    }
    await this.thin();
  }

  /** Older than two weeks: one sample per drive per day (the day's last); older than two years: gone. */
  private async thin() {
    const db = this.handle.db;
    const now = this.now();
    await db
      .delete(t.driveHealthSamples)
      .where(lt(t.driveHealthSamples.at, new Date(now - KEEP_MS).toISOString()));
    const old = await db
      .select({ driveKey: t.driveHealthSamples.driveKey, at: t.driveHealthSamples.at })
      .from(t.driveHealthSamples)
      .where(lt(t.driveHealthSamples.at, new Date(now - THIN_AFTER_MS).toISOString()))
      .orderBy(asc(t.driveHealthSamples.at));
    const keep = new Map<string, string>();
    for (const row of old) keep.set(`${row.driveKey}|${row.at.slice(0, 10)}`, row.at);
    for (const row of old)
      if (keep.get(`${row.driveKey}|${row.at.slice(0, 10)}`) !== row.at)
        await db
          .delete(t.driveHealthSamples)
          .where(
            and(
              eq(t.driveHealthSamples.driveKey, row.driveKey),
              eq(t.driveHealthSamples.at, row.at),
            ),
          );
  }

  /** The last 30 days per drive, newest last, at most 240 points each. */
  async history(reports: SmartReport[]): Promise<Record<string, DriveHistoryPoint[]>> {
    const since = new Date(this.now() - GRAPH_DAYS * DAY).toISOString();
    const out: Record<string, DriveHistoryPoint[]> = {};
    for (const r of reports) {
      if (!r.driveKey || out[r.driveKey]) continue;
      const rows = await this.handle.db
        .select()
        .from(t.driveHealthSamples)
        .where(
          and(eq(t.driveHealthSamples.driveKey, r.driveKey), gte(t.driveHealthSamples.at, since)),
        )
        .orderBy(asc(t.driveHealthSamples.at));
      const step = Math.max(1, Math.ceil(rows.length / GRAPH_POINTS));
      out[r.driveKey] = rows
        .filter((_, i) => i % step === 0 || i === rows.length - 1)
        .map((row) => {
          const p: DriveHistoryPoint = { at: row.at, verdict: row.verdict };
          for (const k of [
            "temperatureC",
            "reallocated",
            "pending",
            "uncorrectable",
            "crcErrors",
            "mediaErrors",
            "wearPercent",
            "kernelErrors",
            "powerOnHours",
          ] as const)
            if (row[k] !== null && row[k] !== undefined) p[k] = row[k] as number;
          return p;
        });
    }
    return out;
  }

  /**
   * smartd's own attribute logs, where they hold figures (a drive on SATA, or a bridge that passes
   * SMART through): history from before Hearth watched. Once a day, and only lines newer than
   * the last import of that file (older ones were already imported, then thinned).
   */
  private async importAttrlogs(reports: SmartReport[]) {
    const now = this.now();
    if (now - this.importedAt < DAY) return;
    this.importedAt = now;
    const dir = this.opts.attrlogDir ?? "/var/lib/smartmontools";
    const files = (await fs.readdir(dir).catch(() => [] as string[])).filter((f) =>
      /^attrlog\..+\.ata\.csv$/.test(f),
    );
    // smartd writes a serial's punctuation as "_" in the file name: match the drives Hearth
    // read by the same spelling, and file each line under the drive's real key.
    const byFileSerial = new Map<string, string>();
    for (const r of reports)
      if (r.driveKey?.startsWith("serial:"))
        byFileSerial.set(r.driveKey.slice(7).replace(/[^A-Za-z0-9]/g, "_"), r.driveKey);
    const seen = (await getSetting(this.handle.db, "drive_attrlog_seen")) ?? {};
    for (const f of files) {
      const fileSerial = /-([A-Za-z0-9_]+)\.ata\.csv$/.exec(f)?.[1];
      const driveKey = fileSerial ? byFileSerial.get(fileSerial) : undefined;
      if (!driveKey) continue;
      const stat = await fs.stat(path.join(dir, f)).catch(() => undefined);
      if (!stat || stat.size > 20 * 1024 * 1024) continue;
      const points = parseAttrlog(await fs.readFile(path.join(dir, f), "utf8").catch(() => ""));
      if (!points.length) continue;
      const cutoff = new Date(now - KEEP_MS).toISOString();
      const after = seen[f] && seen[f] > cutoff ? seen[f] : cutoff;
      const fresh = points.filter((x) => x.at > after);
      for (const p of fresh)
        await this.handle.db
          .insert(t.driveHealthSamples)
          .values({
            driveKey,
            at: p.at,
            verdict: "unknown",
            temperatureC: p.temperatureC ?? null,
            powerOnHours: p.powerOnHours ?? null,
            reallocated: p.reallocated ?? null,
            pending: p.pending ?? null,
            uncorrectable: p.uncorrectable ?? null,
            crcErrors: p.crcErrors ?? null,
          })
          .onConflictDoNothing();
      if (fresh.length) seen[f] = fresh.reduce((m, p) => (p.at > m ? p.at : m), after);
    }
    await setSetting(this.handle.db, "drive_attrlog_seen", seen);
    await this.thin();
  }

  /** smartd, the system's own drive monitor: on, installed but off, or missing. */
  async monitor(): Promise<DriveHealthView["monitor"]> {
    if (this.opts.sample) return this.opts.sample.monitor();
    if ((this.opts.platform ?? process.platform) === "win32")
      return {
        state: "unknown",
        words: "smartd is for Linux; Windows watches drives its own way.",
      };
    for (const unit of ["smartmontools.service", "smartd.service"]) {
      const r = await this.exec("systemctl", ["is-active", unit]).catch(() => ({
        code: 1,
        out: "",
      }));
      if (r.out.trim() === "active")
        return {
          state: "on",
          words: "smartd is watching every drive every 30 minutes, even while Hearth is stopped.",
        };
    }
    const installed = await Promise.all(
      ["/usr/sbin/smartd", "/usr/bin/smartd", "/usr/local/sbin/smartd"].map((p) =>
        fs.access(p).then(
          () => true,
          () => false,
        ),
      ),
    );
    return installed.some(Boolean)
      ? {
          state: "off",
          words:
            "smartd is installed but switched off. Hearth can switch it on as a step you approve.",
        }
      : {
          state: "missing",
          words:
            "smartd (from smartmontools) is not installed. Hearth can install it as a step you approve, so the drives are watched even while Hearth is stopped.",
        };
  }

  /** Which drive actions the admin helper offers here. */
  async actions(): Promise<DriveHealthView["actions"]> {
    if (!this.elevation)
      return {
        test: false,
        speed: false,
        monitor: false,
        why: "Hearth's admin helper is not set up here.",
      };
    const [test, speed, monitor] = await Promise.all(
      (["drive.test", "drive.speed", "drive.monitor"] as const).map(
        async (op) => (await this.elevation!.covers(op)).ok,
      ),
    );
    return {
      test: Boolean(test),
      speed: Boolean(speed),
      monitor: Boolean(monitor),
      ...(!test || !speed || !monitor
        ? {
            why: "Self-tests, speed tests and setting up smartd need Drive Health switched on in Hearth's admin helper: sudo bash deploy/linux/install-elevation.sh --service hearth --add-operation drive-health",
          }
        : {}),
    };
  }

  /* ---------- the storage-drive plan step ---------- */

  async plan(step: JobStepInput): Promise<PlannedStep> {
    const base: PlannedStep = {
      label: ACTIONS["storage-drive"].describe("this machine"),
      serviceName: "This machine",
      changes: true,
      policy: "refuse",
      policyReason: "",
    };
    const p = step.params ?? {};
    const action = p.action as DriveAction;
    if (step.serviceId !== THIS_HOST)
      return {
        ...base,
        policyReason: `Drive actions run on the machine: use serviceId "${THIS_HOST}".`,
      };
    if (!DRIVE_ACTIONS.includes(action))
      return {
        ...base,
        policyReason: `A drive action is one of ${DRIVE_ACTIONS.join(", ")}.`,
      };
    const req = driveRequest(action, typeof p.device === "string" ? p.device : undefined);
    if (!this.elevation)
      return {
        ...base,
        policyReason: "Hearth's admin helper is not set up here, so drive actions can't run.",
      };
    const covered = await this.elevation.covers(req.op);
    if (!covered.ok) return { ...base, policyReason: covered.why };
    let what = "";
    if (action !== "monitor-setup") {
      const device = p.device;
      if (typeof device !== "string" || !DEVICE.test(device))
        return { ...base, policyReason: "Name the whole drive, like /dev/sda or /dev/nvme0n1." };
      const report = (await this.reader.read(await this.layout())).find((r) => r.device === device);
      if (!report) return { ...base, policyReason: `${device} is not a drive on this machine.` };
      if (report.limited && action.startsWith("test"))
        return {
          ...base,
          policyReason: `${device}'s enclosure doesn't pass health commands through, so a self-test can't be run or followed there.`,
        };
      if (action !== "test-abort" && action !== "speed" && report.testRunning)
        return {
          ...base,
          policyReason: `${device} is already running a self-test (${report.testRunning.words})`,
        };
      const name = report.mounts?.length ? `${device} (${report.mounts.join(", ")})` : device;
      what = ` on ${name}${report.model ? `, ${report.model}` : ""}`;
    }
    return {
      ...base,
      label: `${ACTION_WORDS[action]}${what}`,
      policy: "approve-first",
      policyReason:
        action === "monitor-setup"
          ? "Installing software runs as root, so it needs your approval and a tap of your passkey."
          : "A drive action runs through Hearth's admin helper as root, so it needs your approval and a tap of your passkey. Your files are not changed.",
    };
  }

  async run(step: StepRun): Promise<StepOutcome> {
    if (!this.elevation) return { ok: false, result: "Hearth's admin helper is not set up here." };
    const p = step.params ?? {};
    const action = p.action as DriveAction;
    if (!DRIVE_ACTIONS.includes(action)) return { ok: false, result: "Not a drive action." };
    const req = driveRequest(action, typeof p.device === "string" ? p.device : undefined);
    const r = await this.elevation.perform(req.op, req.params, step);
    if (r.ok && action === "speed" && typeof p.device === "string") {
      const report = (await this.reader.read(await this.layout())).find(
        (x) => x.device === p.device,
      );
      const data = r.data as
        { samples?: { where: string; mbPerSecond: number; seconds: number }[] } | undefined;
      if (report?.driveKey && data?.samples) {
        const all = (await getSetting(this.handle.db, "drive_speed")) ?? {};
        all[report.driveKey] = { at: new Date(this.now()).toISOString(), samples: data.samples };
        await setSetting(this.handle.db, "drive_speed", all);
      }
    }
    if (r.ok && action.startsWith("test")) {
      // Read again soon, so the card shows the test running (or stopped).
      await this.reader.read(await this.layout(), true).catch(() => undefined);
    }
    return { ok: r.ok, result: r.result };
  }

  /** Hot for its kind (for the alert words). */
  static hotLimit(r: SmartReport) {
    return r.rotational === false ? HOT_SSD_C : HOT_HDD_C;
  }
}
