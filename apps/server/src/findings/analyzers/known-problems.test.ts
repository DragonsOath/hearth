import { describe, expect, it } from "vitest";
import type { DbHandle } from "../../db/client";
import type { Run } from "../../investigation/checks";
import type { HostFiles } from "../../investigation/readings";
import { knownProblemsAnalyzer } from "./known-problems";

/** One Realtek 2.5 Gb card on the r8169 driver, as on the server where a show kept stopping. */
function fakeFiles(card: { txTimeout: number; vendor?: string }): HostFiles {
  const base = "/sys/class/net/enp4s0";
  const files: Record<string, string> = {
    [`${base}/operstate`]: "up",
    [`${base}/speed`]: "1000",
    [`${base}/duplex`]: "full",
    [`${base}/carrier_changes`]: "5",
    [`${base}/device/vendor`]: card.vendor ?? "0x10ec",
    [`${base}/device/device`]: "0x8125",
    [`${base}/statistics/tx_errors`]: "200",
  };
  return {
    read: async (p) => {
      if (p === `${base}/queues/tx-0/tx_timeout`) return String(card.txTimeout);
      if (p in files) return files[p]!;
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    },
    list: async (d) => {
      if (d === "/sys/class/net") return ["enp4s0", "docker0", "lo"];
      if (d === `${base}/queues`) return ["rx-0", "tx-0"];
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    },
    link: async (p) => {
      if (p === `${base}/device/driver`) return "../../../bus/pci/drivers/r8169";
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    },
  };
}

const quietLog: Run = async () => ({ code: 0, out: "" });

async function tick(
  a: ReturnType<typeof knownProblemsAnalyzer>,
  now: Date,
  memo: unknown,
  environment: "real" | "demo" = "real",
) {
  return a.run({ handle: {} as DbHandle, now, memo, environment });
}

describe("known problems: a network card's send queue freezing", () => {
  it("a rising frozen-queue counter is a problem, with the plain fix; quiet again, it resolves", async () => {
    const card = { txTimeout: 48 };
    const a = knownProblemsAnalyzer({ files: fakeFiles(card), run: quietLog, anyPlatform: true });
    const t0 = new Date("2026-12-11T20:00:00Z");
    // First look: 48 freezes since the driver loaded, none now. Only a heads-up about the card.
    const first = await tick(a, t0, null);
    expect(first.status).toBe("ok");
    expect(first.drafts.map((d) => [d.key, d.kind])).toEqual([
      ["known:risky-nic:enp4s0", "observation"],
    ]);
    // It freezes again.
    card.txTimeout = 51;
    const second = await tick(a, new Date(t0.getTime() + 5 * 60_000), first.memo);
    const d = second.drafts[0]!;
    expect(d).toMatchObject({
      key: "known:nic-tx-timeout:enp4s0",
      kind: "problem",
      severity: "high",
      title: "The network card enp4s0 froze",
    });
    expect(d.summary).toMatch(/loading circle/);
    expect(d.nextSteps[0]).toMatch(/unplug the server's network cable for 10 seconds/);
    expect(d.evidence.map((e) => e.value)).toContain("51 times");
    // 40 quiet minutes later it is gone, and the recheck resolves it (the key is covered).
    const later = await tick(a, new Date(t0.getTime() + 45 * 60_000), second.memo);
    expect(later.drafts.map((x) => x.key)).toEqual(["known:risky-nic:enp4s0"]);
    expect(later.covered("known:nic-tx-timeout:enp4s0")).toBe(true);
    expect(later.covered("host:memory:x")).toBe(false);
  });

  it("from the kernel log on the first look, and twice in a week recommends the lasting fix", async () => {
    const card = { txTimeout: 48 };
    const t0 = new Date("2026-12-11T20:00:00Z");
    let log = `2026-12-11T19:58:00+00:00 homelab kernel: r8169 0000:04:00.0 enp4s0: NETDEV WATCHDOG: CPU: 9: transmit queue 0 timed out 5304 ms`;
    const since: string[] = [];
    const run: Run = async (_c, args) => {
      since.push(args[args.indexOf("--since") + 1]!);
      return { code: 0, out: log };
    };
    const a = knownProblemsAnalyzer({ files: fakeFiles(card), run, anyPlatform: true });
    const first = await tick(a, t0, null);
    expect(first.drafts[0]!.title).toBe("The network card enp4s0 froze");
    expect(first.drafts[0]!.evidence.some((e) => /NETDEV WATCHDOG/.test(e.value))).toBe(true);
    // The next read starts where this one ended.
    log = "";
    const quiet = await tick(a, new Date(t0.getTime() + 2 * 3_600_000), first.memo);
    expect(since).toEqual(["-24h", "2026-12-11 20:00:00 UTC"]);
    expect(quiet.drafts.some((x) => x.kind === "problem")).toBe(false);
    // Two days later it freezes again: a second episode this week.
    card.txTimeout = 60;
    const again = await tick(a, new Date(t0.getTime() + 2 * 86_400_000), quiet.memo);
    const d = again.drafts[0]!;
    expect(d.title).toBe("The network card enp4s0 keeps freezing");
    expect(d.nextSteps.join(" ")).toMatch(/r8125/);
    expect(d.nextSteps.join(" ")).toMatch(/2 times this week/);
  });

  it("a card with no known trouble says nothing; sample data and unreadable systems are honest", async () => {
    const plain = knownProblemsAnalyzer({
      files: fakeFiles({ txTimeout: 0, vendor: "0x8086" }),
      run: quietLog,
      anyPlatform: true,
    });
    expect((await tick(plain, new Date(), null)).drafts).toEqual([]);
    expect((await tick(plain, new Date(), null, "demo")).status).toBe("off");
    const blind = knownProblemsAnalyzer({
      files: {
        read: async () => Promise.reject(new Error("no")),
        list: async () => Promise.reject(new Error("no")),
        link: async () => Promise.reject(new Error("no")),
      },
      run: async () => ({ code: 1, out: "" }),
      anyPlatform: true,
    });
    const r = await tick(blind, new Date(), null);
    expect(r.status).toBe("unavailable");
    expect(r.covered("known:nic-tx-timeout:enp4s0")).toBe(false);
  });
});
