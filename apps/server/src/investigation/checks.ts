import type { CheckItem } from "@dragon-control/core";
import {
  RESENT_ATTENTION_PERCENT,
  RESENT_MIN_SEGMENTS,
  RESENT_PROBLEM_PERCENT,
  kernelLogArgs,
  parseKernelLog,
  parseSnmpTcp,
  readNics,
  readPressure,
  riskyNic,
  tcpRate,
  type HostFiles,
  type KernelEvent,
  type NicReading,
  type PressureReading,
  type TcpCounters,
} from "./readings";

/**
 * The read-only checks of "Check my setup" and of Ember's investigations
 * (docs/design/INVESTIGATION.md): each turns readings into a plain verdict with its evidence.
 * A check that could not look says so ("unseen"); it is never reported as healthy.
 */

export type { CheckArea, CheckItem, CheckStatus } from "@dragon-control/core";

/** Runs a fixed command without a shell (admin/host.ts's Runner). */
export type Run = (
  cmd: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ code: number; out: string }>;

export interface CheckEnv {
  files: HostFiles;
  run: Run;
  /** How long to watch counters move (5 s; 0 in tests). */
  sampleMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const pct = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)}%`;

// ---- Network cards ----

export function judgeNics(
  before: NicReading[],
  after: NicReading[],
  kernel: KernelEvent[],
): CheckItem[] {
  const items: CheckItem[] = [];
  for (const n of after) {
    if (!n.up) continue;
    const was = before.find((b) => b.name === n.name);
    const froze = kernel.filter((e) => e.kind === "nic-tx-timeout" && e.subject === n.name);
    const risky = riskyNic(n);
    const evidence = [
      `${n.name}: ${n.driver ?? "unknown driver"}${n.speedMbps ? `, ${n.speedMbps} Mb/s` : ""}${n.duplex ? ` ${n.duplex} duplex` : ""}`,
      `Send queue frozen ${n.txTimeouts} time${n.txTimeouts === 1 ? "" : "s"} since the driver loaded`,
      `Errors: ${n.rxErrors} receiving, ${n.txErrors} sending; dropped: ${n.rxDropped} receiving, ${n.txDropped} sending`,
      ...froze.slice(-3).map((e) => e.line),
    ];
    if (froze.length) {
      items.push({
        area: "network",
        status: "problem",
        title: `The network card ${n.name} froze`,
        detail: `Its send queue stopped ${froze.length} time${froze.length === 1 ? "" : "s"} in the last day. While that happens, sending slows to a crawl: videos stop with a loading circle and remote access crawls, while downloads (receiving) look fine. Resetting the network link clears it${risky ? `. This card, the ${risky.card} on the ${risky.driver} driver, is known for it; the lasting fix is ${risky.remedy}` : ""}.`,
        evidence,
      });
      continue;
    }
    const errorsNow = was ? n.txErrors - was.txErrors + (n.rxErrors - was.rxErrors) : 0;
    if (errorsNow > 0) {
      items.push({
        area: "network",
        status: "attention",
        title: `${n.name} is reporting errors right now`,
        detail: `${errorsNow} errors in a few seconds. A worn cable, a bad port, or a driver problem; try another cable or port first.`,
        evidence,
      });
      continue;
    }
    if (n.speedMbps !== undefined && n.speedMbps < 1000) {
      items.push({
        area: "network",
        status: "attention",
        title: `${n.name} is connected at only ${n.speedMbps} Mb/s`,
        detail:
          "Fast enough to browse, too slow for several 4K streams. Usually a damaged cable or one with fewer wires inside (try another), or an old switch.",
        evidence,
      });
      continue;
    }
    if (n.duplex === "half") {
      items.push({
        area: "network",
        status: "attention",
        title: `${n.name} is on half duplex`,
        detail:
          "It can only send or receive at once, which is slow; usually a cable or switch problem.",
        evidence,
      });
      continue;
    }
    items.push({
      area: "network",
      status: n.txTimeouts > 0 || risky ? "attention" : "ok",
      title:
        n.txTimeouts > 0
          ? `${n.name} works now, but its send queue has frozen before`
          : risky
            ? `${n.name} works, on a card known to freeze`
            : `${n.name} is healthy`,
      detail:
        n.txTimeouts > 0
          ? `It froze ${n.txTimeouts} time${n.txTimeouts === 1 ? "" : "s"} since the server last started, not in the last day. Hearth keeps watching it${risky ? `; the lasting fix is ${risky.remedy}` : ""}.`
          : risky
            ? `The ${risky.card} on the ${risky.driver} driver can freeze under load. Hearth watches for it; if it happens, the lasting fix is ${risky.remedy}.`
            : "No errors, no freezes, full speed.",
      evidence,
    });
  }
  return items;
}

// ---- Resent data ----

export interface NetSpace {
  /** "this server" or a container's name. */
  name: string;
  before: TcpCounters;
  after: TcpCounters;
}

export function judgeResent(spaces: NetSpace[]): CheckItem[] {
  const items: CheckItem[] = [];
  const quiet: string[] = [];
  for (const s of spaces) {
    const r = tcpRate(s.before, s.after);
    const where = s.name === "this server" ? "This server" : s.name;
    const ev = [`${where}: ${r.resent} of ${r.sent} pieces resent (${pct(r.percent)})`];
    if (r.sent < RESENT_MIN_SEGMENTS) {
      quiet.push(s.name);
      continue;
    }
    if (r.percent >= RESENT_PROBLEM_PERCENT)
      items.push({
        area: "resent",
        status: "problem",
        title: `${where} is losing data on the network`,
        detail: `${pct(r.percent)} of what it sent had to be sent again (healthy is well under ${RESENT_ATTENTION_PERCENT}%). Streams stall when this happens. Look at the network card, the cable, and the kernel log.`,
        evidence: ev,
      });
    else if (r.percent >= RESENT_ATTENTION_PERCENT)
      items.push({
        area: "resent",
        status: "attention",
        title: `${where} is resending some data`,
        detail: `${pct(r.percent)} of what it sent had to be sent again. Not enough to stall a stream yet; worth watching.`,
        evidence: ev,
      });
    else
      items.push({
        area: "resent",
        status: "ok",
        title: `${where} sends cleanly`,
        detail: `${pct(r.percent)} resent.`,
        evidence: ev,
      });
  }
  if (quiet.length)
    items.push({
      area: "resent",
      status: "ok",
      title: "Not enough traffic to judge the rest",
      detail: `${quiet.length === 1 ? `${quiet[0]} sent` : `${quiet.length} containers sent`} too little while Hearth watched to tell. If a stream is stalling, run this again while it plays.`,
    });
  return items;
}

// ---- Pressure ----

export function judgePressure(
  before: PressureReading,
  after: PressureReading,
  seconds: number,
): CheckItem[] {
  const items: CheckItem[] = [];
  const m = after.memory;
  const io = after.io;
  const cpu = after.cpu;
  const swapRate =
    before.swap && after.swap && seconds > 0
      ? (after.swap.pagesIn - before.swap.pagesIn + (after.swap.pagesOut - before.swap.pagesOut)) /
        seconds
      : undefined;
  if (!m && !io && !cpu)
    return [
      {
        area: "pressure",
        status: "unseen",
        title: "Couldn't read how busy this server is",
        detail: "This system doesn't report pressure (an older Linux, or not Linux).",
      },
    ];
  const ev = [
    cpu ? `Waiting for the processor: ${pct(cpu.some60)} of the last minute` : undefined,
    m ? `Waiting for memory: ${pct(m.some60)} (everything stalled ${pct(m.full60)})` : undefined,
    io
      ? `Waiting for the disks: ${pct(io.some60)} (everything stalled ${pct(io.full60)})`
      : undefined,
    swapRate !== undefined ? `Swapping: ${Math.round(swapRate)} pages a second` : undefined,
  ].filter((x): x is string => Boolean(x));
  if ((m && m.full60 >= 5) || (swapRate ?? 0) >= 1000)
    items.push({
      area: "pressure",
      status: "problem",
      title: "This server is out of memory",
      detail:
        "It is moving memory to the disk and back (swapping) so much that everything waits. Apps open slowly and streams can stall. Find what is using the memory (Ember can) and stop or limit it.",
      evidence: ev,
    });
  else if ((m && m.some60 >= 10) || (swapRate ?? 0) >= 100)
    items.push({
      area: "pressure",
      status: "attention",
      title: "Memory is tight",
      detail:
        "Some work is waiting for memory. Not slowing everything yet; worth a look if it feels sluggish.",
      evidence: ev,
    });
  if (io && io.full60 >= 25)
    items.push({
      area: "pressure",
      status: "problem",
      title: "Everything is waiting on the disks",
      detail:
        "A disk is too busy or struggling. Big copies, a scan, or a failing disk; check what is reading and the disk's health.",
      evidence: ev,
    });
  else if (io && io.full60 >= 10)
    items.push({
      area: "pressure",
      status: "attention",
      title: "The disks are busy",
      detail:
        "Work is waiting on the disks part of the time; a scan or a big copy is the usual reason.",
      evidence: ev,
    });
  if (cpu && cpu.some60 >= 50)
    items.push({
      area: "pressure",
      status: "attention",
      title: "The processor is fully busy",
      detail: "Work is queuing for the processor. Transcoding several streams is the usual reason.",
      evidence: ev,
    });
  if (!items.length)
    items.push({
      area: "pressure",
      status: "ok",
      title: "Memory, disks and processor have room",
      detail: "Nothing is waiting on them.",
      evidence: ev,
    });
  return items;
}

// ---- The kernel log (the parts the network check doesn't cover) ----

export function judgeKernel(events: KernelEvent[]): CheckItem[] {
  const items: CheckItem[] = [];
  const of = (k: KernelEvent["kind"]) => events.filter((e) => e.kind === k);
  const oom = of("out-of-memory");
  if (oom.length) {
    const names = [...new Set(oom.map((e) => e.subject).filter(Boolean))].slice(0, 5);
    items.push({
      area: "kernel",
      status: "problem",
      title: "Programs were killed for running out of memory",
      detail: `The system stopped ${names.join(", ") || "programs"} to free memory (${oom.length} time${oom.length === 1 ? "" : "s"} in the last day). Whatever was using them broke at that moment.`,
      evidence: oom.slice(-3).map((e) => e.line),
    });
  }
  const disk = of("disk-error");
  if (disk.length)
    items.push({
      area: "kernel",
      status: "problem",
      title: "A disk reported errors",
      detail: `${disk.length} disk error${disk.length === 1 ? "" : "s"} in the last day. A loose cable or a failing disk; check the disk's health and that your backups are current.`,
      evidence: disk.slice(-3).map((e) => e.line),
    });
  const hw = of("hardware-error");
  if (hw.length)
    items.push({
      area: "kernel",
      status: "problem",
      title: "The hardware reported an error",
      detail: "The processor or memory reported a hardware error. Rare, and worth looking at.",
      evidence: hw.slice(-3).map((e) => e.line),
    });
  const hot = of("overheating");
  if (hot.length)
    items.push({
      area: "kernel",
      status: "attention",
      title: "The processor got too hot",
      detail: "It slowed itself down to cool off. Check the fans and airflow.",
      evidence: hot.slice(-3).map((e) => e.line),
    });
  const down = of("link-down");
  if (down.length >= 3)
    items.push({
      area: "kernel",
      status: "attention",
      title: "The network connection keeps dropping",
      detail: `The link went down ${down.length} times in the last day: a loose cable, a bad port, or a power-saving setting.`,
      evidence: down.slice(-3).map((e) => e.line),
    });
  if (!items.length)
    items.push({
      area: "kernel",
      status: "ok",
      title: "No hardware or driver trouble in the system log",
      detail: "No disk errors, memory kills, overheating, or hardware errors in the last day.",
    });
  return items;
}

