import fs from "node:fs/promises";
import path from "node:path";

/**
 * Health readings for investigating "it's slow / it keeps stopping" (docs/design/INVESTIGATION.md).
 * All of it comes from files Linux keeps for every account (/proc and /sys): no commands, no
 * privileges, nothing changed. Parsers are pure so they are tested on real samples.
 */

/** Reads files under /proc and /sys (a different root in tests). */
export interface HostFiles {
  read(p: string): Promise<string>;
  list(dir: string): Promise<string[]>;
  link(p: string): Promise<string>;
}

export function hostFiles(root = "/"): HostFiles {
  const at = (p: string) => path.join(root, p);
  return {
    read: (p) => fs.readFile(at(p), "utf8"),
    list: (d) => fs.readdir(at(d)),
    link: (p) => fs.readlink(at(p)),
  };
}

// ---- Network cards ----

export interface NicReading {
  name: string;
  driver?: string;
  /** PCI vendor and device ids ("0x10ec", "0x8125"), for known risky cards. */
  vendor?: string;
  device?: string;
  /** Link speed in Mb/s, when the link is up. */
  speedMbps?: number;
  duplex?: string;
  up: boolean;
  carrierChanges: number;
  rxErrors: number;
  txErrors: number;
  rxDropped: number;
  txDropped: number;
  /** Times the kernel found this card's send queue frozen (all queues), since the driver loaded. */
  txTimeouts: number;
}

const num = (s: string | undefined) => {
  const n = Number((s ?? "").trim());
  return Number.isFinite(n) ? n : 0;
};

async function quiet<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch {
    return undefined;
  }
}

/** The physical network cards (the ones with a device behind them: no Docker bridges, no veth). */
export async function readNics(files: HostFiles): Promise<NicReading[]> {
  const names = await files.list("/sys/class/net");
  const out: NicReading[] = [];
  for (const name of names.sort()) {
    const base = `/sys/class/net/${name}`;
    const driverLink = await quiet(files.link(`${base}/device/driver`));
    if (
      driverLink === undefined &&
      (await quiet(files.read(`${base}/device/uevent`))) === undefined
    )
      continue;
    const stat = (s: string) => quiet(files.read(`${base}/statistics/${s}`));
    const queues = (await quiet(files.list(`${base}/queues`))) ?? [];
    let txTimeouts = 0;
    for (const q of queues.filter((q) => q.startsWith("tx-")))
      txTimeouts += num(await quiet(files.read(`${base}/queues/${q}/tx_timeout`)));
    const oper = (await quiet(files.read(`${base}/operstate`)))?.trim();
    const speed = num(await quiet(files.read(`${base}/speed`)));
    const vendor = (await quiet(files.read(`${base}/device/vendor`)))?.trim();
    const device = (await quiet(files.read(`${base}/device/device`)))?.trim();
    const duplex = (await quiet(files.read(`${base}/duplex`)))?.trim();
    out.push({
      name,
      ...(driverLink ? { driver: path.basename(driverLink) } : {}),
      ...(vendor ? { vendor } : {}),
      ...(device ? { device } : {}),
      ...(oper === "up" && speed > 0 ? { speedMbps: speed } : {}),
      ...(duplex && oper === "up" ? { duplex } : {}),
      up: oper === "up",
      carrierChanges: num(await quiet(files.read(`${base}/carrier_changes`))),
      rxErrors: num(await stat("rx_errors")),
      txErrors: num(await stat("tx_errors")),
      rxDropped: num(await stat("rx_dropped")),
      txDropped: num(await stat("tx_dropped")),
      txTimeouts,
    });
  }
  return out;
}

// ---- Resent data (TCP retransmits) ----

export interface TcpCounters {
  outSegs: number;
  retransSegs: number;
}

/** The Tcp lines of /proc/net/snmp (a header line, then a values line). */
export function parseSnmpTcp(text: string): TcpCounters | undefined {
  const lines = text.split("\n").filter((l) => l.startsWith("Tcp:"));
  if (lines.length < 2) return undefined;
  const keys = lines[0]!.trim().split(/\s+/).slice(1);
  const vals = lines[1]!.trim().split(/\s+/).slice(1).map(Number);
  const get = (k: string) => vals[keys.indexOf(k)];
  const outSegs = get("OutSegs");
  const retransSegs = get("RetransSegs");
  if (outSegs === undefined || retransSegs === undefined) return undefined;
  return { outSegs, retransSegs };
}

export interface TcpRate {
  /** Segments sent in the sample window. */
  sent: number;
  resent: number;
  /** Percent of what was sent that had to be sent again. */
  percent: number;
}

export function tcpRate(before: TcpCounters, after: TcpCounters): TcpRate {
  const sent = Math.max(0, after.outSegs - before.outSegs);
  const resent = Math.max(0, after.retransSegs - before.retransSegs);
  return { sent, resent, percent: sent ? (resent / sent) * 100 : 0 };
}

/** Over this much resent, with real traffic flowing, data is being lost on the way. */
export const RESENT_PROBLEM_PERCENT = 2;
export const RESENT_ATTENTION_PERCENT = 0.5;
/** Fewer segments than this in a window is too little traffic to judge. */
export const RESENT_MIN_SEGMENTS = 2000;

// ---- Pressure (waiting on CPU, memory, disk) ----

