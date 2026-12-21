import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  judgeKernel,
  judgeNics,
  judgePressure,
  judgeResent,
  runHostChecks,
  type Run,
} from "./checks";
import {
  hostFiles,
  parseKernelLog,
  parsePressure,
  parseSnmpTcp,
  parseVmstatSwap,
  readNics,
  riskyNic,
  tcpRate,
} from "./readings";

// Real samples from the server where a show kept stopping (2026-12-11).
const SNMP = `Ip: Forwarding DefaultTTL
Ip: 1 64
Tcp: RtoAlgorithm RtoMin RtoMax MaxConn ActiveOpens PassiveOpens AttemptFails EstabResets CurrEstab InSegs OutSegs RetransSegs InErrs OutRsts InCsumErrors
Tcp: 1 200 120000 -1 4112791 971408 302410 83084 27 3538624559 7399015903 2437316 380 716764 45
Udp: InDatagrams NoPorts
Udp: 1 2
`;
const PSI_IDLE = `some avg10=0.00 avg60=0.00 avg300=0.00 total=2528607259
full avg10=0.00 avg60=0.00 avg300=0.00 total=2479843235
`;
const WATCHDOG =
  "2026-12-09T10:25:25-08:00 homelab kernel: r8169 0000:04:00.0 enp4s0: NETDEV WATCHDOG: CPU: 9: transmit queue 0 timed out 5304 ms";

const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await fs.rm(r, { recursive: true, force: true });
});

/** A fake /sys and /proc with one Realtek card, one Docker bridge, and Plex's own network. */
async function fakeHost(o: { txTimeout?: string; plexRetrans?: [number, number] } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "hearth-inv-"));
  roots.push(root);
  const put = async (p: string, s: string) => {
    await fs.mkdir(path.dirname(path.join(root, p)), { recursive: true });
    await fs.writeFile(path.join(root, p), s);
  };
  const nic = "/sys/class/net/enp4s0";
  await put(`${nic}/operstate`, "up\n");
  await put(`${nic}/speed`, "1000\n");
  await put(`${nic}/duplex`, "full\n");
  await put(`${nic}/carrier_changes`, "5\n");
  await put(`${nic}/device/vendor`, "0x10ec\n");
  await put(`${nic}/device/device`, "0x8125\n");
  await put(`${nic}/device/uevent`, "DRIVER=r8169\n");
  await fs.mkdir(path.join(root, "drivers/r8169"), { recursive: true });
  await fs.symlink(
    path.join(root, "drivers/r8169"),
    path.join(root, nic, "device/driver"),
    "junction",
  );
  for (const [k, v] of Object.entries({
    rx_errors: 0,
    tx_errors: 200,
    rx_dropped: 30,
    tx_dropped: 39,
  }))
    await put(`${nic}/statistics/${k}`, `${v}\n`);
  await put(`${nic}/queues/tx-0/tx_timeout`, `${o.txTimeout ?? "48"}\n`);
  await put(`${nic}/queues/rx-0/rps_cpus`, "0\n");
  // A Docker bridge: no device behind it.
  await put("/sys/class/net/docker0/operstate", "up\n");
  await put("/proc/net/snmp", SNMP);
  for (const k of ["cpu", "memory", "io"]) await put(`/proc/pressure/${k}`, PSI_IDLE);
  await put("/proc/vmstat", "pswpin 838654\npswpout 1737975\n");
  const [out, re] = o.plexRetrans ?? [1579460, 41721];
  await put("/proc/958485/net/snmp", `Tcp: OutSegs RetransSegs\nTcp: ${out} ${re}\n`);
  return root;
}

