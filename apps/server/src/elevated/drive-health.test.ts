import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ASLEEP, LSBLK, NVME, SATA_HEALTHY, USB_HIDDEN, USB_SAT } from "../storage/drive-samples";
import {
  type DriveDeps,
  bridgeTypes,
  classify,
  driveSpeed,
  driveTest,
  healthList,
  healthRead,
  kernelErrors,
  MAX_READS_PER_MINUTE,
} from "./drive-health";

/**
 * Drive Health in the elevated executor: only drives the kernel lists, fixed commands, the right
 * USB bridge type found once and remembered, a hidden enclosure said plainly.
 */

let state: string;
let calls: { cmd: string; args: string[] }[];
let smart: (args: string[]) => { code: number; out: string };
let journal = "";
let journalCode = 0;
let clock = Date.parse("2026-12-21T09:00:00Z");

/** sda and sdc sit behind USB bridges: a JMicron (152d) and an ASMedia (174c). */
const SYS: Record<string, string> = {
  "/sys/block/sda/device": "/sys/devices/pci0000:00/usb7/7-1/7-1:1.0/host6/target6:0:0/6:0:0:0",
  "/sys/devices/pci0000:00/usb7/7-1/idVendor": "152d",
  "/sys/devices/pci0000:00/usb7/7-1/idProduct": "0567",
  "/sys/block/sdc/device": "/sys/devices/pci0000:00/usb2/2-3/2-3:1.0/host7/target7:0:0/7:0:0:0",
  "/sys/devices/pci0000:00/usb2/2-3/idVendor": "174c",
  "/sys/devices/pci0000:00/usb2/2-3/idProduct": "55aa",
};

const deps = (): DriveDeps => ({
  run: async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "lsblk") return { code: 0, out: JSON.stringify(LSBLK) };
    if (cmd === "journalctl") return { code: journalCode, out: journal };
    if (cmd.endsWith("smartctl")) return smart(args);
    if (cmd.endsWith("dd")) {
      clock += 2000; // each 512 MB sample takes two seconds: 268 MB/s
      return { code: 0, out: "" };
    }
    return { code: 127, out: "" };
  },
  now: () => clock,
  stateDir: state,
  sys: {
    realpath: async (p) => SYS[p],
    read: async (p) => SYS[p],
  },
  exists: async (p) => p === "/usr/sbin/smartctl" || p === "/usr/bin/dd",
});

const json = (o: unknown, code = 0) => ({ code, out: JSON.stringify(o) });
const smartCalls = () => calls.filter((c) => c.cmd.endsWith("smartctl"));
const typeOf = (args: string[]) => (args.includes("-d") ? args[args.indexOf("-d") + 1] : "direct");

beforeEach(async () => {
  state = await fs.mkdtemp(path.join(tmpdir(), "hearth-drives-"));
  calls = [];
  journal = "";
  journalCode = 0;
  clock = Date.parse("2026-12-21T09:00:00Z");
  smart = () => json({}, 2);
});

afterEach(async () => {
  await fs.rm(state, { recursive: true, force: true });
});

describe("what an answer holds", () => {
  it("tells a full report, a hidden one, a sleeping drive and nothing apart", () => {
    expect(classify(SATA_HEALTHY, 0)).toBe("full");
    expect(classify(NVME, 4)).toBe("full");
    expect(classify(USB_HIDDEN, 0)).toBe("hidden");
    expect(classify(ASLEEP, 0)).toBe("asleep");
    expect(classify({ smartctl: { messages: [{ string: "Unknown USB bridge" }] } }, 2)).toBe(
      "none",
    );
    expect(classify(undefined, 0)).toBe("none");
  });

  it("only tries the bridge types documented for that bridge's maker", () => {
    expect(bridgeTypes({ device: "/dev/sda", transport: "usb", usb: { vendor: "152d" } })).toEqual([
      "sat",
      "sat,12",
      "usbjmicron,0",
      "usbjmicron,1",
    ]);
    expect(bridgeTypes({ device: "/dev/sdc", transport: "usb", usb: { vendor: "174c" } })).toEqual([
      "sat",
      "sat,12",
    ]);
    expect(bridgeTypes({ device: "/dev/sdb", transport: "sata" })).toEqual([]);
  });
});

describe("drive.health.list", () => {
  it("lists whole drives only, with the USB bridge each sits behind", async () => {
    const r = await healthList(deps());
    const drives = (r.data as { drives: { device: string; usb?: unknown }[] }).drives;
    expect(drives.map((d) => d.device)).toEqual([
      "/dev/sda",
      "/dev/sdb",
      "/dev/sdc",
      "/dev/nvme0n1",
    ]);
    expect(drives[0]).toMatchObject({ transport: "usb", usb: { vendor: "152d", port: "7-1" } });
    expect(drives[1]!.usb).toBeUndefined();
  });
});

