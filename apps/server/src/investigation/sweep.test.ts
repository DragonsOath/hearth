import { describe, expect, it } from "vitest";
import type { Finding } from "@dragon-control/core";
import { GapError } from "../admin/scope";
import type { FindingsEngine } from "../findings/engine";
import { checkMySetup } from "./sweep";

function fakeEngine(findings: Partial<Finding>[]) {
  const ticks: string[][] = [];
  const engine = {
    analyzers: [{ id: "docker.containers" }, { id: "host.known-problems" }],
    tick: async (o: { only?: string[] }) => {
      ticks.push(o.only ?? []);
      return [];
    },
    findings: {
      list: async () =>
        findings.map((f, i) => ({
          number: i + 1,
          kind: "problem",
          severity: "high",
          nature: "degraded",
          summary: "",
          evidence: [],
          ...f,
        })),
    },
  } as unknown as FindingsEngine;
  return { engine, ticks };
}

describe("Check my setup", () => {
  it("looks again at everything, puts problems first, and shows a fault found twice once", async () => {
    const { engine, ticks } = fakeEngine([
      {
        title: "The network card enp4s0 froze",
        summary: "Its send queue stopped.",
        evidence: [{ label: "Network card", value: "enp4s0" }],
      },
      { title: "An old observation", kind: "observation", severity: "low" },
      { title: "Movies volume is 93% full", nature: "maintenance" },
    ]);
    const r = await checkMySetup({
      engine,
      host: {
        checks: async () => ({
          nics: [],
          kernel: [],
          items: [
            {
              area: "pressure",
              status: "ok",
              title: "Memory, disks and processor have room",
              detail: "",
            },
            {
              area: "network",
              status: "problem",
              title: "The network card enp4s0 froze",
              detail: "",
            },
            {
              area: "resent",
              status: "problem",
              title: "plex is losing data on the network",
              detail: "",
            },
          ],
        }),
      },
      now: () => new Date("2026-12-11T20:00:00Z"),
    });
    expect(ticks).toEqual([["docker.containers", "host.known-problems"]]);
    expect(r.items.map((i) => [i.status, i.title, i.findingNumber])).toEqual([
      ["problem", "The network card enp4s0 froze", 1],
      ["problem", "plex is losing data on the network", undefined],
      ["attention", "Movies volume is 93% full", 3],
      ["ok", "Memory, disks and processor have room", undefined],
    ]);
    expect(r.headline).toBe("2 things need fixing.");
    expect(r.host).toEqual({ looked: true });
  });

  it("with host administration off, says what it couldn't see and how to turn it on", async () => {
    const { engine } = fakeEngine([]);
    const r = await checkMySetup({
      engine,
      host: {
        checks: async () => {
          throw new GapError(
            "Administering homelab is switched off. The owner can switch it on in Settings > Ember > Administration.",
            "missing-permission",
          );
        },
      },
    });
    expect(r.host.looked).toBe(false);
    expect(r.items.map((i) => i.status)).toEqual(["unseen", "ok"]);
    expect(r.items[0]!.detail).toMatch(/Settings > Ember > Administration/);
    expect(r.headline).toBe("Everything Hearth could see is fine; some parts it couldn't look at.");
  });
});
