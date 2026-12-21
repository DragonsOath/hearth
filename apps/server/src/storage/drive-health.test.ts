import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SmartReport } from "@dragon-control/core";
import { afterEach, describe, expect, it } from "vitest";
import type { Elevation } from "../admin/elevation";
import { rootPreview } from "../admin/root-approvals";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations, type DbHandle } from "../db/client";
import * as t from "../db/schema";
import { driveLink, drivesAnalyzer } from "../findings/analyzers/drives";
import { DriveHealthService, driveRequest, parseAttrlog, withTrends } from "./drive-health";
import { NVME, SATA_FAILING, SATA_HEALTHY, USB_HIDDEN } from "./drive-samples";
import { SmartReader, parseSmart } from "./smart";
import { overlaySmart } from "./center-service";

/**
 * Drive Health: trends ("3 bad spots, up from 0 last week"), history kept and thinned, smartd's
 * own logs, the plan steps (exactly what the passkey signs), and the early warnings.
 */

const handles: DbHandle[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const h of handles.splice(0)) h.sqlite.close();
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

async function db() {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  handles.push(handle);
  return handle;
}

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-21T09:00:00Z");

const layout = [
  {
    name: "sdb",
    type: "disk",
    sizeBytes: 1,
    children: [{ name: "sdb1", type: "part", sizeBytes: 1, mount: "/mnt/d", children: [] }],
  },
  {
    name: "nvme0n1",
    type: "disk",
    sizeBytes: 1,
    children: [
      { name: "nvme0n1p2", type: "part", sizeBytes: 1, mount: "/mnt/VaultCore", children: [] },
    ],
  },
];

/** An admin helper with Drive Health on, answering from the samples (and recording what it was asked). */
function helper(
  answers: Record<string, unknown>,
  on = ["drive.health.read", "drive.test", "drive.speed", "drive.monitor"],
) {
  const performed: { op: string; params: unknown }[] = [];
  const elevation = {
    covers: async (op: string) =>
      on.includes(op) ? { ok: true } : { ok: false, scope: true, why: `${op} is switched off.` },
    read: async (_op: string, params: { device: string }) => ({
      ok: true,
      outcome: "done",
      result: "Read.",
      data: answers[params.device],
    }),
    perform: async (op: string, params: unknown) => {
      performed.push({ op, params });
      return op === "drive.speed"
        ? {
            ok: true,
            outcome: "done",
            result: "Read speed.",
            data: { samples: [{ where: "start", mbPerSecond: 190, seconds: 2.8 }] },
          }
        : { ok: true, outcome: "done", result: "Started." };
    },
  } as unknown as Elevation;
  return { elevation, performed };
}

async function service(answers: Record<string, unknown>, now = () => NOW, on?: string[]) {
  const handle = await db();
  const h = helper(answers, on);
  const svc = new DriveHealthService(
    handle,
    new SmartReader(h.elevation),
    async () => layout as never,
    h.elevation,
    {
      now,
      platform: "linux",
      exec: async () => ({ code: 3, out: "inactive" }),
      attrlogDir: path.join(tmpdir(), "no-such-attrlog-folder"),
    },
  );
  return { svc, handle, ...h };
}

const report = (raw: unknown, device = "/dev/sdb") =>
  parseSmart(device, raw, new Date(NOW).toISOString());

