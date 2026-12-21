import type { Elevation } from "../admin/elevation";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import type { LayoutNode } from "./center";
import { NVME, SATA_HEALTHY, USB_HIDDEN } from "./drive-samples";

/**
 * A simulated machine for Drive Health (demo and browser tests, DC_FAKE_DRIVES=1): five drives
 * like a real home server's (two NVMe drives, a USB enclosure that hides SMART, a healthy SATA
 * drive, and one that found 3 bad spots this week), 30 days of history, and an admin helper that
 * answers the drive actions. Nothing real is read or run.
 */

const attr = (id: number, name: string, raw: number, value = 100, thresh = 10) => ({
  id,
  name,
  value,
  worst: value,
  thresh,
  when_failed: "",
  raw: { value: raw, string: String(raw) },
});

const CAUTION = {
  ...SATA_HEALTHY,
  model_name: "ST8000VN004-2M2101",
  serial_number: "WSD00005",
  firmware_version: "SC60",
  user_capacity: { blocks: 15628053168, bytes: 8001563222016 },
  rotation_rate: 7200,
  temperature: { current: 39 },
  power_on_time: { hours: 41_870 },
  power_cycle_count: 211,
  ata_smart_attributes: {
    revision: 10,
    table: [
      attr(1, "Raw_Read_Error_Rate", 0, 78, 44),
      attr(5, "Reallocated_Sector_Ct", 3, 100, 10),
      attr(9, "Power_On_Hours", 41_870, 53, 0),
      attr(12, "Power_Cycle_Count", 211, 100, 20),
      attr(187, "Reported_Uncorrect", 0, 100, 0),
      attr(194, "Temperature_Celsius", 39, 39, 0),
      attr(197, "Current_Pending_Sector", 0, 100, 0),
      attr(198, "Offline_Uncorrectable", 0, 100, 0),
      attr(199, "UDMA_CRC_Error_Count", 0, 200, 0),
    ],
  },
};

const disk = (name: string, mount: string, bytes: number, transport: string): LayoutNode =>
  ({
    name,
    type: "disk",
    sizeBytes: bytes,
    transport,
    children: [
      {
        name: `${name}${name.startsWith("nvme") ? "p" : ""}2`,
        type: "part",
        sizeBytes: bytes,
        mount,
        children: [],
      },
    ],
  }) as unknown as LayoutNode;

export const SAMPLE_LAYOUT: LayoutNode[] = [
  disk("nvme1n1", "/", 1_000_204_886_016, "nvme"),
  disk("nvme0n1", "/srv/appdata", 2_000_398_934_016, "nvme"),
  disk("sda", "/srv/film", 22_000_969_973_760, "usb"),
  disk("sdb", "/srv/tv", 4_000_787_030_016, "sata"),
  disk("sdc", "/mnt/media", 8_001_563_222_016, "sata"),
];

