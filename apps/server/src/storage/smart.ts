import type {
  Blocker,
  DriveSign,
  SmartAttribute,
  SmartReport,
  SmartTableRow,
} from "@dragon-control/core";
import type { Elevation } from "../admin/elevation";
import type { LayoutNode } from "./center";

/**
 * Drive health from the drives themselves (SMART), read through the elevated executor's read-only
 * drive.health.read operation (smart.read on helpers set up before Drive Health). Hearth's own
 * account never opens a drive. Reports are cached, because a SMART read is real work for a drive,
 * and a sleeping drive is left asleep by the executor.
 *
 * The verdict follows CrystalDiskInfo's rules, in plain words (docs/HEARTH_MANUAL.md, Drive
 * Health):
 * - Bad: the drive's own check says FAILED, a figure is past the drive's own failure threshold,
 *   an NVMe drive raised a critical warning or used up its rated life, a self-test hit a spot it
 *   could not read, or the damage is heavy (100 or more bad spots, 10 or more unreadable spots).
 * - Caution: any bad spot, unreadable spot or uncorrectable read; NVMe data errors; under 10% of
 *   the rated life left; read errors in the system log since the last restart.
 * - Good: the drive's own check passed and none of those.
 * Running hot (hard drives from 50 C, SSDs from 70 C) is its own warning, not a verdict.
 */

