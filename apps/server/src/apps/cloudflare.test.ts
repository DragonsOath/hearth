import { mkdtempSync, readFileSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { VAULT_TUNNEL_IMAGE } from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import type { CredentialBroker } from "../credentials/broker";
import { openDatabase, runMigrations } from "../db/client";
import * as t from "../db/schema";
import type { PlannedStep, StepRun } from "../jobs/operations";
import { readCloudflare } from "./cloudflare";
import { CloudflareOperations } from "./cloudflare-control";
import { fakeCloudflare, FAKE_CF_ZONE } from "./fake-cloudflare";
import type { Fetch } from "./http";
import { outsideUpSteps, tokenFileOf, tunnelAppCompose, vaultTunnelHooks } from "../vault/tunnel";

/**
 * Shared Vault's outside access on Cloudflare, against the stand-in API: a tunnel only for Shared
 * Vault, two addresses that never replace the owner's own, the token only in Hearth's file, and
 * all of it taken away again.
 */

const KEY = "e2e-cf-token";
const service = { id: "cf", name: "Cloudflare" };
const base: PlannedStep = {
  label: "",
  serviceName: "",
  changes: true,
  policy: "approve-first",
  policyReason: "",
};

async function setup(opts: { wrap?: (next: Fetch) => Fetch } = {}) {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  const cf = fakeCloudflare();
  const settings = new Map<string, string>();
  const dataDir = mkdtempSync(path.join(tmpdir(), "hearth-cf-"));
  const hooks = vaultTunnelHooks({
    store: {
      get: async () => settings.get("tunnel"),
      set: async (v) => void (v ? settings.set("tunnel", v) : settings.delete("tunnel")),
      setBases: async (invite, photos) => {
        if (invite) settings.set("invite", invite);
        else settings.delete("invite");
        if (photos) settings.set("photos", photos);
        else settings.delete("photos");
      },
    },
    dataDir,
    joinPort: 7461,
    immichOrigin: async () => "http://192.168.1.20:2283",
  });
  const broker = {
    use: (_s: unknown, fn: (c: { value: string }) => unknown) => fn({ value: KEY }),
  } as unknown as CredentialBroker;
  const ops = new CloudflareOperations(
    handle,
    broker,
    opts.wrap ? opts.wrap(cf.fetch) : cf.fetch,
    () => hooks,
  );
  const run = async (params: PlannedStep["params"]) => {
    const planned = await ops.plan(service, params, base);
    const step: StepRun = {
      kind: "app-cloudflare-control",
      serviceId: "cf",
      requestedBy: "you",
      params: planned.params!,
      ...(planned.change ? { change: planned.change } : {}),
    };
    return { planned, step, outcome: await ops.run(step, service) };
  };
  return { handle, cf, settings, dataDir, hooks, ops, run };
}

describe("Shared Vault's tunnel on Cloudflare", () => {
  it("plans a protected tunnel that reaches the invite page and Immich only", async () => {
    const { ops } = await setup();
    const planned = await ops.plan(service, { op: "vault-tunnel-up", zone: FAKE_CF_ZONE }, base);
    expect(planned.params).toMatchObject({
      op: "vault-tunnel-up",
      joinHost: "join.example.com",
      photosHost: "photos.example.com",
      protected: "yes",
    });
    const rows = JSON.stringify(planned.change);
    expect(rows).toContain("The invite page, nothing else");
    expect(rows).toContain("Hearth itself is never reachable from outside");
    expect(rows).toContain("http://127.0.0.1:7461");
  });

  it("never takes over an address the owner already uses, or one outside the domain", async () => {
    const { ops } = await setup();
    await expect(
      ops.plan(
        service,
        { op: "vault-tunnel-up", zone: FAKE_CF_ZONE, joinHost: "taken.example.com" },
        base,
      ),
    ).rejects.toThrow(/already used on Cloudflare/);
    await expect(
      ops.plan(
        service,
        { op: "vault-tunnel-up", zone: FAKE_CF_ZONE, joinHost: "join.other.org" },
        base,
      ),
    ).rejects.toThrow(/isn't an address under example.com/);
    await expect(
      ops.plan(service, { op: "vault-tunnel-up", zone: "other.org" }, base),
    ).rejects.toThrow(/isn't a domain this Cloudflare token reaches/);
    await expect(
      ops.plan(
        service,
        {
          op: "vault-tunnel-up",
          zone: FAKE_CF_ZONE,
          joinHost: "a.example.com",
          photosHost: "a.example.com",
        },
        base,
      ),
    ).rejects.toThrow(/two different addresses/);
  });

  it("sets it up, writes the token only to Hearth's file, and Cloudflare confirms it", async () => {
    const { cf, settings, dataDir, handle, run } = await setup();
    const { planned, outcome } = await run({ op: "vault-tunnel-up", zone: FAKE_CF_ZONE });
    expect(outcome).toMatchObject({ ok: true, verified: true });
    const tunnel = cf.tunnels().find((x) => x.name === "hearth-shared-vault")!;
    expect(tunnel.ingress).toEqual([
      { hostname: "join.example.com", service: "http://127.0.0.1:7461" },
      { hostname: "photos.example.com", service: "http://192.168.1.20:2283" },
      { service: "http_status:404" },
    ]);
    const mine = cf.records().filter((r) => r.content === `${tunnel.id}.cfargotunnel.com`);
    expect(mine.map((r) => r.name).sort()).toEqual(["join.example.com", "photos.example.com"]);
    // The owner's own records are untouched.
    expect(cf.records().map((r) => r.id)).toEqual(expect.arrayContaining(["rec-www", "rec-taken"]));
    // The token: in the file, readable only by Hearth's user, and nowhere else.
    const file = tokenFileOf(dataDir);
    const secret = `e2e-TUNNEL-SECRET-${tunnel.id}`;
    expect(readFileSync(file, "utf8")).toBe(`TUNNEL_TOKEN=${secret}\n`);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0);
    const audit = JSON.stringify(await handle.db.select().from(t.auditLog).all());
    for (const where of [
      JSON.stringify(planned),
      JSON.stringify(outcome),
      audit,
      JSON.stringify([...settings]),
    ])
      expect(where).not.toContain("TUNNEL-SECRET");
    expect(settings.get("invite")).toBe("https://join.example.com");
    expect(settings.get("photos")).toBe("https://photos.example.com");
  });

  it("setting it up again reuses the tunnel and its addresses", async () => {
    const { cf, run } = await setup();
    await run({ op: "vault-tunnel-up", zone: FAKE_CF_ZONE });
    const again = await run({ op: "vault-tunnel-up", zone: FAKE_CF_ZONE });
    expect(again.outcome.ok).toBe(true);
    expect(cf.tunnels().filter((x) => x.name === "hearth-shared-vault" && !x.deleted)).toHaveLength(
      1,
    );
    expect(cf.records().filter((r) => r.name === "join.example.com")).toHaveLength(1);
  });

  it("turning it off (and the undo) removes only what Hearth made", async () => {
    const { cf, dataDir, settings, ops, run } = await setup();
    const up = await run({ op: "vault-tunnel-up", zone: FAKE_CF_ZONE });
    const id = cf.tunnels().find((x) => x.name === "hearth-shared-vault")!.id;
    cf.connect(id); // the tunnel app is running
    const undone = await ops.undo(up.step, service);
    expect(undone).toMatchObject({ ok: true, verified: true });
    expect(cf.tunnels().find((x) => x.id === id)?.deleted).toBe(true);
    expect(cf.tunnels().find((x) => x.name === "home-pc")?.deleted).toBe(false);
    expect(
      cf
        .records()
        .map((r) => r.id)
        .sort(),
    ).toEqual(["rec-taken", "rec-www"]);
    expect(existsSync(tokenFileOf(dataDir))).toBe(false);
    expect(settings.size).toBe(0);
    await expect(ops.plan(service, { op: "vault-tunnel-down" }, base)).rejects.toThrow(
      /no outside access/,
    );
  });

  it("an address taken after the plan leaves what was made on record, and turning off removes it", async () => {
    const { cf, settings, ops, run } = await setup();
    const planned = await ops.plan(service, { op: "vault-tunnel-up", zone: FAKE_CF_ZONE }, base);
    // Someone takes the photos address on Cloudflare before it runs.
    await cf.fetch(
      "https://api.cloudflare.com/client/v4/zones/zone000000000000000000000000001/dns_records",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ type: "A", name: "photos.example.com", content: "203.0.113.9" }),
        signal: AbortSignal.timeout(5_000),
      },
    );
    const step: StepRun = {
      kind: "app-cloudflare-control",
      serviceId: "cf",
      requestedBy: "you",
      params: planned.params!,
    };
    expect(await ops.run(step, service)).toMatchObject({ ok: false, stale: true });
    const tunnel = cf.tunnels().find((x) => x.name === "hearth-shared-vault" && !x.deleted)!;
    const joinRecord = cf.records().find((r) => r.name === "join.example.com")!;
    expect(joinRecord.content).toBe(`${tunnel.id}.cfargotunnel.com`);
    // Kept for turning off, but no invite links on a half-made setup.
    expect(JSON.parse(settings.get("tunnel")!)).toMatchObject({
      partial: true,
      records: [joinRecord.id],
    });
    expect(settings.has("invite")).toBe(false);

    expect((await run({ op: "vault-tunnel-down" })).outcome).toMatchObject({ ok: true });
    expect(cf.records().some((r) => r.id === joinRecord.id)).toBe(false);
    expect(cf.tunnels().find((x) => x.id === tunnel.id)?.deleted).toBe(true);
    // The other address was never Hearth's.
    expect(cf.records().some((r) => r.name === "photos.example.com")).toBe(true);
  });

  it("a failure after the addresses are made still lets turning off remove them", async () => {
    let failToken = true;
    const { cf, ops, run } = await setup({
      wrap: (next) => async (url, init) => {
        if (failToken && url.endsWith("/token")) {
          failToken = false;
          return next(url.replace("/token", "/nowhere"), init);
        }
        return next(url, init);
      },
    });
    expect((await run({ op: "vault-tunnel-up", zone: FAKE_CF_ZONE })).outcome.ok).toBe(false);
    // A second try finds both addresses already leading to the tunnel, and keeps them as Hearth's.
    expect((await run({ op: "vault-tunnel-up", zone: FAKE_CF_ZONE })).outcome).toMatchObject({
      ok: true,
      verified: true,
    });
    expect(
      await ops.undo(
        {
          kind: "app-cloudflare-control",
          serviceId: "cf",
          requestedBy: "you",
          params: { op: "vault-tunnel-up" },
        },
        service,
      ),
    ).toMatchObject({ ok: true });
    expect(
      cf
        .records()
        .map((r) => r.id)
        .sort(),
    ).toEqual(["rec-taken", "rec-www"]);
  });

  it("turning off keeps what it knows until Cloudflare confirms the tunnel is gone", async () => {
    let keepTunnel = true;
    const { cf, settings, ops, run } = await setup({
      wrap: (next) => async (url, init) => {
        // Cloudflare answers the delete but still lists the tunnel.
        if (keepTunnel && init.method === "DELETE" && /cfd_tunnel\/[^/]+$/.test(url))
          return next(url.replace(/cfd_tunnel\/[^/]+$/, "cfd_tunnel"), { ...init, method: "GET" });
        return next(url, init);
      },
    });
    await run({ op: "vault-tunnel-up", zone: FAKE_CF_ZONE });
    const id = cf.tunnels().find((x) => x.name === "hearth-shared-vault")!.id;
    const first = await run({ op: "vault-tunnel-down" });
    expect(first.outcome).toMatchObject({ ok: false, result: /off again to finish/ });
    expect(JSON.parse(settings.get("tunnel")!)).toMatchObject({ tunnelId: id, partial: true });
    expect(settings.has("invite")).toBe(false);
    // A retry is not refused as "no outside access", and finishes the job.
    keepTunnel = false;
    expect((await run({ op: "vault-tunnel-down" })).outcome).toMatchObject({
      ok: true,
      verified: true,
    });
    expect(cf.tunnels().find((x) => x.id === id)?.deleted).toBe(true);
    expect(settings.size).toBe(0);
    await expect(ops.plan(service, { op: "vault-tunnel-down" }, base)).rejects.toThrow(
      /no outside access/,
    );
  });

  it("the tunnel app runs the pinned cloudflared, on the host, with the token from the file", () => {
    const yaml = tunnelAppCompose("/data/shared-vault/tunnel.env");
    expect(yaml).toContain(`image: ${VAULT_TUNNEL_IMAGE}`);
    expect(yaml).toContain("network_mode: host");
    expect(yaml).toContain('path: "/data/shared-vault/tunnel.env"');
    expect(yaml).not.toMatch(/TUNNEL_TOKEN|--token/);
    const steps = outsideUpSteps({ cloudflareId: "cf", zone: "example.com", tokenFile: "/x" });
    expect(steps.map((s) => s.kind)).toEqual(["app-cloudflare-control", "compose-install"]);
  });

  it("health says when Shared Vault's tunnel is down", async () => {
    const { cf, run } = await setup();
    await run({ op: "vault-tunnel-up", zone: FAKE_CF_ZONE });
    const id = cf.tunnels().find((x) => x.name === "hearth-shared-vault")!.id;
    cf.connect(id);
    expect((await readCloudflare(KEY, cf.fetch)).status).toBe("ok");
    await cf.fetch(
      `https://api.cloudflare.com/client/v4/accounts/acc0000000000000000000000000001/cfd_tunnel/${id}/connections`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${KEY}` },
        signal: AbortSignal.timeout(5_000),
      },
    );
    const report = await readCloudflare(KEY, cf.fetch);
    expect(report.issues.map((i) => i.key)).toContain("vault-tunnel-down");
    expect(report.status).toBe("failing");
  });
});
