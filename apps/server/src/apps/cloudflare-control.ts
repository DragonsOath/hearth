import {
  CLOUDFLARE_OPS,
  vaultHostOk,
  type CloudflareOp,
  type StepParams,
  type VaultNameCheck,
  type VaultTunnelState,
  vaultNameWarning,
} from "@dragon-control/core";
import type { CredentialBroker } from "../credentials/broker";
import type { DbHandle } from "../db/client";
import type { PlannedStep, StepOutcome, StepRun } from "../jobs/operations";
import { recordAudit } from "../store/audit";
import type { Fetch } from "./http";
import {
  cf,
  CLOUDFLARE_API,
  CloudflareError,
  listTunnels,
  listZones,
  tunnelRoutes,
  VAULT_TUNNEL,
  type IngressRule,
  type RawZone,
} from "./cloudflare";

/**
 * Shared Vault's outside access, on the owner's own Cloudflare account (app-cloudflare-control,
 * params.op): vault-tunnel-up makes a tunnel just for Shared Vault that sends one address to the
 * invite page and one to Immich, and answers "not found" for anything else, so Hearth itself never
 * faces the internet. It adds those two addresses to the domain (never replacing one the owner
 * already uses) and writes the tunnel's token to a file only Hearth can read, for the tunnel app.
 * vault-tunnel-down takes all of it away again; it is also the undo.
 *
 * Every plan here is protected: approving asks the owner to confirm it is them. The token never
 * appears in a plan, a log or the audit trail.
 */

export interface VaultTunnelHooks {
  /** Where each address leads: the invite page (loopback) and Immich (its address at home). */
  origins(): Promise<{ join: string; photos: string }>;
  current(): Promise<VaultTunnelState | undefined>;
  /** Keeps (or clears) what Hearth made, and the addresses invites and phones use. */
  save(state: VaultTunnelState | undefined): Promise<void>;
  /** Writes the tunnel's token for the tunnel app (or removes it). */
  writeToken(token: string | undefined): Promise<void>;
  /**
   * Whether a name already answers outside Cloudflare's own records (a wildcard, a site at home),
   * over public DNS and HTTPS (vault/names.ts).
   */
  checkName?(host: string, zone: string): Promise<VaultNameCheck>;
  now?: () => Date;
}

type Service = { id: string; name: string };

/**
 * Shared Vault's side of the tunnel, set once when Hearth starts (app.ts). Hearth builds its plan
 * runner in more than one place, so they all read it from here.
 */
export const vaultTunnelHooks: { current?: VaultTunnelHooks } = {};

interface RawRecord {
  id: string;
  type?: string;
  name?: string;
  content?: string;
}