// ---- Collecting ----

async function containerSpaces(run: Run): Promise<{ name: string; pid: number }[]> {
  const ps = await run("docker", ["ps", "--format", "{{.Names}}"], 15_000);
  if (ps.code !== 0) return [];
  const names = ps.out
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(s));
  if (!names.length) return [];
  const ins = await run(
    "docker",
    ["inspect", "--format", "{{.Name}} {{.State.Pid}} {{.HostConfig.NetworkMode}}", "--", ...names],
    15_000,
  );
  return ins.out
    .split("\n")
    .map((l) => l.trim().split(/\s+/))
    .filter(
      ([, pid, mode]) => Number(pid) > 0 && mode !== "host" && !mode?.startsWith("container:"),
    )
    .map(([name, pid]) => ({ name: name!.replace(/^\//, ""), pid: Number(pid) }));
}

async function snmpOf(files: HostFiles, file: string): Promise<TcpCounters | undefined> {
  try {
    return parseSnmpTcp(await files.read(file));
  } catch {
    return undefined;
  }
}

export interface HostCheckResult {
  items: CheckItem[];
  nics: NicReading[];
  kernel: KernelEvent[];
}

/** Every host check, sampling counters over a few seconds. */
export async function runHostChecks(env: CheckEnv): Promise<HostCheckResult> {
  const sampleMs = env.sampleMs ?? 5000;
  const sleep = env.sleep ?? wait;
  const items: CheckItem[] = [];

  let kernel: KernelEvent[] = [];
  let kernelSeen: boolean;
  try {
    const r = await env.run("journalctl", kernelLogArgs("-24h"), 30_000);
    kernel = parseKernelLog(r.out);
    kernelSeen = r.code === 0;
  } catch {
    kernelSeen = false;
  }

  const nicsBefore = await readNics(env.files).catch(() => undefined);
  const pressureBefore = await readPressure(env.files);
  const spaces: { name: string; file: string; before?: TcpCounters }[] = [
    { name: "this server", file: "/proc/net/snmp" },
    ...(await containerSpaces(env.run).catch(() => [])).map((c) => ({
      name: c.name,
      file: `/proc/${c.pid}/net/snmp`,
    })),
  ];
  for (const s of spaces) s.before = await snmpOf(env.files, s.file);

  await sleep(sampleMs);

  const nicsAfter = await readNics(env.files).catch(() => undefined);
  const pressureAfter = await readPressure(env.files);
  const measured: NetSpace[] = [];
  for (const s of spaces) {
    const after = await snmpOf(env.files, s.file);
    if (s.before && after) measured.push({ name: s.name, before: s.before, after });
  }

  if (nicsAfter) items.push(...judgeNics(nicsBefore ?? nicsAfter, nicsAfter, kernel));
  else
    items.push({
      area: "network",
      status: "unseen",
      title: "Couldn't read the network cards",
      detail: "This system doesn't list them where Linux keeps them (not Linux, or restricted).",
    });
  if (measured.length) items.push(...judgeResent(measured));
  else
    items.push({
      area: "resent",
      status: "unseen",
      title: "Couldn't measure resent data",
      detail: "The network counters weren't readable here.",
    });
  items.push(...judgePressure(pressureBefore, pressureAfter, sampleMs / 1000));
  if (kernelSeen) items.push(...judgeKernel(kernel));
  else
    items.push({
      area: "kernel",
      status: "unseen",
      title: "Couldn't read the system log",
      detail:
        "Hearth's account can't read the kernel log. On most Linux systems, adding it to the adm or systemd-journal group lets it.",
    });
  return { items, nics: nicsAfter ?? [], kernel };
}

/** The checks as plain text, for a diagnostic's output. */
export function checksText(items: CheckItem[]): string {
  return items
    .map((i) =>
      [
        `[${i.status.toUpperCase()}] ${i.title}`,
        `  ${i.detail}`,
        ...(i.evidence ?? []).map((e) => `  - ${e}`),
      ].join("\n"),
    )
    .join("\n\n");
}
