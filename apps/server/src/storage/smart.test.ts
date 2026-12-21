import { describe, expect, it } from "vitest";
import type { Elevation } from "../admin/elevation";
import {
  ASLEEP,
  NVME,
  SATA_FAILED,
  SATA_FAILING,
  SATA_HEALTHY,
  USB_HIDDEN,
  USB_SAT,
} from "./drive-samples";
import { SmartReader, drivesOf, parseSmart } from "./smart";

/** SMART in plain words, from the shapes smartctl 7.4 prints with --json. */

const AT = "2026-10-21T12:00:00Z";
const attr = (id: number, name: string, raw: number, over: Record<string, unknown> = {}) => ({
  id,
  name,
  value: 100,
  worst: 100,
  thresh: 10,
  when_failed: "",
  raw: { value: raw, string: String(raw) },
  ...over,
});

const seagate = (table: unknown[], passed = true) => ({
  smartctl: { version: [7, 4], exit_status: 0 },
  model_name: "ST20000NM007D",
  serial_number: "ZVT0ABCD",
  firmware_version: "SN03",
  smart_support: { available: true, enabled: true },
  smart_status: { passed },
  temperature: { current: 38 },
  power_on_time: { hours: 21_345 },
  power_cycle_count: 120,
  ata_smart_attributes: { table },
  ata_smart_self_test_log: {
    standard: {
      table: [
        {
          type: { string: "Short offline" },
          status: { string: "Completed without error", passed: true },
          lifetime_hours: 21_000,
        },
      ],
    },
  },
  hearth: { via: "sat", exitStatus: 0 },
});

describe("parseSmart", () => {
  it("a healthy hard drive behind a USB bridge, with its last self-test", () => {
    const r = parseSmart(
      "/dev/sda",
      seagate([
        attr(5, "Reallocated_Sector_Ct", 0),
        attr(194, "Temperature_Celsius", 0x2600000026),
      ]),
      AT,
    );
    expect(r).toMatchObject({
      verdict: "healthy",
      model: "ST20000NM007D",
      via: "USB (SAT passthrough)",
      temperatureC: 38,
      powerOnHours: 21_345,
      lastSelfTest: { kind: "Short offline", passed: true, atHours: 21_000 },
    });
    // Temperature's raw value packs min and max in the high bytes.
    expect(r.attributes.find((a) => a.id === 194)?.value).toBe(0x26);
    expect(r.reasons).toEqual([]);
  });

  it("a few bad and unreadable spots are Caution, with the counts in plain words", () => {
    const r = parseSmart(
      "/dev/sdb",
      seagate([attr(5, "Reallocated_Sector_Ct", 8), attr(197, "Current_Pending_Sector", 3)]),
      AT,
    );
    expect(r.verdict).toBe("warning");
    expect(r.reasons).toEqual([
      "8 bad spots found and swapped for spares.",
      "3 spots the drive could not read, waiting to be checked.",
    ]);
    expect(r.attributes.filter((a) => a.id === 5 || a.id === 197).every((a) => a.attention)).toBe(
      true,
    );
  });

  it("the drive's own FAILED, or an attribute past its threshold, is failing", () => {
    expect(parseSmart("/dev/sdc", seagate([], false), AT).verdict).toBe("failing");
    const r = parseSmart(
      "/dev/sdc",
      seagate([attr(5, "Reallocated_Sector_Ct", 900, { value: 5, when_failed: "now" })]),
      AT,
    );
    expect(r.verdict).toBe("failing");
    expect(r.reasons[0]).toMatch(/failure threshold/);
  });

  it("an NVMe drive: rated life, spare, media errors", () => {
    const r = parseSmart(
      "/dev/nvme0n1",
      {
        model_name: "CT2000P3PSSD8",
        smart_status: { passed: true },
        temperature: { current: 41 },
        power_on_time: { hours: 3_000 },
        nvme_smart_health_information_log: {
          critical_warning: 0,
          percentage_used: 3,
          available_spare: 100,
          media_errors: 0,
          unsafe_shutdowns: 12,
        },
      },
      AT,
    );
    expect(r.verdict).toBe("healthy");
    expect(r.attributes.find((a) => a.name.startsWith("Rated life"))?.value).toBe(3);
  });

  it("a USB enclosure that hides SMART says so, without calling the drive bad", () => {
    const r = parseSmart(
      "/dev/sdd",
      {
        smartctl: {
          messages: [{ string: "/dev/sdd: Unknown USB bridge [0x0bc2:0xab38]", severity: "error" }],
        },
      },
      AT,
    );
    expect(r.verdict).toBe("unknown");
    expect(r.unavailable).toMatch(/USB enclosure does not pass SMART through/);
    expect(r.unavailable).toMatch(/may be fine/);
  });

  it("a sleeping drive is left asleep and says so", () => {
    const r = parseSmart(
      "/dev/sde",
      { smartctl: { messages: [{ string: "Device is in STANDBY mode, exit(0)" }] } },
      AT,
    );
    expect(r).toMatchObject({ asleep: true, verdict: "unknown" });
  });
});