/** The attributes that matter for a hard drive's health, by their standard ATA ids. */
const ATA_KEY: Record<number, string> = {
  5: "Reallocated sectors",
  9: "Power-on hours",
  187: "Reported uncorrectable errors",
  188: "Command timeouts",
  194: "Temperature",
  196: "Reallocation events",
  197: "Pending sectors",
  198: "Offline uncorrectable sectors",
  199: "Cable or connection (CRC) errors",
};
/** Counts where anything above zero means the surface is wearing out. */
const BAD_IF_ANY = new Set([5, 187, 197, 198]);
/** Heavy damage: Bad even while the drive's own check still says PASSED. */
const HEAVY_REALLOCATED = 100;
const HEAVY_UNREADABLE = 10;
/** Running hot, by kind of drive. */
export const HOT_HDD_C = 50;
export const HOT_SSD_C = 70;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const n = (v: number) => v.toLocaleString("en-US");
const plural = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`;

/** The plain words for each sign: what it is, and what it means for the files on the drive. */
const SIGN_TEXT: Record<
  Exclude<DriveSign["key"], "hot">,
  { label: string; words: (v: number) => string; meaning: string; none: string }
> = {
  reallocated: {
    label: "Bad spots",
    words: (v) => `${plural(v, "bad spot", "bad spots")} found and swapped for spares`,
    meaning:
      "The drive found spots it could no longer trust and moved their data to spare space. A few can stay stable for years; a number that keeps growing means the drive is wearing out.",
    none: "No bad spots",
  },
  pending: {
    label: "Unreadable spots",
    words: (v) => `${plural(v, "spot", "spots")} the drive could not read, waiting to be checked`,
    meaning:
      "Data in these spots could not be read. The drive retries them the next time they are written; whatever was there may already be damaged.",
    none: "No unreadable spots",
  },
  uncorrectable: {
    label: "Lost spots",
    words: (v) => `${plural(v, "spot", "spots")} that could not be read at all`,
    meaning: "The data in these spots could not be recovered by the drive.",
    none: "No lost spots",
  },
  reported: {
    label: "Read errors",
    words: (v) => `${plural(v, "read error", "read errors")} the drive could not fix`,
    meaning: "Reads that failed even after the drive's own error correction.",
    none: "No uncorrectable read errors",
  },
  crc: {
    label: "Connection errors",
    words: (v) => `${plural(v, "connection error", "connection errors")} over its lifetime`,
    meaning:
      "Data damaged between the drive and the computer: almost always the cable, the enclosure or a loose connection, not the drive. Only new ones matter.",
    none: "No connection errors",
  },
  media: {
    label: "Data errors",
    words: (v) => `${plural(v, "data error", "data errors")} in stored data`,
    meaning: "Data the drive could not read back correctly.",
    none: "No data errors",
  },
  wear: {
    label: "Wear",
    words: (v) => `${v}% of its rated life used`,
    meaning:
      "Flash drives wear with writing. At 100% the maker no longer promises it, though many last well past it.",
    none: "Barely used",
  },
  spare: {
    label: "Spare space",
    words: (v) => `${v}% of its spare space left`,
    meaning:
      "Space it keeps to replace worn-out cells. When it runs low, the drive is near its end.",
    none: "Spare space full",
  },
  kernel: {
    label: "System log",
    words: (v) =>
      `${plural(v, "read error", "read errors")} in the system log since the last restart`,
    meaning:
      "The computer logged trouble reading this drive. It can be the drive, the cable or the enclosure.",
    none: "No read errors in the system log",
  },
  selftest: {
    label: "Self-test",
    words: () => "Its last self-test found a spot it could not read",
    meaning: "The drive's own surface check failed: some data on it cannot be read.",
    none: "Last self-test passed",
  },
};

function sign(
  key: Exclude<DriveSign["key"], "hot">,
  value: number,
  tone: DriveSign["tone"],
): DriveSign {
  const t = SIGN_TEXT[key];
  // "No bad spots." only when there are none (a lifetime count of cable errors is still shown).
  const none = value === 0 && key !== "wear" && key !== "spare";
  return {
    key,
    label: t.label,
    value,
    words: none ? `${t.none}.` : `${t.words(value)}.`,
    meaning: t.meaning,
    tone,
  };
}

/** The drive's own attribute table, as it reported it (the raw view, one step away). */
function tableOf(j: Json): SmartTableRow[] {
  const rows = (obj(j.ata_smart_attributes)?.table as unknown[] | undefined) ?? [];
  if (rows.length)
    return rows.map(obj).flatMap((r) => {
      if (!r) return [];
      const id = num(r.id);
      return [
        {
          ...(id !== undefined ? { id } : {}),
          name: str(r.name)?.replaceAll("_", " ") ?? `Attribute ${id ?? "?"}`,
          ...(num(r.value) !== undefined ? { value: num(r.value) } : {}),
          ...(num(r.worst) !== undefined ? { worst: num(r.worst) } : {}),
          ...(num(r.thresh) !== undefined ? { threshold: num(r.thresh) } : {}),
          raw: str(obj(r.raw)?.string) ?? String(num(obj(r.raw)?.value) ?? ""),
          ...(str(r.when_failed) ? { failed: str(r.when_failed) } : {}),
        },
      ];
    });
  const nvme = obj(j.nvme_smart_health_information_log);
  if (nvme)
    return Object.entries(nvme)
      .filter(([, v]) => typeof v === "number")
      .map(([k, v]) => ({
        name: k.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase()),
        raw: n(v as number),
      }));
  return [];
}

function connectionOf(j: Json): string | undefined {
  const h = obj(j.hearth);
  const t = str(h?.transport);
  if (t === "usb") return "USB";
  if (t === "nvme" || obj(j.nvme_smart_health_information_log)) return "NVMe";
  if (t === "sata" || t === "ata") return "SATA";
  if (t === "sas") return "SAS";
  if (t) return t.toUpperCase();
  const protocol = str(obj(j.device)?.protocol);
  return protocol === "ATA" ? "SATA" : protocol;
}

/** smartctl's JSON (from the executor), in plain words, with the evidence for the verdict. */
export function parseSmart(device: string, raw: unknown, at: string): SmartReport {
  const j = obj(raw) ?? {};
  const h = obj(j.hearth);
  const messages = (
    (obj(j.smartctl)?.messages as unknown[] | undefined)?.map((m) => str(obj(m)?.string)) ?? []
  ).filter((m): m is string => Boolean(m));
  const via = str(h?.via);
  const serial = str(j.serial_number);
  const model = str(j.model_name);
  const sizeBytes = num(obj(j.user_capacity)?.bytes) ?? num(h?.sizeBytes);
  const rpm = num(j.rotation_rate);
  const nvmeLog = obj(j.nvme_smart_health_information_log);
  const rotational = nvmeLog ? false : rpm !== undefined ? rpm > 0 : undefined;
  const kernel = obj(h?.kernel);
  const connection = connectionOf(j);
  const base: SmartReport = {
    device,
    readAt: at,
    verdict: "unknown",
    attributes: [],
    reasons: [],
    ...(serial ? { serial, driveKey: `serial:${serial}` } : {}),
    ...(model ? { model } : {}),
    ...(str(j.firmware_version) ? { firmware: str(j.firmware_version) } : {}),
    ...(connection ? { connection } : {}),
    ...(sizeBytes ? { sizeBytes } : {}),
    ...(rotational !== undefined ? { rotational } : {}),
    ...(via && via !== "direct"
      ? { via: via === "sat" ? "USB (SAT passthrough)" : `USB (${via})` }
      : {}),
    ...(kernel
      ? { kernel: { errors: num(kernel.errors) ?? 0, resets: num(kernel.resets) ?? 0 } }
      : {}),
  };
  if (messages.some((m) => /STANDBY|SLEEP/i.test(m)) && !obj(j.smart_status))
    return {
      ...base,
      asleep: true,
      unavailable:
        "The drive is asleep. Hearth does not wake drives to read their health; it reads again once the drive is in use.",
    };
  const status = obj(j.smart_status);
  const supported = obj(j.smart_support);
  if (!status && !obj(j.ata_smart_attributes) && !nvmeLog) {
    const bridge = messages.find((m) => /USB bridge|device type|Unsupported|Unavailable/i.test(m));
    return {
      ...base,
      unavailable: bridge
        ? `This drive's ${base.via || /usb/i.test(bridge) ? "USB enclosure" : "connection"} does not pass SMART through (smartctl: "${bridge}"). The drive itself may be fine; its health cannot be read through this enclosure. Connecting it by SATA, or an enclosure that supports SAT passthrough, would show it.`
        : supported?.available === false
          ? "This drive does not support SMART."
          : `smartctl returned no health data${messages[0] ? ` ("${messages[0]}")` : ""}.`,
    };
  }

  const reasons: string[] = [];
  const signs: DriveSign[] = [];
  let verdict: SmartReport["verdict"] = status?.passed === false ? "failing" : "healthy";
  const worse = (to: "warning" | "failing") => {
    if (to === "failing") verdict = "failing";
    else if (verdict === "healthy") verdict = "warning";
  };
  if (status?.passed === false) reasons.push("The drive's own overall health check says FAILED.");

  // ATA (SATA, and USB bridges that pass SMART through).
  const attributes: SmartAttribute[] = [];
  const table = (obj(j.ata_smart_attributes)?.table as unknown[] | undefined) ?? [];
  const rawOf = new Map<number, number>();
  for (const row of table.map(obj)) {
    const id = num(row?.id);
    if (id === undefined) continue;
    const raw = num(obj(row?.raw)?.value);
    const rawValue = raw ?? 0;
    // Temperature and power-on hours pack extra data in the high bytes: use the low ones.
    const value =
      id === 194 || id === 190 ? rawValue & 0xff : id === 9 ? rawValue & 0xffffffff : rawValue;
    // A figure smartctl didn't give is never read as 0 ("no bad spots").
    if (raw !== undefined) rawOf.set(id, value);
    const failed = str(row?.when_failed);
    if (failed === "now") {
      worse("failing");
      reasons.push(
        `${ATA_KEY[id] ?? str(row?.name)?.replaceAll("_", " ") ?? `Attribute ${id}`} is past the drive's own failure threshold.`,
      );
    }
    if (!(id in ATA_KEY)) continue;
    const bad = failed === "now" || (BAD_IF_ANY.has(id) && value > 0);
    attributes.push({
      id,
      name: ATA_KEY[id]!,
      value,
      ...(num(row?.value) !== undefined ? { normalized: num(row?.value) } : {}),
      ...(num(row?.thresh) !== undefined ? { threshold: num(row?.thresh) } : {}),
      ...(bad ? { attention: true } : {}),
    });
  }
  if (table.length) {
    const realloc = rawOf.get(5);
    const pending = rawOf.get(197);
    const offline = rawOf.get(198);
    const reported = rawOf.get(187);
    const crc = rawOf.get(199);
    const add = (
      key: "reallocated" | "pending" | "uncorrectable" | "reported",
      v: number | undefined,
      heavy: number,
    ) => {
      if (v === undefined) return;
      const tone = v >= heavy ? "bad" : v > 0 ? "caution" : "good";
      signs.push(sign(key, v, tone));
      if (v > 0) {
        worse(v >= heavy ? "failing" : "warning");
        reasons.push(`${SIGN_TEXT[key].words(v).replace(/^./, (c) => c.toUpperCase())}.`);
      }
    };
    add("reallocated", realloc, HEAVY_REALLOCATED);
    add("pending", pending, HEAVY_UNREADABLE);
    add("uncorrectable", offline, HEAVY_UNREADABLE);
    add("reported", reported, Infinity);
    // Connection (CRC) errors are the cable's: lifetime counts are shown, only new ones warn
    // (Drive Health compares them with last week).
    if (crc !== undefined) signs.push(sign("crc", crc, "good"));
  }

  // NVMe.
  let wearPercent: number | undefined;
  let mediaErrors: number | undefined;
  if (nvmeLog) {
    const warning = num(nvmeLog.critical_warning) ?? 0;
    // Bits: 0x01 spare below threshold, 0x02 temperature, 0x04 reliability degraded,
    // 0x08 read-only, 0x10 volatile backup failed.
    if (warning & 0x1d) {
      worse("failing");
      reasons.push(
        warning & 0x08
          ? "The drive has switched itself to read-only: it can no longer be written."
          : warning & 0x04
            ? "The drive reports its reliability is degraded."
            : warning & 0x01
              ? "The drive's spare space is below its own safe limit."
              : "The drive raised a critical warning.",
      );
    }
    wearPercent = num(nvmeLog.percentage_used);
    mediaErrors = num(nvmeLog.media_errors);
    const spare = num(nvmeLog.available_spare);
    const spareMin = num(nvmeLog.available_spare_threshold);
    if (wearPercent !== undefined) {
      const tone = wearPercent >= 100 ? "bad" : wearPercent >= 90 ? "caution" : "good";
      signs.push(sign("wear", wearPercent, tone));
      if (wearPercent >= 90) {
        worse(wearPercent >= 100 ? "failing" : "warning");
        reasons.push(`${wearPercent}% of its rated life is used.`);
      }
      attributes.push({
        id: 0,
        name: "Rated life used (%)",
        value: wearPercent,
        ...(wearPercent >= 90 ? { attention: true } : {}),
      });
    }
    if (spare !== undefined) {
      const low = spareMin !== undefined && spare < spareMin;
      signs.push(sign("spare", spare, low ? "bad" : "good"));
      attributes.push({
        id: 0,
        name: "Spare capacity left (%)",
        value: spare,
        ...(low ? { attention: true } : {}),
      });
    }
    if (mediaErrors !== undefined) {
      signs.push(sign("media", mediaErrors, mediaErrors > 0 ? "caution" : "good"));
      if (mediaErrors > 0) {
        worse("warning");
        reasons.push(`${SIGN_TEXT.media.words(mediaErrors)}.`);
      }
      attributes.push({
        id: 0,
        name: "Media errors",
        value: mediaErrors,
        ...(mediaErrors > 0 ? { attention: true } : {}),
      });
    }
    const unsafe = num(nvmeLog.unsafe_shutdowns);
    if (unsafe !== undefined) attributes.push({ id: 0, name: "Unsafe shutdowns", value: unsafe });
  }

  // The last self-test, and one running now.
  const test = latestTest(j);
  if (
    test &&
    !test.passed &&
    /read|fail|error/i.test(test.result) &&
    !/abort|interrupt/i.test(test.result)
  ) {
    worse("failing");
    signs.push(sign("selftest", 1, "bad"));
    reasons.push(
      `Its last self-test (${test.kind.toLowerCase()}) ended: ${test.result.toLowerCase()}.`,
    );
  } else if (test?.passed) signs.push(sign("selftest", 0, "good"));
  const testRunning = runningTest(j);

  // What the system log says (since boot).
  const kErrors = base.kernel?.errors ?? 0;
  if (base.kernel) {
    signs.push(sign("kernel", kErrors, kErrors > 0 ? "caution" : "good"));
    if (kErrors > 0) {
      worse("warning");
      reasons.push(`${SIGN_TEXT.kernel.words(kErrors).replace(/^./, (c) => c.toUpperCase())}.`);
    }
  }

  // An enclosure that blanks the figures: the verdict rests on the drive's own check and the log.
  const hidden = h?.hidden === true;
  const limited = hidden
    ? status?.passed === undefined
      ? "This enclosure doesn't pass health data through, so Hearth can't see this drive's warning signs. It watches the system log for read errors instead."
      : "This enclosure doesn't pass health data through. Only the drive's own pass/fail check comes through, so the verdict rests on that and on the system log; early warning signs like bad spots can't be seen."
    : undefined;
  // No pass/fail check at all: a clean system log alone can't vouch for a drive.
  if (verdict === "healthy" && status?.passed === undefined) verdict = "unknown";

  const temperatureC =
    num(obj(j.temperature)?.current) ?? (rawOf.has(194) ? rawOf.get(194) : undefined);
  const hot =
    temperatureC !== undefined && temperatureC >= (rotational === false ? HOT_SSD_C : HOT_HDD_C);
  const powerOnHours =
    num(obj(j.power_on_time)?.hours) ?? (rawOf.has(9) ? rawOf.get(9) : undefined);
  return {
    ...base,
    verdict,
    reasons,
    attributes,
    signs,
    table: tableOf(j),
    ...(limited ? { limited } : {}),
    ...(temperatureC !== undefined ? { temperatureC } : {}),
    ...(hot ? { hot: true } : {}),
    ...(powerOnHours !== undefined ? { powerOnHours } : {}),
    ...(num(j.power_cycle_count) !== undefined ? { powerCycles: num(j.power_cycle_count) } : {}),
    ...(wearPercent !== undefined ? { wearPercent } : {}),
    ...(mediaErrors !== undefined ? { mediaErrors } : {}),
    ...(test ? { lastSelfTest: test } : {}),
    ...(testRunning ? { testRunning } : {}),
  };
}