const target = (tunnelId: string) => `${tunnelId}.cfargotunnel.com`;
const clean = (v: unknown) =>
  String(v ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");

export class CloudflareOperations {
  constructor(
    private readonly handle: DbHandle,
    private readonly broker: CredentialBroker,
    private readonly fetchImpl: Fetch,
    private readonly hooks: () => VaultTunnelHooks | undefined = () => vaultTunnelHooks.current,
  ) {}

  private use<T>(
    service: Service,
    purpose: string,
    access: "read" | "change",
    fn: (key: string) => Promise<T>,
  ) {
    return this.broker.use(
      { serviceId: service.id, purpose, access, destination: CLOUDFLARE_API },
      ({ value }) => fn(value),
    );
  }

  private vault(): VaultTunnelHooks {
    const h = this.hooks();
    if (!h) throw new Error("Shared Vault isn't available on this Hearth.");
    return h;
  }

  private records(key: string, zoneId: string, name: string) {
    return cf<RawRecord[]>(
      this.fetchImpl,
      key,
      "GET",
      `/zones/${zoneId}/dns_records?name=${encodeURIComponent(name)}`,
    ).then((r) => r ?? []);
  }

  async plan(
    service: Service,
    params: StepParams | undefined,
    base: PlannedStep,
  ): Promise<PlannedStep> {
    const op = String(params?.op ?? "") as CloudflareOp;
    if (!CLOUDFLARE_OPS.includes(op))
      throw new Error(`Say what to do: ${CLOUDFLARE_OPS.join(" or ")}.`);
    const vault = this.vault();
    if (op === "vault-tunnel-down") {
      const now = await vault.current();
      if (!now) throw new Error("Shared Vault has no outside access to turn off.");
      return {
        ...base,
        label: `Turn off Shared Vault's outside access (${now.joinHost}, ${now.photosHost})`,
        serviceName: service.name,
        params: { op, protected: "yes" },
        change: {
          summary: "Turn off Shared Vault's outside access",
          settings: [
            { name: "Invite links", before: `https://${now.joinHost}`, after: "Stop working" },
            {
              name: "Phones outside your home",
              before: `Upload to https://${now.photosHost}`,
              after: "Wait until they are home again (nothing is lost)",
            },
            {
              name: "On Cloudflare",
              before: `The tunnel ${VAULT_TUNNEL} and its 2 addresses`,
              after: "Removed (your other addresses and tunnels stay)",
            },
          ],
        },
      };
    }
    const zoneName = clean(params?.zone);
    const joinHost = clean(params?.joinHost) || `vault.${zoneName}`;
    const photosHost = clean(params?.photosHost) || `vault-photos.${zoneName}`;
    // Names the owner saw a warning for in the setup form and chose to use anyway.
    const accepted = new Set(
      String(params?.inUseOk ?? "")
        .split(",")
        .map(clean)
        .filter(Boolean),
    );
    if (!zoneName) throw new Error("Say which domain to use (params.zone).");
    for (const h of [joinHost, photosHost])
      if (!vaultHostOk(h, zoneName))
        throw new Error(`${h} isn't an address under ${zoneName} (like vault.${zoneName}).`);
    if (joinHost === photosHost)
      throw new Error("The invite page and the photos need two different addresses.");
    const origins = await vault.origins();
    return this.use(service, "plan Shared Vault's outside access", "read", async (key) => {
      const zones = await listZones(this.fetchImpl, key);
      const zone = zones.find((z) => z.name.toLowerCase() === zoneName);
      if (!zone)
        throw new Error(
          `${zoneName} isn't a domain this Cloudflare token reaches (it reaches ${zones.map((z) => z.name).join(", ") || "none"}).`,
        );
      const account = zone.account?.id;
      if (!account) throw new Error(`Cloudflare doesn't say which account ${zoneName} is in.`);
      const existing = (await listTunnels(this.fetchImpl, key, account)).find(
        (t) => t.name === VAULT_TUNNEL,
      );
      // Never take over an address the owner already uses for something else.
      const before: Record<string, string> = {};
      for (const [h, role] of [
        [joinHost, "join"],
        [photosHost, "photos"],
      ] as const) {
        const found = await this.records(key, zone.id, h);
        const taken = found.find((r) => !existing || r.content !== target(existing.id));
        if (taken)
          throw new Error(
            `${h} is already used on Cloudflare (${taken.type ?? "a record"} to ${taken.content ?? "somewhere"}). Choose another address, or remove that record yourself.`,
          );
        if (found.length) {
          before[h] = "Shared Vault's (made before)";
          continue;
        }
        // No record of its own, but it can still answer: a wildcard, or a site at home.
        const check = await vault.checkName?.(h, zoneName);
        const warning = check && vaultNameWarning(check, role);
        if (warning && !accepted.has(h)) throw new Error(warning);
        before[h] =
          check?.state === "in-use"
            ? `Reaches ${check.what ?? "something"} now (you chose to use it)`
            : check?.state === "wildcard"
              ? `Covered by *.${zoneName} (nothing answered)`
              : check?.state === "unknown"
                ? "Couldn't be checked (you chose to use it)"
                : "Not used";
      }
      return {
        ...base,
        label: `Set up Shared Vault's outside access at ${joinHost} and ${photosHost}`,
        serviceName: service.name,
        params: {
          op,
          zone: zoneName,
          joinHost,
          photosHost,
          ...(accepted.size ? { inUseOk: [...accepted].join(",") } : {}),
          protected: "yes",
        },
        change: {
          summary: "Set up Shared Vault's outside access through a Cloudflare tunnel",
          settings: [
            {
              name: "Tunnel",
              before: existing ? `${VAULT_TUNNEL} (made before)` : "None",
              after: `${VAULT_TUNNEL}, only for Shared Vault`,
            },
            { name: joinHost, before: before[joinHost]!, after: "The invite page, nothing else" },
            {
              name: photosHost,
              before: before[photosHost]!,
              after: "Immich, for phones to upload",
            },
            {
              name: "Any other address or path",
              before: "",
              after: "Not found (Hearth itself is never reachable from outside)",
            },
            {
              name: "Where they lead at home",
              before: "",
              after: `${origins.join} and ${origins.photos}`,
            },
            {
              name: "The tunnel's token",
              before: "",
              after: "Written to a file only Hearth can read, for the tunnel app; never shown",
            },
          ],
        },
      };
    });
  }

  async run(step: StepRun, service: Service): Promise<StepOutcome> {
    const p = step.params ?? {};
    let out: StepOutcome;
    try {
      out =
        p.op === "vault-tunnel-down"
          ? await this.down(service)
          : await this.use(service, "set up Shared Vault's outside access", "change", (key) =>
              this.up(key, p),
            );
    } catch (error) {
      if (!(error instanceof CloudflareError)) throw error;
      out = { ok: false, result: error.message };
    }
    await recordAudit(this.handle.db, {
      actor: step.requestedBy,
      action: `${step.change?.summary ?? String(p.op)} on ${service.name}`,
      target: `service:${service.id}`,
      detail: {
        op: p.op,
        ok: out.ok,
        joinHost: p.joinHost ?? null,
        photosHost: p.photosHost ?? null,
      },
    });
    return out;
  }

  /** Turning it on is undone by turning it off; turning it off is not undone. */
  async undo(step: StepRun, service: Service): Promise<StepOutcome | undefined> {
    if (step.params?.op !== "vault-tunnel-up") return undefined;
    return this.down(service);
  }

  private async up(key: string, p: StepParams): Promise<StepOutcome> {
    const vault = this.vault();
    const f = this.fetchImpl;
    const zoneName = clean(p.zone);
    const joinHost = clean(p.joinHost);
    const photosHost = clean(p.photosHost);
    const zone: RawZone | undefined = (await listZones(f, key)).find(
      (z) => z.name.toLowerCase() === zoneName,
    );
    const account = zone?.account?.id;
    if (!zone || !account)
      return { ok: false, stale: true, result: `${zoneName} isn't reachable with this token now.` };
    const origins = await vault.origins();
    const before = await vault.current();

    let tunnel = (await listTunnels(f, key, account)).find((t) => t.name === VAULT_TUNNEL);
    tunnel ??= await cf<{ id: string; name: string }>(
      f,
      key,
      "POST",
      `/accounts/${account}/cfd_tunnel`,
      {
        name: VAULT_TUNNEL,
        config_src: "cloudflare",
      },
    );
    const tunnelId = tunnel.id;
    // Every record leading to the tunnel is Hearth's to remove, made now or by an earlier try.
    const ours = new Set(before?.tunnelId === tunnelId ? before.records : []);
    // Kept before any way out once something exists on Cloudflare, so turning it off can always
    // remove it. Only a finished, confirmed setup turns invite links on.
    const remember = (partial: boolean) =>
      vault.save({
        accountId: account,
        zoneId: zone.id,
        zone: zone.name,
        tunnelId,
        joinHost,
        photosHost,
        records: [...ours],
        at: (vault.now?.() ?? new Date()).toISOString(),
        ...(partial ? { partial: true } : {}),
      });
    await remember(true);
    try {
      const ingress: IngressRule[] = [
        { hostname: joinHost, service: origins.join },
        { hostname: photosHost, service: origins.photos },
        { service: "http_status:404" },
      ];
      await cf(f, key, "PUT", `/accounts/${account}/cfd_tunnel/${tunnelId}/configurations`, {
        config: { ingress },
      });

      for (const name of [joinHost, photosHost]) {
        const found = await this.records(key, zone.id, name);
        const leads = found.find((r) => r.content === target(tunnelId));
        if (leads) {
          ours.add(leads.id);
          continue;
        }
        if (found.length) {
          await remember(true);
          return {
            ok: false,
            stale: true,
            result: `${name} was taken on Cloudflare since the plan was made; nothing was replaced. Turn outside access off to remove what was made.`,
          };
        }
        const r = await cf<RawRecord>(f, key, "POST", `/zones/${zone.id}/dns_records`, {
          type: "CNAME",
          name,
          content: target(tunnelId),
          proxied: true,
          comment: "Hearth Shared Vault",
        });
        ours.add(r.id);
        await remember(true);
      }

      const token = await cf<string>(
        f,
        key,
        "GET",
        `/accounts/${account}/cfd_tunnel/${tunnelId}/token`,
      );
      if (typeof token !== "string" || !token) {
        await remember(true);
        return { ok: false, result: "Cloudflare didn't hand over the tunnel's token." };
      }
      await vault.writeToken(token);
      await remember(true);
    } catch (error) {
      await remember(true);
      throw error;
    }

    // Read back: the tunnel's addresses lead where planned, and both names point at it.
    const routes = await tunnelRoutes(f, key, account, tunnel.id);
    const routed =
      routes.some((r) => r.hostname === joinHost && r.service === origins.join) &&
      routes.some((r) => r.hostname === photosHost && r.service === origins.photos) &&
      routes.at(-1)?.service === "http_status:404";
    let named = true;
    for (const name of [joinHost, photosHost])
      named &&= (await this.records(key, zone.id, name)).some(
        (r) => r.content === target(tunnel.id),
      );
    if (!routed || !named)
      return {
        ok: false,
        result:
          "Cloudflare doesn't show the tunnel's addresses as planned. Nothing else was changed.",
      };
    await remember(false);
    return {
      ok: true,
      verified: true,
      result: `Cloudflare confirms it: https://${joinHost} leads to the invite page and https://${photosHost} to Immich; anything else is not found. The tunnel app starts next.`,
    };
  }

  private async down(service: Service): Promise<StepOutcome> {
    const vault = this.vault();
    const now = await vault.current();
    if (!now) return { ok: true, result: "Shared Vault had no outside access." };
    return this.use(service, "turn off Shared Vault's outside access", "change", async (key) => {
      const f = this.fetchImpl;
      // Only the records Hearth made, and only while they still lead to its tunnel.
      for (const id of now.records) {
        const r = await cf<RawRecord>(
          f,
          key,
          "GET",
          `/zones/${now.zoneId}/dns_records/${id}`,
        ).catch(() => undefined);
        if (r?.content === target(now.tunnelId))
          await cf(f, key, "DELETE", `/zones/${now.zoneId}/dns_records/${id}`);
      }
      const base = `/accounts/${now.accountId}/cfd_tunnel/${now.tunnelId}`;
      await cf(f, key, "DELETE", `${base}/connections`).catch(() => undefined);
      await cf(f, key, "DELETE", base).catch((error: unknown) => {
        if (!/not found|1003/i.test(String(error))) throw error;
      });
      await vault.writeToken(undefined);
      const left = (await listTunnels(f, key, now.accountId)).some((t) => t.id === now.tunnelId);
      // Forgotten only once Cloudflare confirms it gone; otherwise kept, so turning off again
      // finishes the job (its addresses are already removed).
      if (left) await vault.save({ ...now, records: [], partial: true });
      else await vault.save(undefined);
      return left
        ? {
            ok: false,
            result:
              "Cloudflare still lists the tunnel. Its addresses were removed; turn outside access off again to finish.",
          }
        : {
            ok: true,
            verified: true,
            result: `Cloudflare confirms it: the tunnel and ${now.joinHost} and ${now.photosHost} are gone. Invite links stop working until outside access is set up again.`,
          };
    });
  }
}
