import { constants as fsc } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Params } from "./protocol";

/**
 * Drive Health: the elevated executor's drive operations (docs/ELEVATED_EXECUTOR.md).
 *
 * Reads (switched on in the scope file, no per-request authorization):
 * - drive.health.list: the machine's whole drives, from the kernel (lsblk), never from a request.
 * - drive.health.read: smartctl's read-only report for one of those drives, with the right USB
 *   bridge type found once and remembered, and the kernel's read errors for it since boot.
 *
 * Changes (approved plan steps, signed by the owner's passkey like every root action):
 * - drive.test: start or stop the drive's own self-test (short or long). Nothing on it changes.
 * - drive.speed: a read-only speed test (direct reads at the start, middle and end of the drive).
 * - drive.monitor: install smartmontools and switch smartd on, so the drives are watched even
 *   while Hearth is not running.
 *
 * Every argument is a whole drive the kernel lists right now (checked here, not trusted from
 * Hearth), every command is fixed, nothing runs through a shell, every run has a timeout, and
 * every answer is size-capped. Node built-ins only: the executor ships as one file.
 */

export class DriveRefused extends Error {}
export class DriveFailed extends Error {}

export interface DriveDeps {
  run(
    cmd: string,
    args: string[],
    opts?: { input?: string; timeoutMs?: number },
  ): Promise<{ code: number; out: string }>;
  now(): number;
  /** The executor's own state folder (root only): where each drive's bridge type is remembered. */
  stateDir: string;
  /** sysfs reads, for which USB bridge a drive sits behind. Tests stand in for them. */
  sys?: {
    realpath(p: string): Promise<string | undefined>;
    read(p: string): Promise<string | undefined>;
  };
  /** Whether a program exists (tests stand in). */
  exists?(p: string): Promise<boolean>;
}

/** A whole drive by its kernel name, nothing else: no partitions, no paths, no options. */
export const DRIVE_NAME = /^\/dev\/(sd[a-z]{1,3}|nvme\d{1,2}n\d{1,2}|vd[a-z]{1,2}|hd[a-z])$/;
/** The largest smartctl or lsblk answer passed on. */
const MAX_OUT = 200_000;
/** A bridge that hid SMART is asked again at most this often (it does not change by itself). */
const REPROBE_HIDDEN_MS = 7 * 24 * 3600_000;
/** An explicit "check again" probes a hidden bridge at most this often. */
const REPROBE_ASKED_MS = 3600_000;