function latestTest(j: Json): SmartReport["lastSelfTest"] {
  const ata = obj(obj(j.ata_smart_self_test_log)?.standard)?.table as unknown[] | undefined;
  const nvme = obj(j.nvme_self_test_log)?.table as unknown[] | undefined;
  const row = obj(ata?.[0] ?? nvme?.[0]);
  if (!row) return undefined;
  const kind = str(obj(row.type)?.string) ?? str(obj(row.self_test_code)?.string) ?? "Self-test";
  const result =
    str(obj(row.status)?.string) ?? str(obj(row.self_test_result)?.string) ?? "unknown";
  const hours = num(row.lifetime_hours) ?? num(row.power_on_hours);
  return {
    kind,
    result,
    passed:
      obj(row.status)?.passed === true ||
      (obj(row.status)?.passed === undefined && /without error|completed$/i.test(result)),
    ...(hours !== undefined ? { atHours: hours } : {}),
  };
}

/** A self-test running now (ATA: the self-test status; NVMe: the current test). */
function runningTest(j: Json): SmartReport["testRunning"] {
  const st = obj(obj(obj(j.ata_smart_data)?.self_test)?.status);
  const value = num(st?.value);
  // ATA status 0xF? means "in progress" (the low four bits: tenths remaining).
  if (value !== undefined && value >> 4 === 0xf) {
    const left = num(st?.remaining_percent) ?? (value & 0xf) * 10;
    return { remainingPercent: left, words: `A self-test is running: ${left}% left.` };
  }
  const nvme = obj(j.nvme_self_test_log);
  const op = num(obj(nvme?.current_self_test_operation)?.value);
  if (op) {
    const done = num(nvme?.current_self_test_completion_percent);
    return {
      ...(done !== undefined ? { remainingPercent: 100 - done } : {}),
      words: `A self-test is running${done !== undefined ? `: ${100 - done}% left` : ""}.`,
    };
  }
  return undefined;
}