export interface Pressure {
  /** Percent of the last minute some work waited. */
  some60: number;
  /** Percent of the last minute everything waited (not for cpu on older kernels). */
  full60: number;
}

export function parsePressure(text: string): Pressure | undefined {
  const pick = (kind: string) => {
    const m = new RegExp(`^${kind} .*avg60=([\\d.]+)`, "m").exec(text);
    return m ? Number(m[1]) : undefined;
  };
  const some60 = pick("some");
  if (some60 === undefined) return undefined;
  return { some60, full60: pick("full") ?? 0 };
}

export interface SwapCounters {
  pagesIn: number;
  pagesOut: number;
}

export function parseVmstatSwap(text: string): SwapCounters | undefined {
  const get = (k: string) => {
    const m = new RegExp(`^${k} (\\d+)`, "m").exec(text);
    return m ? Number(m[1]) : undefined;
  };
  const pagesIn = get("pswpin");
  const pagesOut = get("pswpout");
  return pagesIn === undefined || pagesOut === undefined ? undefined : { pagesIn, pagesOut };
}

export interface PressureReading {
  cpu?: Pressure;
  memory?: Pressure;
  io?: Pressure;
  swap?: SwapCounters;
}

export async function readPressure(files: HostFiles): Promise<PressureReading> {
  const p = async (k: string) => {
    const t = await quiet(files.read(`/proc/pressure/${k}`));
    return t === undefined ? undefined : parsePressure(t);
  };
  const vm = await quiet(files.read("/proc/vmstat"));
  const swap = vm === undefined ? undefined : parseVmstatSwap(vm);
  const [cpu, memory, io] = [await p("cpu"), await p("memory"), await p("io")];
  return {
    ...(cpu ? { cpu } : {}),
    ...(memory ? { memory } : {}),
    ...(io ? { io } : {}),
    ...(swap ? { swap } : {}),
  };
}

// ---- The kernel log ----

export type KernelEventKind =
  | "nic-tx-timeout"
  | "out-of-memory"
  | "disk-error"
  | "link-down"
  | "hardware-error"
  | "overheating";

export interface KernelEvent {
  kind: KernelEventKind;
  at?: string;
  /** The network card or disk named in the line, when there is one. */
  subject?: string;
  line: string;
}

const KERNEL_PATTERNS: [KernelEventKind, RegExp, number?][] = [
  // "r8169 0000:04:00.0 enp4s0: NETDEV WATCHDOG: CPU: 9: transmit queue 0 timed out 5304 ms"
  ["nic-tx-timeout", /\s([\w.-]+): NETDEV WATCHDOG\b/, 1],
  ["out-of-memory", /Out of memory: Killed process \d+ \(([^)]+)\)/, 1],
  [
    "disk-error",
    /(?:I\/O error, dev (\w+)|blk_update_request: I\/O error.*dev (\w+)|ata\d+(?:\.\d+)?: (?:hard resetting link|failed command))/,
  ],
  ["link-down", /\s([\w.-]+): Link is Down\b/, 1],
  ["hardware-error", /(?:Hardware Error|Machine check events logged|mce: \[Hardware Error\])/],
  ["overheating", /(?:temperature above threshold|cpu clock throttled)/i],
];

/** Lines of `journalctl -k -o short-iso`, classified; lines that match nothing are left out. */
export function parseKernelLog(text: string): KernelEvent[] {
  const out: KernelEvent[] = [];
  for (const line of text.split("\n")) {
    for (const [kind, re, group] of KERNEL_PATTERNS) {
      const m = re.exec(line);
      if (!m) continue;
      const at = /^(\d{4}-\d{2}-\d{2}T[\d:]+(?:[+-]\d{2}:?\d{2}|Z)?)/.exec(line)?.[1];
      const subject = group ? m[group] : m.slice(1).find(Boolean);
      out.push({
        kind,
        ...(at ? { at } : {}),
        ...(subject ? { subject } : {}),
        line: line.trim().slice(0, 300),
      });
      break;
    }
  }
  return out;
}

/** The journalctl call for kernel warnings and worse, since a time ("-24h" or an ISO time). */
export const kernelLogArgs = (since: string) => [
  "-k",
  "-p",
  "warning",
  "--since",
  since,
  "--no-pager",
  "-o",
  "short-iso",
  "-n",
  "2000",
];

// ---- Known risky network cards ----

/**
 * Cards known to freeze on a given Linux driver. Realtek's 2.5 Gb RTL8125 on the kernel's
 * general r8169 driver: the send queue times out under load (seen 2026-12-09 and 12-11).
 */
export const RISKY_NICS: {
  vendor: string;
  device: string;
  driver: string;
  card: string;
  /** The lasting fix, as a phrase (no full stop). */
  remedy: string;
}[] = [
  {
    vendor: "0x10ec",
    device: "0x8125",
    driver: "r8169",
    card: "Realtek RTL8125 (2.5 Gb)",
    remedy:
      "Realtek's own driver for this card (r8125), keeping the current one as a fallback, or a network card with an Intel chip, which Linux supports well",
  },
];

export function riskyNic(n: NicReading) {
  return RISKY_NICS.find(
    (r) => r.vendor === n.vendor && r.device === n.device && r.driver === n.driver,
  );
}