describe("Drive Health verdicts, from real and documented smartctl answers", () => {
  it("a healthy SATA drive is Good, with every sign in plain words and the full table", () => {
    const r = parseSmart(
      "/dev/sdb",
      { ...SATA_HEALTHY, hearth: { via: "direct", transport: "sata" } },
      AT,
    );
    expect(r).toMatchObject({
      verdict: "healthy",
      connection: "SATA",
      driveKey: "serial:WD-WCC7K0000002",
      temperatureC: 36,
      powerOnHours: 36_210,
      powerCycles: 398,
      rotational: true,
      sizeBytes: 4000787030016,
      lastSelfTest: { kind: "Short offline", passed: true },
    });
    expect(r.hot).toBeUndefined();
    expect(r.signs?.map((x) => [x.key, x.tone, x.words])).toEqual([
      ["reallocated", "good", "No bad spots."],
      ["pending", "good", "No unreadable spots."],
      ["uncorrectable", "good", "No lost spots."],
      ["crc", "good", "No connection errors."],
      ["selftest", "good", "Last self-test passed."],
    ]);
    expect(r.table).toHaveLength(11);
    expect(r.table?.[0]).toEqual({
      id: 1,
      name: "Raw Read Error Rate",
      value: 200,
      worst: 200,
      threshold: 51,
      raw: "0",
    });
  });

  it("a USB drive whose bridge passes SMART through: Good, with Seagate's packed values unpacked", () => {
    const r = parseSmart("/dev/sdc", { ...USB_SAT, hearth: { via: "sat", transport: "usb" } }, AT);
    expect(r).toMatchObject({
      verdict: "healthy",
      connection: "USB",
      via: "USB (SAT passthrough)",
      temperatureC: 41,
      powerOnHours: 13_345,
    });
    // Lifetime connection errors are the cable's history: shown, not a warning on their own.
    expect(r.signs?.find((x) => x.key === "crc")).toMatchObject({ value: 12, tone: "good" });
    expect(r.signs?.find((x) => x.key === "crc")?.words).toBe(
      "12 connection errors over its lifetime.",
    );
  });

  it("an enclosure that blanks the figures: Good by the drive's own check, said plainly", () => {
    const r = parseSmart(
      "/dev/sda",
      {
        ...USB_HIDDEN,
        hearth: {
          via: "sat",
          hidden: true,
          transport: "usb",
          kernel: { since: "boot", errors: 0, resets: 0 },
        },
      },
      AT,
    );
    expect(r.verdict).toBe("healthy");
    expect(r.limited).toMatch(/enclosure doesn't pass health data through/);
    expect(r.limited).toMatch(/pass\/fail check/);
    expect(r.attributes).toEqual([]);
    expect(r.signs?.map((x) => x.key)).toEqual(["kernel"]);
    expect(r).toMatchObject({
      model: "ST22000NT001-3LS101",
      connection: "USB",
      sizeBytes: 22000969973760,
    });
  });

  it("an enclosure with no pass/fail check at all is Unknown, however clean the log (a clean log can't vouch)", () => {
    const { smart_status: _drop, ...noCheck } = USB_HIDDEN as Record<string, unknown>;
    const r = parseSmart(
      "/dev/sda",
      {
        ...noCheck,
        hearth: {
          via: "sat",
          hidden: true,
          transport: "usb",
          kernel: { since: "boot", errors: 0, resets: 0 },
        },
      },
      AT,
    );
    expect(r.verdict).toBe("unknown");
    expect(r.limited ?? r.unavailable).toBeTruthy();
  });

  it("the same enclosure with read errors in the system log is Caution", () => {
    const r = parseSmart(
      "/dev/sda",
      {
        ...USB_HIDDEN,
        hearth: {
          via: "sat",
          hidden: true,
          transport: "usb",
          kernel: { since: "boot", errors: 4, resets: 1 },
        },
      },
      AT,
    );
    expect(r.verdict).toBe("warning");
    expect(r.reasons).toEqual(["4 read errors in the system log since the last restart."]);
  });

  it("a real NVMe drive: Good, its wear and spare in plain words", () => {
    const r = parseSmart(
      "/dev/nvme0n1",
      { ...NVME, hearth: { via: "direct", transport: "nvme" } },
      AT,
    );
    expect(r).toMatchObject({
      verdict: "healthy",
      connection: "NVMe",
      rotational: false,
      wearPercent: 1,
      mediaErrors: 0,
      temperatureC: 24,
      powerOnHours: 7372,
      powerCycles: 1955,
    });
    expect(r.signs?.find((x) => x.key === "wear")?.words).toBe("1% of its rated life used.");
    expect(r.table?.some((x) => x.name === "Percentage used")).toBe(true);
  });

  it("a drive on its way out is Bad, even while its own check still says PASSED", () => {
    const r = parseSmart("/dev/sdd", SATA_FAILING, AT);
    expect(r.verdict).toBe("failing");
    expect(r.reasons).toEqual([
      "248 bad spots found and swapped for spares.",
      "16 spots the drive could not read, waiting to be checked.",
      "16 spots that could not be read at all.",
      "340 read errors the drive could not fix.",
      "Its last self-test (short offline) ended: completed: read failure.",
    ]);
    expect(r.signs?.find((x) => x.key === "reallocated")?.tone).toBe("bad");
    expect(r.testRunning).toBeUndefined();
  });

  it("the drive's own FAILED is Bad, with the figure past its threshold named", () => {
    const r = parseSmart("/dev/sdd", SATA_FAILED, AT);
    expect(r.verdict).toBe("failing");
    expect(r.reasons[0]).toBe("The drive's own overall health check says FAILED.");
    expect(r.reasons).toContain("Reallocated sectors is past the drive's own failure threshold.");
  });

  it("an NVMe drive gone read-only, worn out, or with data errors", () => {
    const log = NVME.nvme_smart_health_information_log;
    const ro = parseSmart(
      "/dev/nvme0n1",
      { ...NVME, nvme_smart_health_information_log: { ...log, critical_warning: 0x08 } },
      AT,
    );
    expect(ro.verdict).toBe("failing");
    expect(ro.reasons[0]).toMatch(/read-only/);
    const worn = parseSmart(
      "/dev/nvme0n1",
      { ...NVME, nvme_smart_health_information_log: { ...log, percentage_used: 93 } },
      AT,
    );
    expect(worn.verdict).toBe("warning");
    const errors = parseSmart(
      "/dev/nvme0n1",
      { ...NVME, nvme_smart_health_information_log: { ...log, media_errors: 2 } },
      AT,
    );
    expect(errors.verdict).toBe("warning");
    expect(errors.reasons).toEqual(["2 data errors in stored data."]);
  });

  it("running hot is its own warning, by kind of drive", () => {
    expect(parseSmart("/dev/sdb", { ...SATA_HEALTHY, temperature: { current: 52 } }, AT).hot).toBe(
      true,
    );
    expect(
      parseSmart("/dev/nvme0n1", { ...NVME, temperature: { current: 52 } }, AT).hot,
    ).toBeUndefined();
    expect(parseSmart("/dev/nvme0n1", { ...NVME, temperature: { current: 71 } }, AT).hot).toBe(
      true,
    );
  });

  it("shows a self-test running, and how much is left", () => {
    const r = parseSmart(
      "/dev/sdb",
      {
        ...SATA_HEALTHY,
        ata_smart_data: {
          ...SATA_HEALTHY.ata_smart_data,
          self_test: {
            status: { value: 0xf6, string: "in progress, 60% remaining", remaining_percent: 60 },
          },
        },
      },
      AT,
    );
    expect(r.testRunning).toEqual({
      remainingPercent: 60,
      words: "A self-test is running: 60% left.",
    });
  });

  it("a sleeping drive is left asleep", () => {
    expect(parseSmart("/dev/sde", ASLEEP, AT)).toMatchObject({ asleep: true, verdict: "unknown" });
  });
});

describe("drivesOf and SmartReader", () => {
  const layout = [
    {
      name: "sda",
      type: "disk",
      sizeBytes: 1,
      children: [{ name: "sda2", type: "part", sizeBytes: 1, mount: "/mnt/f", children: [] }],
    },
    { name: "loop0", type: "loop", sizeBytes: 1, children: [] },
  ];

  it("lists whole drives with the mounts on them", () => {
    expect(drivesOf(layout)).toEqual([{ device: "/dev/sda", mounts: ["/mnt/f"] }]);
  });

  it("explains how to switch it on, and reads through the executor once it is on", async () => {
    if (process.platform === "win32") return;
    let on = false;
    let reads = 0;
    const elevation = {
      covers: async () =>
        on ? { ok: true } : { ok: false, scope: true, why: "smart.read is switched off." },
      read: async () => {
        reads += 1;
        return { ok: true, outcome: "done", result: "Read.", data: seagate([]) };
      },
    } as unknown as Elevation;
    const reader = new SmartReader(elevation);
    expect((await reader.blocker())?.detail).toMatch(/--add-operation drive-health/);
    expect(await reader.read(layout)).toEqual([]);
    on = true;
    const [r] = await reader.read(layout);
    expect(r).toMatchObject({ device: "/dev/sda", mounts: ["/mnt/f"], verdict: "healthy" });
    await reader.read(layout);
    expect(reads).toBe(1);
    await reader.read(layout, true);
    expect(reads).toBe(2);
  });
});