/** Whole drives from the layout, with the mount points on them (to match Hearth's drive list). */
export function drivesOf(layout: LayoutNode[]): { device: string; mounts: string[] }[] {
  const mounts = (n: LayoutNode): string[] => [
    ...(n.mount ? [n.mount] : []),
    ...n.children.flatMap(mounts),
  ];
  return layout
    .filter((n) => n.type === "disk" && !/^(loop|ram|zram|sr)/.test(n.name))
    .map((n) => ({ device: `/dev/${n.name}`, mounts: mounts(n) }));
}

const CACHE_MS = 30 * 60_000;

export class SmartReader {
  private cache = new Map<string, { at: number; report: SmartReport }>();

  constructor(private readonly elevation?: Elevation) {}

  /** The last report per drive, without touching any drive (the overview, Ember's context). */
  cached(): SmartReport[] {
    return [...this.cache.values()].map((c) => c.report);
  }

  /** The read this helper offers: Drive Health's, or smart.read on helpers set up before it. */
  async readOp(): Promise<"drive.health.read" | "smart.read" | undefined> {
    if (!this.elevation) return undefined;
    if ((await this.elevation.covers("drive.health.read")).ok) return "drive.health.read";
    if ((await this.elevation.covers("smart.read")).ok) return "smart.read";
    return undefined;
  }