export function sampleDrives() {
  const answers: Record<string, Record<string, unknown>> = {
    "/dev/nvme1n1": {
      ...NVME,
      model_name: "CT1000P3PSSD8",
      serial_number: "2400000BB002",
      temperature: { current: 31 },
      power_on_time: { hours: 1_726 },
      power_cycle_count: 10,
      nvme_smart_health_information_log: {
        ...NVME.nvme_smart_health_information_log,
        temperature: 31,
        power_on_hours: 1726,
        power_cycles: 10,
        unsafe_shutdowns: 2,
      },
      hearth: {
        via: "direct",
        transport: "nvme",
        exitStatus: 4,
        kernel: { since: "boot", errors: 0, resets: 0 },
      },
    },
    "/dev/nvme0n1": {
      ...NVME,
      hearth: {
        via: "direct",
        transport: "nvme",
        exitStatus: 4,
        kernel: { since: "boot", errors: 0, resets: 0 },
      },
    },
    "/dev/sda": {
      ...USB_HIDDEN,
      hearth: {
        via: "sat",
        hidden: true,
        transport: "usb",
        usb: { vendor: "152d", port: "7-1" },
        kernel: { since: "boot", errors: 0, resets: 0 },
      },
    },
    "/dev/sdb": {
      ...SATA_HEALTHY,
      hearth: { via: "direct", transport: "sata", kernel: { since: "boot", errors: 0, resets: 0 } },
    },
    "/dev/sdc": {
      ...CAUTION,
      hearth: { via: "direct", transport: "sata", kernel: { since: "boot", errors: 0, resets: 0 } },
    },
  };
  let testUntil: Record<string, { at: number; minutes: number }> = {};
  let smartdOn = false;

  const withTest = (device: string) => {
    const a = answers[device]!;
    const run = testUntil[device];
    if (!run) return a;
    const left = Math.max(0, 1 - (Date.now() - run.at) / (run.minutes * 60_000));
    if (left <= 0) {
      delete testUntil[device];
      const log = {
        standard: {
          table: [
            {
              type: { string: run.minutes > 10 ? "Extended offline" : "Short offline" },
              status: { string: "Completed without error", passed: true },
              lifetime_hours: (a.power_on_time as { hours: number } | undefined)?.hours ?? 0,
            },
          ],
        },
      };
      answers[device] = { ...a, ata_smart_self_test_log: log };
      return answers[device]!;
    }
    const pct = Math.max(10, Math.ceil(left * 10) * 10);
    return {
      ...a,
      ata_smart_data: {
        ...(a.ata_smart_data as object),
        self_test: {
          status: {
            value: 0xf0 + pct / 10,
            string: `in progress, ${pct}% remaining`,
            remaining_percent: pct,
          },
        },
      },
    };
  };

  const elevation = {
    covers: async () => ({ ok: true }),
    state: async () => ({ available: true, summary: "Simulated admin helper." }),
    read: async (_op: string, params: { device?: string }) => {
      const a = params.device ? withTest(params.device) : undefined;
      return a
        ? { ok: true, outcome: "done", result: "Read (simulated).", data: a }
        : { ok: false, outcome: "refused", result: "Not a drive on this machine." };
    },
    perform: async (op: string, params: { device?: string; test?: string }) => {
      if (op === "drive.test" && params.device && answers[params.device]) {
        if (
          answers[params.device]!.hearth &&
          (answers[params.device]!.hearth as { hidden?: boolean }).hidden
        )
          return {
            ok: false,
            outcome: "refused",
            result: "This enclosure doesn't pass health commands through.",
          };
        if (params.test === "abort") {
          delete testUntil[params.device];
          return {
            ok: true,
            outcome: "done",
            result: `Stopped the self-test on ${params.device}.`,
          };
        }
        const minutes = params.test === "long" ? 600 : 2;
        testUntil = { ...testUntil, [params.device]: { at: Date.now(), minutes } };
        return {
          ok: true,
          outcome: "done",
          result: `Started the ${params.test} self-test on ${params.device}; the drive expects it to take about ${minutes} minutes. Your files are not touched.`,
          data: { test: params.test, minutes },
        };
      }
      if (op === "drive.speed" && params.device)
        return {
          ok: true,
          outcome: "done",
          result: `Read speed of ${params.device}: start 263 MB/s, middle 221 MB/s, end 141 MB/s. Nothing was written.`,
          data: {
            samples: [
              { where: "start", mbPerSecond: 263, seconds: 2 },
              { where: "middle", mbPerSecond: 221, seconds: 2.4 },
              { where: "end", mbPerSecond: 141, seconds: 3.8 },
            ],
          },
        };
      if (op === "drive.monitor") {
        smartdOn = true;
        return {
          ok: true,
          outcome: "done",
          result:
            "Installed smartmontools 7.4; its monitor (smartmontools) is on and starts with the machine.",
        };
      }
      return { ok: false, outcome: "refused", result: "Not a simulated drive action." };
    },
  } as unknown as Elevation;

  /** 30 days of half-hourly history, with sdc's 3 bad spots found four days ago. */
  const seed = async (handle: DbHandle) => {
    const have = await handle.db.select().from(t.driveHealthSamples).limit(1);
    if (have.length) return;
    const now = Date.now();
    const rows: (typeof t.driveHealthSamples.$inferInsert)[] = [];
    const drives = [
      { key: "serial:2400000BB002", temp: 31, hours: 1726, wear: 1 },
      { key: `serial:${NVME.serial_number}`, temp: 25, hours: 7372, wear: 1 },
      { key: `serial:${USB_HIDDEN.serial_number}`, temp: undefined, hours: undefined },
      { key: `serial:${SATA_HEALTHY.serial_number}`, temp: 36, hours: 36_210 },
      { key: "serial:WSD00005", temp: 39, hours: 41_870, realloc: true },
    ];
    for (let i = 30 * 48; i >= 1; i--) {
      const at = new Date(now - i * 30 * 60_000);
      const day = at.getUTCHours() + at.getUTCMinutes() / 60;
      for (const d of drives) {
        const daysAgo = i / 48;
        const realloc = d.realloc ? (daysAgo > 4 ? 0 : daysAgo > 2 ? 1 : 3) : 0;
        rows.push({
          driveKey: d.key,
          at: at.toISOString(),
          verdict: realloc ? "warning" : "healthy",
          temperatureC:
            d.temp === undefined
              ? null
              : Math.round(d.temp + 3 * Math.sin(((day - 9) / 24) * 2 * Math.PI)),
          powerOnHours: d.hours === undefined ? null : Math.round(d.hours - i / 2),
          reallocated: d.temp === undefined || d.wear !== undefined ? null : realloc,
          pending: d.temp === undefined || d.wear !== undefined ? null : 0,
          uncorrectable: d.temp === undefined || d.wear !== undefined ? null : 0,
          crcErrors: d.temp === undefined || d.wear !== undefined ? null : 0,
          mediaErrors: d.wear !== undefined ? 0 : null,
          wearPercent: d.wear ?? null,
          kernelErrors: 0,
        });
      }
    }
    for (let i = 0; i < rows.length; i += 400)
      await handle.db
        .insert(t.driveHealthSamples)
        .values(rows.slice(i, i + 400))
        .onConflictDoNothing();
  };

  return {
    elevation,
    /**
     * The drives, with the folders of volumes this Hearth knows where it has them (so naming a
     * drive and "How full" work on any test machine): the system volume on the system drive, the
     * next one on the drive with warning signs.
     */
    layout: async (handle?: DbHandle) => {
      const vols = handle ? await handle.db.select({ mount: t.volumes.mount }).from(t.volumes) : [];
      const system = vols.find((v) => v.mount === "/" || /^[A-Z]:\\?$/i.test(v.mount));
      const other = vols.find((v) => v !== system);
      return SAMPLE_LAYOUT.map((d) => {
        const mount =
          d.name === "nvme1n1" ? system?.mount : d.name === "sdc" ? other?.mount : undefined;
        return mount ? ({ ...d, children: [{ ...d.children[0]!, mount }] } as LayoutNode) : d;
      });
    },
    seed,
    monitor: () =>
      smartdOn
        ? {
            state: "on" as const,
            words: "smartd is watching every drive every 30 minutes, even while Hearth is stopped.",
          }
        : {
            state: "missing" as const,
            words:
              "smartd (from smartmontools) is not installed. Hearth can install it as a step you approve, so the drives are watched even while Hearth is stopped.",
          },
  };
}