describe("trends", () => {
  it("says how a count moved since last week", () => {
    const now = report({
      ...SATA_HEALTHY,
      ata_smart_attributes: {
        table: [
          { id: 5, name: "Reallocated_Sector_Ct", value: 100, thresh: 10, raw: { value: 3 } },
        ],
      },
    });
    const r = withTrends(
      now,
      [{ at: new Date(NOW - 7 * DAY).toISOString(), verdict: "healthy", reallocated: 0 }],
      NOW,
    );
    expect(r.signs?.find((s) => s.key === "reallocated")).toMatchObject({
      value: 3,
      was: 0,
      words: "3 bad spots found and swapped for spares, up from 0 last week.",
    });
  });

  it("new connection errors make it Caution (the cable), old ones do not", () => {
    const crc = (n: number) => ({
      ...SATA_HEALTHY,
      ata_smart_attributes: {
        table: [
          { id: 199, name: "UDMA_CRC_Error_Count", value: 200, thresh: 0, raw: { value: n } },
        ],
      },
    });
    const old = withTrends(
      report(crc(12)),
      [{ at: new Date(NOW - 8 * DAY).toISOString(), verdict: "healthy", crcErrors: 12 }],
      NOW,
    );
    expect(old.verdict).toBe("healthy");
    const fresh = withTrends(
      report(crc(15)),
      [{ at: new Date(NOW - 8 * DAY).toISOString(), verdict: "healthy", crcErrors: 12 }],
      NOW,
    );
    expect(fresh.verdict).toBe("warning");
    expect(fresh.reasons.at(-1)).toBe(
      "3 new connection errors since last week: check the cable or the enclosure.",
    );
  });

  it("says nothing about a trend until Hearth has a day of history", () => {
    const r = withTrends(
      report(SATA_FAILING),
      [{ at: new Date(NOW - 3600_000).toISOString(), verdict: "failing", reallocated: 200 }],
      NOW,
    );
    expect(r.signs?.find((s) => s.key === "reallocated")?.was).toBeUndefined();
  });
});

describe("smartd's attribute logs", () => {
  it("reads the figures where the bridge passed them, and skips the time-only lines a hiding bridge leaves", () => {
    const text = [
      "2026-10-08 15:23:54;",
      "2026-12-20 19:00:20;\t1;200;0;\t5;200;0;\t9;51;36210;\t194;116;36;\t197;200;0;\t199;200;2;",
      "",
    ].join("\n");
    const points = parseAttrlog(text);
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({
      reallocated: 0,
      pending: 0,
      crcErrors: 2,
      temperatureC: 36,
      powerOnHours: 36210,
    });
  });

  it("brings smartd's older history in, under the drive's real serial, and never twice", async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), "attrlog-"));
    dirs.push(dir);
    await fs.writeFile(
      path.join(dir, "attrlog.WDC_WD40EFRX_68N32N0-WD_WCC7K0000002.ata.csv"),
      "2026-12-10 10:00:00;\t5;200;1;\t197;200;0;\t194;116;35;\n",
    );
    const handle = await db();
    const h = helper({
      "/dev/sdb": {
        ...SATA_HEALTHY,
        // smartd's file name writes the dash as "_".
        serial_number: "WD-WCC7K0000002",
        hearth: { transport: "sata" },
      },
    });
    const svc = new DriveHealthService(
      handle,
      new SmartReader(h.elevation),
      async () => layout as never,
      h.elevation,
      {
        now: () => clock,
        platform: "linux",
        exec: async () => ({ code: 3, out: "" }),
        attrlogDir: dir,
      },
    );
    let clock = NOW;
    await svc.sample();
    const rows = await handle.db.select().from(t.driveHealthSamples);
    // smartd writes the machine's local time.
    const at = new Date("2026-12-10T10:00:00").toISOString();
    expect(rows.find((r) => r.at === at)).toMatchObject({
      driveKey: "serial:WD-WCC7K0000002",
      reallocated: 1,
      temperatureC: 35,
    });
    // A day later: the same old line is not brought in again.
    await handle.db.delete(t.driveHealthSamples);
    clock = NOW + 25 * 3600_000;
    await svc.sample();
    const again = await handle.db.select().from(t.driveHealthSamples);
    expect(again.find((r) => r.at === at)).toBeUndefined();
  });
});