  /** Why SMART cannot be read yet, and what would make it possible (never a dead end). */
  async blocker(): Promise<Blocker | undefined> {
    if (process.platform === "win32") return undefined;
    const setup =
      "On the machine, run Hearth's root setup step with Drive Health: sudo bash deploy/linux/install-elevation.sh --service hearth --add-operation drive-health (look first with --dry-run).";
    if (!this.elevation)
      return {
        kind: "capability",
        title: "Drive health needs Hearth's admin helper.",
        detail: `SMART (bad spots, unreadable spots, self-tests) is read from the raw drive, which only root may open. Hearth never runs as root: a small admin helper reads it for Hearth, read-only, and Hearth's own account never gets raw drive access. ${setup}`,
      };
    if (await this.readOp()) return undefined;
    const ok = await this.elevation.covers("drive.health.read");
    if (ok.ok) return undefined;
    return {
      kind: "capability",
      title: ok.scope
        ? "Drive health is switched off in Hearth's admin helper."
        : "Drive health needs Hearth's admin helper.",
      detail: ok.scope
        ? `The admin helper is installed, but its read-only Drive Health reads are not switched on. ${setup} It lets the helper read whole drives' health, read-only; Hearth's own account still never opens a drive.`
        : `SMART is read from the raw drive, which only root may open. Hearth never runs as root: a small admin helper reads it, read-only, so Hearth's own account never gets raw drive access. ${setup} (${ok.why})`,
    };
  }