describe("readings", () => {
  it("reads the physical card, not Docker's bridge, with its frozen-queue count", async () => {
    const nics = await readNics(hostFiles(await fakeHost()));
    expect(nics).toHaveLength(1);
    expect(nics[0]).toMatchObject({
      name: "enp4s0",
      driver: "r8169",
      vendor: "0x10ec",
      device: "0x8125",
      speedMbps: 1000,
      up: true,
      txErrors: 200,
      txTimeouts: 48,
    });
    expect(riskyNic(nics[0]!)?.card).toMatch(/RTL8125/);
  });

  it("parses the TCP counters, pressure, and swap", () => {
    expect(parseSnmpTcp(SNMP)).toEqual({ outSegs: 7399015903, retransSegs: 2437316 });
    expect(parseSnmpTcp("Tcp: OutSegs RetransSegs\nTcp: 10 1\n")).toEqual({
      outSegs: 10,
      retransSegs: 1,
    });
    expect(parsePressure(PSI_IDLE)).toEqual({ some60: 0, full60: 0 });
    expect(parseVmstatSwap("pswpin 5\npswpout 7\n")).toEqual({ pagesIn: 5, pagesOut: 7 });
    expect(tcpRate({ outSegs: 0, retransSegs: 0 }, { outSegs: 1000, retransSegs: 30 })).toEqual({
      sent: 1000,
      resent: 30,
      percent: 3,
    });
  });

  it("finds the frozen network card and other trouble in the kernel log", () => {
    const ev = parseKernelLog(
      [
        WATCHDOG,
        "2026-12-09T10:30:00-08:00 homelab kernel: usb 1-2: new high-speed USB device",
        "2026-12-09T11:00:00-08:00 homelab kernel: Out of memory: Killed process 4242 (jellyfin) total-vm:1kB",
        "2026-12-09T12:00:00-08:00 homelab kernel: I/O error, dev sdb, sector 1234 op 0x0:(READ)",
      ].join("\n"),
    );
    expect(ev.map((e) => [e.kind, e.subject])).toEqual([
      ["nic-tx-timeout", "enp4s0"],
      ["out-of-memory", "jellyfin"],
      ["disk-error", "sdb"],
    ]);
    expect(ev[0]!.at).toBe("2026-12-09T10:25:25-08:00");
  });
});

describe("judging", () => {
  const nic = {
    name: "enp4s0",
    driver: "r8169",
    vendor: "0x10ec",
    device: "0x8125",
    speedMbps: 1000,
    up: true,
    carrierChanges: 5,
    rxErrors: 0,
    txErrors: 0,
    rxDropped: 0,
    txDropped: 0,
    txTimeouts: 0,
  };

  it("a card that froze today is the problem, with the lasting fix", () => {
    const [item] = judgeNics([nic], [{ ...nic, txTimeouts: 3 }], parseKernelLog(WATCHDOG));
    expect(item).toMatchObject({ status: "problem", title: "The network card enp4s0 froze" });
    expect(item!.detail).toMatch(/loading circle/);
    expect(item!.detail).toMatch(/r8125/);
    expect(item!.evidence).toContain(WATCHDOG);
  });

  it("an older freeze, a slow link, and a healthy card", () => {
    expect(judgeNics([nic], [{ ...nic, txTimeouts: 48 }], [])[0]).toMatchObject({
      status: "attention",
      title: "enp4s0 works now, but its send queue has frozen before",
    });
    expect(judgeNics([nic], [{ ...nic, speedMbps: 100 }], [])[0]!.status).toBe("attention");
    const plain = { ...nic, vendor: "0x8086", device: "0x15f3", driver: "igc" };
    expect(judgeNics([plain], [plain], [])[0]).toMatchObject({ status: "ok" });
  });

  it("resent data: Plex's own network losing data while the server-wide number looks fine", () => {
    const items = judgeResent([
      {
        name: "this server",
        before: { outSegs: 0, retransSegs: 0 },
        after: { outSegs: 1_000_000, retransSegs: 300 },
      },
      {
        name: "plex",
        before: { outSegs: 0, retransSegs: 0 },
        after: { outSegs: 100_000, retransSegs: 2_600 },
      },
      {
        name: "sonarr",
        before: { outSegs: 0, retransSegs: 0 },
        after: { outSegs: 20, retransSegs: 0 },
      },
    ]);
    expect(items.map((i) => [i.title, i.status])).toEqual([
      ["This server sends cleanly", "ok"],
      ["plex is losing data on the network", "problem"],
      ["Not enough traffic to judge the rest", "ok"],
    ]);
  });

  it("pressure: swapping hard is a memory problem; idle is fine; unreadable is unseen", () => {
    const idle = {
      cpu: { some60: 0, full60: 0 },
      memory: { some60: 0, full60: 0 },
      io: { some60: 0, full60: 0 },
    };
    expect(judgePressure(idle, idle, 5)).toEqual([expect.objectContaining({ status: "ok" })]);
    const swapping = judgePressure(
      { ...idle, swap: { pagesIn: 0, pagesOut: 0 } },
      { ...idle, memory: { some60: 40, full60: 12 }, swap: { pagesIn: 6000, pagesOut: 6000 } },
      5,
    );
    expect(swapping[0]).toMatchObject({ status: "problem", title: "This server is out of memory" });
    expect(judgePressure({}, {}, 5)[0]!.status).toBe("unseen");
  });

  it("kernel: memory kills and disk errors are problems; a clean log says so", () => {
    expect(judgeKernel([])[0]!.status).toBe("ok");
    const items = judgeKernel(
      parseKernelLog(
        "x kernel: Out of memory: Killed process 1 (plex)\nx kernel: I/O error, dev sda, sector 9",
      ),
    );
    expect(items.map((i) => i.status)).toEqual(["problem", "problem"]);
    expect(items[0]!.detail).toMatch(/plex/);
  });
});