export interface DriveRow {
  device: string;
  model?: string;
  serial?: string;
  sizeBytes?: number;
  /** sata, usb, nvme, sas, ... as the kernel says. */
  transport?: string;
  rotational?: boolean;
  removable?: boolean;
  /** For a USB drive: the bridge's vendor id (hex) and its USB port, for read errors and types. */
  usb?: { vendor?: string; product?: string; port?: string };
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

async function programPath(names: string[], exists: (p: string) => Promise<boolean>) {
  for (const p of names) if (await exists(p)) return p;
  return undefined;
}

const realExists = (p: string) =>
  fs.access(p, fsc.X_OK).then(
    () => true,
    () => false,
  );

const realSys = {
  realpath: (p: string) => fs.realpath(p).catch(() => undefined),
  read: (p: string) =>
    fs.readFile(p, "utf8").then(
      (s) => s.trim(),
      () => undefined,
    ),
};

async function smartctl(deps: DriveDeps): Promise<string> {
  const p = await programPath(
    ["/usr/sbin/smartctl", "/usr/bin/smartctl", "/usr/local/sbin/smartctl"],
    deps.exists ?? realExists,
  );
  if (!p)
    throw new DriveRefused(
      "smartmontools is not installed on this machine, so drive health cannot be read. Hearth can install it as a plan step you approve.",
    );
  return p;
}

/** The USB bridge a drive sits behind (vendor, product, port), from sysfs. */
async function usbOf(name: string, deps: DriveDeps): Promise<DriveRow["usb"]> {
  const sys = deps.sys ?? realSys;
  let dir = await sys.realpath(`/sys/block/${name}/device`);
  for (let i = 0; dir && i < 12; i++) {
    const vendor = await sys.read(path.posix.join(dir, "idVendor"));
    if (vendor) {
      const product = await sys.read(path.posix.join(dir, "idProduct"));
      const port = path.posix.basename(dir);
      return {
        vendor: /^[0-9a-f]{4}$/i.test(vendor) ? vendor.toLowerCase() : undefined,
        ...(product && /^[0-9a-f]{4}$/i.test(product) ? { product: product.toLowerCase() } : {}),
        ...(/^\d+-[\d.]+$/.test(port) ? { port } : {}),
      };
    }
    const up = path.posix.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return undefined;
}

/** The machine's whole drives, as the kernel lists them (never from a request). */
export async function listDrives(deps: DriveDeps): Promise<DriveRow[]> {
  const r = await deps.run(
    "lsblk",
    ["-J", "-d", "-b", "-o", "NAME,TYPE,TRAN,SIZE,MODEL,SERIAL,ROTA,RM"],
    { timeoutMs: 15_000 },
  );
  if (r.code !== 0) throw new DriveFailed("The kernel's list of drives could not be read (lsblk).");
  let rows: unknown[];
  try {
    rows = (JSON.parse(r.out.slice(0, MAX_OUT)) as { blockdevices?: unknown[] }).blockdevices ?? [];
  } catch {
    throw new DriveFailed("The kernel's list of drives could not be read (lsblk).");
  }
  const out: DriveRow[] = [];
  for (const raw of rows) {
    const d = raw as Record<string, unknown>;
    const name = str(d.name);
    if (!name || d.type !== "disk") continue;
    const device = `/dev/${name}`;
    if (!DRIVE_NAME.test(device)) continue;
    const transport = str(d.tran)?.toLowerCase();
    const size = Number(d.size);
    const row: DriveRow = {
      device,
      ...(str(d.model) ? { model: str(d.model) } : {}),
      ...(str(d.serial) ? { serial: str(d.serial) } : {}),
      ...(Number.isFinite(size) && size > 0 ? { sizeBytes: size } : {}),
      ...(transport ? { transport } : {}),
      ...(typeof d.rota === "boolean" ? { rotational: d.rota } : {}),
      ...(typeof d.rm === "boolean" ? { removable: d.rm } : {}),
    };
    if (transport === "usb") {
      const usb = await usbOf(name, deps);
      if (usb) row.usb = usb;
    }
    out.push(row);
  }
  return out;
}

/** The drive a request names, if the kernel lists it as a whole drive right now. */
export async function driveOf(params: Params, deps: DriveDeps): Promise<DriveRow> {
  const dev = params.device;
  if (typeof dev !== "string" || !DRIVE_NAME.test(dev))
    throw new DriveRefused(
      "Drive Health takes a whole drive by its name, like /dev/sda or /dev/nvme0n1.",
    );
  const row = (await listDrives(deps)).find((d) => d.device === dev);
  if (!row) throw new DriveRefused(`${dev} is not a drive on this machine.`);
  return row;
}

/* ---------- which way to ask a drive (USB bridges) ---------- */

/**
 * The bridge types worth trying for a USB drive, by the bridge's maker. Only types smartmontools
 * documents for that maker are tried, so an unknown command is never sent to a bridge that could
 * reset (and drop a mounted drive) on it.
 */
export function bridgeTypes(row: DriveRow): string[] {
  if (row.transport !== "usb") return [];
  switch (row.usb?.vendor) {
    case "152d": // JMicron
      return ["sat", "sat,12", "usbjmicron,0", "usbjmicron,1"];
    case "067b": // Prolific
      return ["usbprolific", "sat"];
    case "04fc": // Sunplus
      return ["usbsunplus", "sat"];
    case "04b4": // Cypress
      return ["usbcypress", "sat"];
    default: // ASMedia, Realtek, VIA, Seagate, WD and most others: SAT
      return ["sat", "sat,12"];
  }
}

interface Remembered {
  type: string;
  hidden?: boolean;
  at: string;
}

const memoryFile = (deps: DriveDeps) => path.join(deps.stateDir, "drive-types.json");
const memoryKey = (row: DriveRow) => (row.serial ? `serial:${row.serial}` : `device:${row.device}`);

async function readMemory(deps: DriveDeps): Promise<Record<string, Remembered>> {
  try {
    const raw = JSON.parse(await fs.readFile(memoryFile(deps), "utf8")) as unknown;
    return raw && typeof raw === "object" ? (raw as Record<string, Remembered>) : {};
  } catch {
    return {};
  }
}

async function remember(deps: DriveDeps, row: DriveRow, value: Remembered) {
  const all = await readMemory(deps);
  all[memoryKey(row)] = value;
  const keys = Object.keys(all);
  // A machine has a handful of drives; forget the oldest if many came and went.
  if (keys.length > 64)
    for (const k of keys
      .sort((a, b) => all[a]!.at.localeCompare(all[b]!.at))
      .slice(0, keys.length - 64))
      delete all[k];
  const file = memoryFile(deps);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(all), { mode: 0o600 });
  await fs.rename(tmp, file);
}

/** The type remembered for a drive (undefined: ask the way smartctl chooses itself). */
export async function rememberedType(row: DriveRow, deps: DriveDeps) {
  return (await readMemory(deps))[memoryKey(row)];
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;

/**
 * What a smartctl answer holds:
 * - full: the drive's figures came through;
 * - hidden: the drive answered (its model, often its own pass/fail check) but the figures are
 *   blank, the mark of a bridge that does not pass SMART data through;
 * - asleep: a sleeping drive, left asleep;
 * - none: nothing usable (not opened, not identified).
 */
export function classify(
  json: Json | undefined,
  code: number,
): "full" | "hidden" | "asleep" | "none" {
  if (!json) return "none";
  const messages = ((obj(json.smartctl)?.messages as unknown[] | undefined) ?? [])
    .map((m) => String(obj(m)?.string ?? ""))
    .join(" ");
  if (/STANDBY|SLEEP/i.test(messages) && !json.smart_status) return "asleep";
  if (obj(json.nvme_smart_health_information_log)) return "full";
  const table = obj(json.ata_smart_attributes)?.table;
  if (Array.isArray(table) && table.length > 0) return "full";
  const scsi =
    json.scsi_grown_defect_list !== undefined || obj(json.scsi_error_counter_log) !== undefined;
  if (scsi) return "full";
  if (code & 2 && !json.model_name) return "none";
  if (json.model_name || json.smart_status) return "hidden";
  return "none";
}

async function ask(deps: DriveDeps, bin: string, dev: string, type: string | undefined) {
  // -n standby,0: a sleeping drive is left asleep (smartctl says so and stops), never spun up.
  const r = await deps.run(
    bin,
    ["--json=c", "-a", "-n", "standby,0", ...(type ? ["-d", type] : []), dev],
    { timeoutMs: 60_000 },
  );
  let json: Json | undefined;
  try {
    json = obj(JSON.parse(r.out.slice(0, MAX_OUT)));
  } catch {
    json = undefined;
  }
  return { code: r.code, json, kind: classify(json, r.code) };
}

/** The kernel's read errors and USB resets for one drive since this boot (names are stable then). */
export async function kernelErrors(row: DriveRow, deps: DriveDeps) {
  const r = await deps.run(
    "journalctl",
    ["-k", "-b", "-o", "short-iso", "--no-pager", "-n", "5000", "-g", "error|reset|fail"],
    { timeoutMs: 20_000 },
  );
  // 1 is "no matching entries" only when it says so; any other 1 (no journal access, no -g
  // support) is a failed read, shown as unavailable rather than as "no errors".
  if (r.code === 1 && r.out.trim() !== "" && !/^-- No entries --$/m.test(r.out)) return undefined;
  if (r.code !== 0 && r.code !== 1) return undefined;
  const name = row.device.slice("/dev/".length);
  const port = row.usb?.port;
  const lines = r.out.slice(-MAX_OUT).split("\n");
  const mine = (l: string) =>
    l.includes(`[${name}]`) ||
    l.includes(`dev ${name},`) ||
    l.includes(` ${name}:`) ||
    l.includes(`dev ${name} `);
  const errors = lines.filter((l) => mine(l) && /error|fail/i.test(l));
  const resets = port ? lines.filter((l) => l.includes(`usb ${port}:`) && /reset/i.test(l)) : [];
  return {
    since: "boot",
    errors: errors.length,
    resets: resets.length,
    recent: [...errors, ...resets].slice(-5).map((l) => l.slice(0, 300)),
  };
}

/**
 * drive.health.read: one drive's report. The remembered way of asking first; when it is not
 * known (or a bridge hid the figures a while ago), the default way and then the bridge types for
 * that bridge's maker, the first that gives the drive's figures remembered.
 */
/** At most this many drive reads a minute, whatever asks (a runaway caller can't keep drives busy). */
export const MAX_READS_PER_MINUTE = 60;

async function throttle(deps: DriveDeps) {
  const file = path.join(deps.stateDir, "drive-reads.json");
  const now = deps.now();
  let recent: number[] = [];
  try {
    const raw = JSON.parse(await fs.readFile(file, "utf8")) as unknown;
    if (Array.isArray(raw))
      recent = raw.filter((x): x is number => typeof x === "number" && now - x < 60_000);
  } catch {
    recent = [];
  }
  if (recent.length >= MAX_READS_PER_MINUTE)
    throw new DriveRefused("Too many drive reads in the last minute; try again shortly.");
  recent.push(now);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(recent), { mode: 0o600 });
  await fs.rename(tmp, file);
}

export async function healthRead(params: Params, deps: DriveDeps) {
  const row = await driveOf(params, deps);
  await throttle(deps);
  const bin = await smartctl(deps);
  const now = deps.now();
  const known = await rememberedType(row, deps);
  const age = known ? now - Date.parse(known.at) : Infinity;
  const probeAgain =
    !known ||
    (known.hidden && age > REPROBE_HIDDEN_MS) ||
    (known.hidden && params.probe === true && age > REPROBE_ASKED_MS);

  let best: Awaited<ReturnType<typeof ask>> | undefined;
  let via = known?.type ?? "direct";
  const tried: string[] = [];
  if (known && !probeAgain) {
    best = await ask(deps, bin, row.device, known.type === "direct" ? undefined : known.type);
    tried.push(known.type);
    // A remembered type that stopped working (a new enclosure, a new port): find it again.
    if (best.kind === "none") best = undefined;
  }
  if (!best || (probeAgain && best.kind !== "full")) {
    const candidates = [undefined, ...bridgeTypes(row)];
    let hiddenAt: { r: Awaited<ReturnType<typeof ask>>; type: string } | undefined;
    for (const type of candidates) {
      const r = await ask(deps, bin, row.device, type);
      tried.push(type ?? "direct");
      if (r.kind === "asleep") {
        best = r;
        via = type ?? "direct";
        break;
      }
      if (r.kind === "full") {
        best = r;
        via = type ?? "direct";
        await remember(deps, row, { type: via, at: new Date(now).toISOString() });
        break;
      }
      // Only a USB bridge "hides" SMART; on any other drive, or when smartctl says the SMART
      // command itself failed (exit bit 2), a missing table is a failed read, never an enclosure.
      if (r.kind === "hidden" && !hiddenAt && row.transport === "usb" && !(r.code & 4))
        hiddenAt = { r, type: type ?? "direct" };
    }
    if (!best || best.kind === "none") {
      if (hiddenAt) {
        best = hiddenAt.r;
        via = hiddenAt.type;
        await remember(deps, row, { type: via, hidden: true, at: new Date(now).toISOString() });
      }
    }
  }
  if (!best?.json) throw new DriveFailed(`smartctl gave no readable answer for ${row.device}.`);
  if (best.kind === "hidden" && (row.transport !== "usb" || best.code & 4))
    throw new DriveFailed(`smartctl could not read the health details of ${row.device}.`);
  const kernel = await kernelErrors(row, deps).catch(() => undefined);
  const hidden = best.kind === "hidden";
  return {
    target: row.device,
    result: `Read the health of ${row.device}${via !== "direct" ? ` (as ${via})` : ""}${hidden ? "; its enclosure hides the details" : ""}.`,
    data: {
      ...best.json,
      hearth: {
        via,
        exitStatus: best.code,
        ...(hidden ? { hidden: true } : {}),
        ...(tried.length > 1 ? { tried } : {}),
        transport: row.transport,
        ...(row.usb ? { usb: row.usb } : {}),
        ...(row.sizeBytes ? { sizeBytes: row.sizeBytes } : {}),
        ...(kernel ? { kernel } : {}),
      },
    },
  };
}

/** drive.health.list: every whole drive, with the way it is read (when known). */
export async function healthList(deps: DriveDeps) {
  const rows = await listDrives(deps);
  const memory = await readMemory(deps);
  return {
    target: "drives",
    result: `Listed ${rows.length} drive${rows.length === 1 ? "" : "s"}.`,
    data: {
      drives: rows.map((r) => {
        const m = memory[memoryKey(r)];
        return { ...r, ...(m ? { readAs: { type: m.type, hidden: m.hidden === true } } : {}) };
      }),
    },
  };
}

/* ---------- changes (approved plan steps) ---------- */

/** The way to reach a drive for a command, refusing when its enclosure hides SMART. */
async function reachable(row: DriveRow, deps: DriveDeps, what: string) {
  const known = await rememberedType(row, deps);
  if (known?.hidden)
    throw new DriveRefused(
      `${row.device}'s enclosure doesn't pass health commands through, so ${what} can't be run or followed there. Connected by SATA or in an enclosure that passes SMART through, it can.`,
    );
  return known && known.type !== "direct" ? ["-d", known.type] : [];
}

/** drive.test: start (short or long) or stop the drive's own self-test. Nothing on it changes. */
export async function driveTest(params: Params, deps: DriveDeps) {
  const row = await driveOf(params, deps);
  const test = params.test;
  if (test !== "short" && test !== "long" && test !== "abort")
    throw new DriveRefused('A self-test is "short", "long", or "abort" (stop the running one).');
  const bin = await smartctl(deps);
  const how = await reachable(row, deps, "a self-test");
  const r = await deps.run(
    bin,
    [...how, ...(test === "abort" ? ["-X"] : ["-t", test]), row.device],
    {
      timeoutMs: 60_000,
    },
  );
  const out = r.out.slice(-4000);
  if (test === "abort") {
    if (/abort|no self-test|not running/i.test(out) || r.code === 0)
      return { target: row.device, result: `Stopped the self-test on ${row.device}.` };
    throw new DriveFailed(
      `The self-test on ${row.device} could not be stopped: ${out.slice(-400)}`,
    );
  }
  const begun = /Testing has begun|Self-test has begun|self-test.*started/i.test(out);
  if (!begun)
    throw new DriveFailed(
      /in progress/i.test(out)
        ? `${row.device} is already running a self-test. Stop it first, or wait for it to finish.`
        : `${row.device} did not start the ${test} self-test: ${out.slice(-400)}`,
    );
  const minutes = /Please wait (\d+) minutes/i.exec(out)?.[1];
  return {
    target: row.device,
    result: `Started the ${test} self-test on ${row.device}${minutes ? `; the drive expects it to take about ${minutes} minutes` : ""}. Your files are not touched.`,
    data: { test, ...(minutes ? { minutes: Number(minutes) } : {}) },
  };
}

/** How much each speed sample reads (direct, so the system's cache does not flatter it). */
const SAMPLE_BYTES = 512 * 1024 * 1024;
const BLOCK = 4 * 1024 * 1024;

/**
 * drive.speed: a read-only speed test. Direct reads of 512 MB at the start, the middle and near
 * the end of the drive (a hard drive is fastest at the start): nothing is ever written.
 */
/** Each speed sample's limit: three of them stay under Hearth's 7-minute wait for the helper. */
const SAMPLE_TIMEOUT_MS = 120_000;

export async function driveSpeed(params: Params, deps: DriveDeps) {
  const row = await driveOf(params, deps);
  const dd = await programPath(["/usr/bin/dd", "/bin/dd"], deps.exists ?? realExists);
  if (!dd) throw new DriveRefused("dd is not on this machine.");
  const size = row.sizeBytes ?? 0;
  if (size < SAMPLE_BYTES * 3)
    throw new DriveRefused(`${row.device} is too small for a speed test (it needs 1.5 GB).`);
  const blocks = Math.floor(size / BLOCK);
  const count = SAMPLE_BYTES / BLOCK;
  const points = [
    { where: "start", skip: 0 },
    { where: "middle", skip: Math.floor(blocks / 2) },
    { where: "end", skip: Math.max(0, blocks - count - 1) },
  ];
  const samples: { where: string; mbPerSecond: number; seconds: number }[] = [];
  for (const p of points) {
    const t0 = deps.now();
    const r = await deps.run(
      dd,
      [
        `if=${row.device}`,
        "of=/dev/null",
        `bs=${BLOCK}`,
        `count=${count}`,
        `skip=${p.skip}`,
        "iflag=direct",
        "status=none",
      ],
      // Three samples stay well inside Hearth's 7-minute wait for the helper (socketTransport):
      // a drive too slow to read 512 MB in 2 minutes is reported as such, not lost to a timeout.
      { timeoutMs: SAMPLE_TIMEOUT_MS },
    );
    const seconds = Math.max(0.001, (deps.now() - t0) / 1000);
    if (r.code !== 0)
      throw new DriveFailed(
        `Reading ${row.device} at its ${p.where} failed${seconds * 1000 >= SAMPLE_TIMEOUT_MS - 1000 ? " (it took over 2 minutes: the drive reads slower than 4 MB/s there)" : ""}: ${r.out.slice(-300)}`,
      );
    samples.push({
      where: p.where,
      seconds: Math.round(seconds * 10) / 10,
      mbPerSecond: Math.round(SAMPLE_BYTES / 1e6 / seconds),
    });
  }
  return {
    target: row.device,
    result: `Read speed of ${row.device}: ${samples.map((s) => `${s.where} ${s.mbPerSecond} MB/s`).join(", ")}. Nothing was written.`,
    data: { samples, sampleBytes: SAMPLE_BYTES },
  };
}
