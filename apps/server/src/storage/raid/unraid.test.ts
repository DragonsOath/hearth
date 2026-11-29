import { describe, expect, it } from "vitest";
import { fixtureIO } from "./io";
import { parseIni, unraidDriver, unraidToArray } from "./unraid";

// The shape Unraid writes (parse_ini_file sections, quoted values). Not captured from a real
// server yet: replace with a real capture after the trial-VM test.
const DISKS = `["parity"]
idx="0"
name="parity"
device="sdb"
id="WDC_WD80EFAX-68KNBN0_VAJ12345"
size="7814026532"
status="DISK_OK"
rotational="1"
temp="33"
numErrors="0"
type="Parity"
["disk1"]
idx="1"
name="disk1"
device="sdc"
id="ST4000VN008-2DR166_ZGY1AAAA"
size="3907018532"
status="DISK_OK"
rotational="1"
temp="*"
numErrors="0"
fsType="xfs"
fsSize="3905110812"
fsFree="1905110812"
type="Data"
["disk2"]
idx="2"
name="disk2"
device="sdd"
id="ST4000VN008-2DR166_ZGY1BBBB"
size="3907018532"
status="DISK_OK"
temp="35"
numErrors="0"
fsType="xfs"
fsSize="3905110812"
fsFree="3000000000"
type="Data"
["disk3"]
idx="3"
name="disk3"
device=""
status="DISK_NP"
type="Data"
["cache"]
idx="30"
name="cache"
device="nvme0n1"
status="DISK_OK"
type="Cache"
["flash"]
name="flash"
device="sda"
status="DISK_OK"
type="Flash"
`;

const VARS = `version="7.0.1"
mdState="STARTED"
mdNumDisabled="0"
mdResync="0"
mdResyncPos="0"
sbSynced="1764000000"
sbSynced2="1764030000"
sbSyncErrs="0"
`;

describe("Unraid's array", () => {
  it("reads parity and data drives, leaving out empty slots, pools and the flash", () => {
    const a = unraidToArray(DISKS, VARS)!;
    expect(a.tech).toBe("unraid");
    expect(a.health).toBe("healthy");
    expect(a.healthText).toMatch(/1 parity drive/);
    expect(a.members.map((m) => m.name)).toEqual(["parity", "disk1", "disk2"]);
    expect(a.members[0]).toMatchObject({ role: "parity", device: "/dev/sdb", serial: "VAJ12345" });
    expect(a.members[1]!.stateText).toBe("Working, spun down");
    expect(a.members[1]!.usedBytes).toBe((3905110812 - 1905110812) * 1024);
    expect(a.canLose).toBe(1);
    expect(a.levelText).toBe("1 parity drive, 2 data drives");
    expect(a.lastCheck).toMatchObject({ errors: 0, text: "Last parity check found no errors" });
  });

  it("says a disabled drive is emulated, and that one more failure could lose data", () => {
    const a = unraidToArray(
      DISKS.replace('status="DISK_OK"\ntemp="35"', 'status="DISK_DSBL"\ntemp="35"'),
      VARS.replace('mdNumDisabled="0"', 'mdNumDisabled="1"'),
    )!;
    expect(a.health).toBe("degraded");
    expect(a.healthText).toMatch(/emulated from parity/);
    expect(a.counts.failed).toBe(1);
    expect(a.canLose).toBe(0);
  });

  it("shows a running parity check with its progress, and a rebuild as a rebuild", () => {
    const checking = unraidToArray(
      DISKS,
      VARS.replace(
        'mdResync="0"\nmdResyncPos="0"',
        'mdResync="1000"\nmdResyncPos="250"\nmdResyncAction="check P"\nmdResyncDb="100"\nmdResyncDt="1"',
      ),
    )!;
    expect(checking.health).toBe("checking");
    expect(checking.sync).toMatchObject({ action: "check", progressPct: 25, speedKiBs: 100 });
    const rebuild = unraidToArray(
      DISKS,
      VARS.replace(
        'mdResync="0"\nmdResyncPos="0"',
        'mdResync="1000"\nmdResyncPos="10"\nmdResyncAction="recon D2"',
      ),
    )!;
    expect(rebuild.health).toBe("rebuilding");
  });

  it("says a stopped array is stopped", () => {
    const a = unraidToArray(DISKS, VARS.replace("STARTED", "STOPPED"))!;
    expect(a.health).toBe("inactive");
    expect(a.healthText).toMatch(/Main tab/);
  });

  it("reads the files from /var/local/emhttp, and offers no changes", async () => {
    const io = fixtureIO({
      files: { "/var/local/emhttp/disks.ini": DISKS, "/var/local/emhttp/var.ini": VARS },
      lsblk: { blockdevices: [] },
    });
    const env = { io, blocks: [], candidates: [], ready: { ready: false }, sample: false };
    expect(await unraidDriver.present(env)).toBe(true);
    expect((await unraidDriver.support(env)).support).toBe("read");
    const [a] = await unraidDriver.arrays(env);
    expect(unraidDriver.actions(a!, env)).toEqual([]);
    expect(
      await unraidDriver.present({ io: fixtureIO({ files: {}, lsblk: {} }), blocks: [] }),
    ).toBe(false);
  });

  it("parses Unraid's ini format", () => {
    expect(parseIni('["a"]\nx="1"\ny=2\n; note\n["b"]\nz=""')).toEqual({
      a: { x: "1", y: "2" },
      b: { z: "" },
    });
  });
});