describe("drive.health.read", () => {
  it("refuses anything but a whole drive the kernel lists, before running smartctl", async () => {
    for (const bad of ["/dev/sda1", "/etc/shadow", "/dev/sda -d test", "-a", 5, "../dev/sda"])
      await expect(healthRead({ device: bad }, deps())).rejects.toThrow(/whole drive/);
    await expect(healthRead({ device: "/dev/sdz" }, deps())).rejects.toThrow(/not a drive/);
    expect(smartCalls()).toEqual([]);
  });

  it("reads a SATA drive directly, with a fixed command that leaves a sleeping drive asleep", async () => {
    smart = () => json(SATA_HEALTHY);
    const r = await healthRead({ device: "/dev/sdb" }, deps());
    expect(smartCalls()[0]!.args).toEqual(["--json=c", "-a", "-n", "standby,0", "/dev/sdb"]);
    expect(r.data).toMatchObject({
      model_name: "WDC WD40EFRX-68N32N0",
      hearth: { via: "direct", transport: "sata" },
    });
  });

  it("finds the bridge type that passes SMART through, remembers it, and asks that way next time", async () => {
    smart = (args) =>
      typeOf(args) === "sat"
        ? json(USB_SAT)
        : json({ smartctl: { messages: [{ string: "Unknown USB bridge" }] } }, 2);
    const first = await healthRead({ device: "/dev/sdc" }, deps());
    expect(first.data).toMatchObject({ hearth: { via: "sat", tried: ["direct", "sat"] } });
    calls = [];
    const second = await healthRead({ device: "/dev/sdc" }, deps());
    expect(smartCalls().map((c) => typeOf(c.args))).toEqual(["sat"]);
    expect(second.data).toMatchObject({ hearth: { via: "sat" } });
    const memory = JSON.parse(await fs.readFile(path.join(state, "drive-types.json"), "utf8"));
    expect(memory).toEqual({ "serial:ZR000003": { type: "sat", at: "2026-12-21T09:00:00.000Z" } });
  });

  it("says plainly when an enclosure hides SMART, after trying only its maker's types, and does not ask again for a week", async () => {
    smart = () => json(USB_HIDDEN);
    const r = await healthRead({ device: "/dev/sda" }, deps());
    expect(r.result).toMatch(/enclosure hides the details/);
    expect(r.data).toMatchObject({
      smart_status: { passed: true },
      hearth: { hidden: true, tried: ["direct", "sat", "sat,12", "usbjmicron,0", "usbjmicron,1"] },
    });
    calls = [];
    clock += 24 * 3600_000;
    await healthRead({ device: "/dev/sda" }, deps());
    expect(smartCalls()).toHaveLength(1);
    // "Check again" probes once more, but not more than once an hour.
    calls = [];
    await healthRead({ device: "/dev/sda", probe: true }, deps());
    expect(smartCalls()).toHaveLength(5);
    calls = [];
    clock += 10 * 60_000;
    await healthRead({ device: "/dev/sda", probe: true }, deps());
    expect(smartCalls()).toHaveLength(1);
    calls = [];
    clock += 8 * 24 * 3600_000;
    await healthRead({ device: "/dev/sda" }, deps());
    expect(smartCalls()).toHaveLength(5);
  });

  it("leaves a sleeping drive asleep and does not try other types on it", async () => {
    smart = () => json(ASLEEP);
    const r = await healthRead({ device: "/dev/sda" }, deps());
    expect(smartCalls()).toHaveLength(1);
    expect(r.data).toMatchObject({
      smartctl: { messages: [{ string: expect.stringMatching(/STANDBY/) }] },
    });
  });

  it("reads an NVMe drive whose self-test log is not supported (exit status 4)", async () => {
    smart = () => json(NVME, 4);
    const r = await healthRead({ device: "/dev/nvme0n1" }, deps());
    expect(r.data).toMatchObject({
      nvme_smart_health_information_log: { percentage_used: 1 },
      hearth: { exitStatus: 4 },
    });
  });

  it("counts the kernel's read errors for that drive and resets of its USB port since boot", async () => {
    smart = () => json(USB_HIDDEN);
    journal = [
      "2026-12-20T10:00:00+0000 homelab kernel: usb 7-1: reset SuperSpeed USB device number 2 using xhci_hcd",
      "2026-12-20T10:00:01+0000 homelab kernel: I/O error, dev sda, sector 2048 op 0x0:(READ) flags 0x80700 phys_seg 1 prio class 2",
      "2026-12-20T10:00:01+0000 homelab kernel: sd 6:0:0:0: [sdb] tag#3 FAILED Result: hostbyte=DID_ERROR",
      "2026-12-20T10:00:02+0000 homelab kernel: usb 2-3: reset high-speed USB device number 4",
    ].join("\n");
    const k = await kernelErrors(
      { device: "/dev/sda", transport: "usb", usb: { port: "7-1" } },
      deps(),
    );
    expect(k).toMatchObject({ since: "boot", errors: 1, resets: 1 });
    expect(calls.find((c) => c.cmd === "journalctl")!.args).toEqual([
      "-k",
      "-b",
      "-o",
      "short-iso",
      "--no-pager",
      "-n",
      "5000",
      "-g",
      "error|reset|fail",
    ]);
  });

  it('a journal that can\'t be read is unknown, never "no errors"', async () => {
    const row = { device: "/dev/sda", transport: "usb", usb: { port: "7-1" } };
    journalCode = 1;
    journal = "-- No entries --";
    expect(await kernelErrors(row, deps())).toMatchObject({ errors: 0, resets: 0 });
    journal = "";
    expect(await kernelErrors(row, deps())).toMatchObject({ errors: 0, resets: 0 });
    journal = "Failed to search journal: Operation not permitted";
    expect(await kernelErrors(row, deps())).toBeUndefined();
  });

  it("a failed read is a failed read: only a USB bridge 'hides' SMART, and never when smartctl says the command failed", async () => {
    // An internal SATA drive that answers with its name and check but no attributes.
    smart = () => json({ ...USB_HIDDEN, device: { name: "/dev/sdb", protocol: "ATA" } });
    await expect(healthRead({ device: "/dev/sdb" }, deps())).rejects.toThrow(
      /could not read the health details|no readable answer/,
    );
    // The same on USB, but smartctl's "SMART command failed" bit is set: not remembered as hidden.
    smart = () => json(USB_HIDDEN, 4);
    await expect(healthRead({ device: "/dev/sda" }, deps())).rejects.toThrow(
      /could not read the health details|no readable answer/,
    );
    await expect(fs.readFile(path.join(state, "drive-types.json"), "utf8")).rejects.toThrow();
  });

  it("reads at most 60 drives a minute, whatever asks", async () => {
    smart = () => json(SATA_HEALTHY);
    for (let i = 0; i < MAX_READS_PER_MINUTE; i++) await healthRead({ device: "/dev/sdb" }, deps());
    await expect(healthRead({ device: "/dev/sdb" }, deps())).rejects.toThrow(
      /Too many drive reads/,
    );
    clock += 61_000;
    await expect(healthRead({ device: "/dev/sdb" }, deps())).resolves.toBeDefined();
  });

  it("says smartmontools is missing instead of failing quietly", async () => {
    await expect(
      healthRead({ device: "/dev/sdb" }, { ...deps(), exists: async () => false }),
    ).rejects.toThrow(/smartmontools is not installed/);
  });
});