describe("runHostChecks", () => {
  it("replays the stalled show: the frozen card and Plex's lost data, read only", async () => {
    const root = await fakeHost();
    const calls: string[] = [];
    let plexSent = 1579460;
    const run: Run = async (cmd, args) => {
      calls.push(`${cmd} ${args.join(" ")}`);
      if (cmd === "journalctl")
        return { code: 0, out: WATCHDOG.replace("2026-12-09", "2026-12-11") };
      if (args[0] === "ps") return { code: 0, out: "plex\nsonarr\n" };
      if (args[0] === "inspect")
        return { code: 0, out: "/plex 958485 plex_default\n/sonarr 1 host\n" };
      return { code: 1, out: "" };
    };
    const files = hostFiles(root);
    const res = await runHostChecks({
      files,
      run,
      sampleMs: 0,
      // While Hearth watches, Plex sends 100,000 pieces and resends 3,000 of them.
      sleep: async () => {
        plexSent += 100_000;
        await fs.writeFile(
          path.join(root, "/proc/958485/net/snmp"),
          `Tcp: OutSegs RetransSegs\nTcp: ${plexSent} ${41721 + 3000}\n`,
        );
        await fs.writeFile(path.join(root, "/sys/class/net/enp4s0/queues/tx-0/tx_timeout"), "49\n");
      },
    });
    const problems = res.items.filter((i) => i.status === "problem").map((i) => i.title);
    expect(problems).toEqual([
      "The network card enp4s0 froze",
      "plex is losing data on the network",
    ]);
    // Only reads: the kernel log and Docker's list, nothing else.
    expect(calls.every((c) => /^(journalctl -k|docker (ps|inspect))/.test(c))).toBe(true);
  });

  it("says what it couldn't see instead of calling it healthy", async () => {
    const empty = await fs.mkdtemp(path.join(os.tmpdir(), "hearth-inv-"));
    roots.push(empty);
    const run: Run = async () => {
      throw Object.assign(new Error("no"), { code: "ENOENT" });
    };
    const res = await runHostChecks({
      files: hostFiles(empty),
      run,
      sampleMs: 0,
      sleep: async () => {},
    });
    expect(res.items.map((i) => [i.area, i.status])).toEqual([
      ["network", "unseen"],
      ["resent", "unseen"],
      ["pressure", "unseen"],
      ["kernel", "unseen"],
    ]);
  });
});
