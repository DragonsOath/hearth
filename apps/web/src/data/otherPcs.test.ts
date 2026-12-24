import { afterEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@dragon-control/core";
import { noNumbersFrom, withOtherPcs } from "./api";

/** This Hearth's own workspace, as far as joining other PCs' systems to it goes. */
const own = {
  environment: "real",
  hosts: [{ id: "zorin", name: "Zorin" }],
  services: [],
  inactiveServices: [],
  apps: [],
  incidents: [],
} as unknown as Workspace;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Hearth's answers by address; anything else is a 404. */
function answers(by: Record<string, () => Response>) {
  const asked: string[] = [];
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return by[url]?.() ?? json(404, { message: "Not found." });
  });
  return asked;
}

afterEach(() => vi.unstubAllGlobals());

describe("a joined PC's numbers on your Hearth's Home (12-23)", () => {
  const pcs = {
    pcs: [
      { id: "f4a8035986", name: "Dragons-Forge", online: true },
      { id: "0a1b2c3d4e", name: "Dragons-Vault", online: false },
    ],
  };

  it("joins an online PC's machine and systems to this Hearth's, marked with that PC", async () => {
    const asked = answers({
      "/api/pcs": () => json(200, pcs),
      "/api/on/f4a8035986/workspace": () =>
        json(200, {
          environment: "real",
          hosts: [{ id: "dragons-forge", name: "Dragons-Forge", connection: "this-machine" }],
          services: [],
          inactiveServices: [],
          apps: [],
          incidents: [],
        }),
    });
    const ws = await withOtherPcs(own);
    expect(ws.hosts.map((h) => [h.id, h.pcId])).toEqual([
      ["zorin", undefined],
      ["pc~f4a8035986~dragons-forge", "f4a8035986"],
    ]);
    expect(ws.pcProblems).toBeUndefined();
    // An offline PC is not asked.
    expect(asked.filter((u) => u.includes("0a1b2c3d4e"))).toEqual([]);
  });

  it("keeps what a PC said when it would not hand its systems over, instead of nothing", async () => {
    // What every read of a joined PC got from a Hearth on 0.117 to 0.121 with the Premium package.
    answers({
      "/api/pcs": () => json(200, pcs),
      "/api/on/f4a8035986/workspace": () => json(403, { message: "Sign in to do this." }),
    });
    const ws = await withOtherPcs(own);
    expect(ws.hosts.map((h) => h.id)).toEqual(["zorin"]);
    expect(ws.pcProblems).toEqual({ f4a8035986: "Sign in to do this." });
  });

  it("says why there are no numbers: offline, could not be read, or not discovered, and offers Discover only for the last", () => {
    const failed = noNumbersFrom("Dragons-Forge", { online: true }, "Sign in to do this.");
    expect(failed.text).toBe(
      "No numbers from Dragons-Forge: it is online, but Hearth could not read them (Sign in to do this). Hearth tries again by itself.",
    );
    expect(failed.discover).toBe(false);
    expect(failed.text).not.toMatch(/has not looked at its own machine/);

    const offline = noNumbersFrom("Dragons-Vault", { online: false }, undefined);
    expect(offline.text).toMatch(/it is offline/);
    expect(offline.discover).toBe(false);

    // It answered, and has nothing of its own yet: the one case where looking is the fix.
    expect(noNumbersFrom("Dragons-Forge", { online: true }, undefined)).toEqual({
      text: "No numbers from Dragons-Forge yet: it has not looked at its own machine.",
      discover: true,
    });
  });
});