describe("drive.test", () => {
  it("starts a short self-test the way the drive is reached", async () => {
    smart = (args) =>
      args.includes("-t")
        ? { code: 0, out: "Testing has begun.\nPlease wait 2 minutes for test to complete." }
        : typeOf(args) === "sat"
          ? json(USB_SAT)
          : json({ smartctl: { messages: [{ string: "Unknown USB bridge" }] } }, 2);
    await healthRead({ device: "/dev/sdc" }, deps()); // learns "sat"
    calls = [];
    const r = await driveTest({ device: "/dev/sdc", test: "short" }, deps());
    expect(smartCalls()[0]!.args).toEqual(["-d", "sat", "-t", "short", "/dev/sdc"]);
    expect(r.result).toMatch(/about 2 minutes/);
    expect(r.data).toEqual({ test: "short", minutes: 2 });
  });

  it("refuses an unknown test, and a drive whose enclosure hides SMART", async () => {
    await expect(driveTest({ device: "/dev/sdb", test: "erase" }, deps())).rejects.toThrow(/short/);
    smart = () => json(USB_HIDDEN);
    await healthRead({ device: "/dev/sda" }, deps());
    await expect(driveTest({ device: "/dev/sda", test: "long" }, deps())).rejects.toThrow(
      /enclosure doesn't pass health commands through/,
    );
  });

  it("says when a test is already running", async () => {
    smart = () => ({
      code: 4,
      out: "Can't start self-test without aborting current test (90% remaining),\nadd '-t force' option to override, or run 'smartctl -X' to abort test.\nSelf-test in progress",
    });
    await expect(driveTest({ device: "/dev/sdb", test: "short" }, deps())).rejects.toThrow(
      /already running/,
    );
  });
});

describe("drive.speed", () => {
  it("reads 512 MB directly at the start, middle and end, and writes nothing", async () => {
    const r = await driveSpeed({ device: "/dev/sdb" }, deps());
    const dd = calls.filter((c) => c.cmd.endsWith("dd"));
    expect(dd).toHaveLength(3);
    for (const c of dd) {
      expect(c.args).toContain("if=/dev/sdb");
      expect(c.args).toContain("of=/dev/null");
      expect(c.args).toContain("iflag=direct");
      expect(c.args.some((a) => a.startsWith("of=/dev/sd"))).toBe(false);
    }
    expect(dd[0]!.args).toContain("skip=0");
    expect(r.data).toMatchObject({
      samples: [{ where: "start", mbPerSecond: 268 }, { where: "middle" }, { where: "end" }],
    });
    expect(r.result).toMatch(/Nothing was written/);
  });
});