  /**
   * Each drive's report, from cache when fresh. `force` reads again (an explicit check), and asks a
   * hidden enclosure once more which way it passes SMART.
   */
  async read(layout: LayoutNode[], force = false): Promise<SmartReport[]> {
    const op = await this.readOp();
    if (!this.elevation || !op) return [];
    const out: SmartReport[] = [];
    for (const d of drivesOf(layout)) {
      const hit = this.cache.get(d.device);
      if (!force && hit && Date.now() - hit.at < CACHE_MS) {
        out.push({ ...hit.report, mounts: d.mounts });
        continue;
      }
      const at = new Date().toISOString();
      const r = await this.elevation.read(op, {
        device: d.device,
        ...(force && op === "drive.health.read" ? { probe: true } : {}),
      });
      const fresh: SmartReport = r.ok
        ? parseSmart(d.device, r.data, at)
        : {
            device: d.device,
            readAt: at,
            verdict: "unknown",
            attributes: [],
            reasons: [],
            unavailable: `The admin helper did not read this drive: ${r.result}`,
          };
      // A drive that fell asleep keeps its last report (marked asleep) rather than going blank.
      const report =
        fresh.asleep && hit && !hit.report.asleep
          ? { ...hit.report, asleep: true, readAt: hit.report.readAt }
          : fresh;
      this.cache.set(d.device, { at: Date.now(), report: { ...report, mounts: d.mounts } });
      out.push({ ...report, mounts: d.mounts });
    }
    return out;
  }
}