describe("the drive actions (storage-drive plan steps)", () => {
  it("signs exactly the request the step sends", () => {
    expect(rootPreview("storage-drive", { action: "test-short", device: "/dev/sdb" })).toEqual([
      { op: "drive.test", params: { device: "/dev/sdb", test: "short" } },
    ]);
    expect(rootPreview("storage-drive", { action: "speed", device: "/dev/sdb" })).toEqual([
      driveRequest("speed", "/dev/sdb"),
    ]);
    expect(rootPreview("storage-drive", { action: "monitor-setup" })).toEqual([
      { op: "drive.monitor", params: {} },
    ]);
    expect(rootPreview("storage-drive", { action: "erase" })).toEqual([]);
  });

  it("plans a self-test in plain words, and refuses what it shouldn't run", async () => {
    const { svc } = await service({
      "/dev/sdb": { ...SATA_HEALTHY, hearth: { transport: "sata" } },
      "/dev/nvme0n1": { ...NVME, hearth: { transport: "nvme" } },
    });
    const ok = await svc.plan({
      kind: "storage-drive",
      serviceId: "this-host",
      params: { action: "test-long", device: "/dev/sdb" },
    });
    expect(ok.policy).toBe("approve-first");
    expect(ok.label).toBe(
      "Run the drive's full surface test (hours; the drive keeps working meanwhile) on /dev/sdb (/mnt/d), WDC WD40EFRX-68N32N0",
    );
    expect(ok.policyReason).toMatch(/passkey/);
    for (const params of [
      { action: "test-short", device: "/dev/sdb1" },
      { action: "test-short", device: "/dev/sdz" },
      { action: "erase", device: "/dev/sdb" },
    ])
      expect(
        (await svc.plan({ kind: "storage-drive", serviceId: "this-host", params })).policy,
      ).toBe("refuse");
    expect(
      (
        await svc.plan({
          kind: "storage-drive",
          serviceId: "plex",
          params: { action: "speed", device: "/dev/sdb" },
        })
      ).policy,
    ).toBe("refuse");
  });

  it("refuses a self-test where the enclosure hides SMART", async () => {
    const { svc } = await service({
      "/dev/sdb": { ...USB_HIDDEN, hearth: { hidden: true, transport: "usb" } },
    });
    const r = await svc.plan({
      kind: "storage-drive",
      serviceId: "this-host",
      params: { action: "test-short", device: "/dev/sdb" },
    });
    expect(r.policy).toBe("refuse");
    expect(r.policyReason).toMatch(/enclosure doesn't pass health commands through/);
  });

  it("refuses when Drive Health's actions are not switched on in the helper", async () => {
    const { svc } = await service({ "/dev/sdb": SATA_HEALTHY }, () => NOW, ["drive.health.read"]);
    const r = await svc.plan({
      kind: "storage-drive",
      serviceId: "this-host",
      params: { action: "test-short", device: "/dev/sdb" },
    });
    expect(r.policy).toBe("refuse");
    expect(r.policyReason).toMatch(/switched off/);
  });

  it("runs a speed test through the helper and keeps its result for the card", async () => {
    const { svc, performed } = await service({
      "/dev/sdb": { ...SATA_HEALTHY, hearth: { transport: "sata" } },
    });
    const out = await svc.run({
      kind: "storage-drive",
      serviceId: "this-host",
      params: { action: "speed", device: "/dev/sdb" },
      job: { approvedAt: "x" },
    } as never);
    expect(out.ok).toBe(true);
    expect(performed).toEqual([{ op: "drive.speed", params: { device: "/dev/sdb" } }]);
    const v = await svc.view();
    expect(v.speed?.["serial:WD-WCC7K0000002"]?.samples[0]?.mbPerSecond).toBe(190);
  });
});

describe("history", () => {
  it("keeps one sample per half hour, thins to one a day after two weeks, and forgets after two years", async () => {
    let now = NOW - 20 * DAY;
    const { svc, handle } = await service(
      { "/dev/sdb": { ...SATA_HEALTHY, hearth: { transport: "sata" } } },
      () => now,
    );
    for (let i = 0; i < 20 * 48; i++) {
      await svc.sample();
      now += 30 * 60_000;
    }
    now = NOW;
    await svc.sample();
    const rows = await handle.db.select().from(t.driveHealthSamples);
    const old = rows.filter((r) => Date.parse(r.at) < NOW - 14 * DAY);
    const fresh = rows.filter((r) => Date.parse(r.at) >= NOW - 14 * DAY);
    expect(new Set(old.map((r) => r.at.slice(0, 10))).size).toBe(old.length);
    expect(fresh.length).toBeGreaterThan(13 * 48);
    const v = await svc.view();
    expect(v.history?.["serial:WD-WCC7K0000002"]?.length).toBeLessThanOrEqual(241);
  }, 60_000);
});

describe("early warnings", () => {
  const run = async (reports: SmartReport[] | undefined) =>
    drivesAnalyzer(async () => reports).run({
      handle: undefined as never,
      now: new Date(NOW),
      environment: "real",
      memo: undefined,
    });

  it("no drive could be read: unavailable with the reason, never an empty ok", async () => {
    const unread = (device: string) =>
      ({
        device,
        verdict: "unknown",
        attributes: [],
        unavailable: "smartctl is missing.",
      }) as never;
    const none = await run([unread("/dev/sda"), unread("/dev/sdb")]);
    expect(none.status).toBe("unavailable");
    expect(none.note).toMatch(/smartctl is missing/);
    const some = await run([unread("/dev/sda"), report(SATA_HEALTHY, "/dev/sdb")]);
    expect(some.status).toBe("partial");
    expect(some.note).toMatch(/1 of 2 drives could not be read/);
  });

  it("a Bad drive: critical, back it up first, a link straight to its card", async () => {
    const r = { ...report(SATA_FAILING, "/dev/sdd"), mounts: ["/mnt/e"] };
    const out = await run([r]);
    const d = out.drafts[0]!;
    expect(d).toMatchObject({
      key: "drive:bad:serial:X000004",
      severity: "critical",
      title: "/mnt/e (TOSHIBA HDWD130) is failing",
    });
    expect(d.nextSteps[0]).toBe("Back up what's on it now, then replace it.");
    expect(d.resources).toEqual([
      { kind: "disk", name: "/mnt/e (TOSHIBA HDWD130)", id: "serial:X000004" },
    ]);
    expect(driveLink(r)).toBe(
      `/?panels=${encodeURIComponent("tool:storage@drive-health")}&drive=${encodeURIComponent("serial:X000004")}`,
    );
  });

  it("a hot drive is raised only after an hour (two checks), and a Good one says nothing", async () => {
    const hot = report({ ...SATA_HEALTHY, temperature: { current: 55 } });
    const out = await run([hot, report(NVME, "/dev/nvme0n1")]);
    expect(out.drafts).toHaveLength(1);
    expect(out.drafts[0]).toMatchObject({
      key: "drive:hot:serial:WD-WCC7K0000002",
      confirmAfter: 2,
    });
    expect(out.drafts[0]!.title).toMatch(/running hot \(55 C\)/);
  });

  it("is off, not quiet, when drive health can't be read", async () => {
    expect((await run(undefined)).status).toBe("off");
  });
});

describe("the overview's drive rows", () => {
  it("carry Drive Health's verdict, signs and card", () => {
    const rows = [
      {
        id: "d1",
        hostId: "h",
        model: "x",
        type: "hdd",
        bus: "USB",
        sizeTb: 4,
        health: "unknown",
        volumes: ["/mnt/e"],
        checkedAt: "",
        limitation: "Wear and power-on hours need smartmontools.",
      },
    ] as unknown as import("@dragon-control/core").PhysicalDisk[];
    overlaySmart(rows, [{ ...report(SATA_FAILING, "/dev/sdd"), mounts: ["/mnt/e"] }]);
    expect(rows[0]).toMatchObject({
      health: "failing",
      driveKey: "serial:X000004",
      temperatureC: 46,
      powerOnHours: 47_010,
    });
    expect(rows[0]!.limitation).toBeUndefined();
    expect(rows[0]!.healthNote).toMatch(/^248 bad spots/);
  });
});
