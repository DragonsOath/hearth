import { promises as fs } from "node:fs";
import path from "node:path";
import {
  THIS_HOST,
  VAULT_TUNNEL_IMAGE,
  VAULT_TUNNEL_PROJECT,
  type JobStepInput,
  type VaultTunnelState,
} from "@dragon-control/core";
import type { VaultTunnelHooks } from "../apps/cloudflare-control";
import type { CheckName } from "./names";

/**
 * Shared Vault's side of its tunnel: where its two addresses lead at home, what Hearth keeps
 * about the tunnel it made, and the token file the tunnel app reads. The token is written once,
 * readable only by Hearth's own user, and never put in a plan, a log or a setting.
 */

export interface VaultTunnelStore {
  get(): Promise<string | undefined>;
  set(value: string | undefined): Promise<void>;
  /** The outside addresses invite links and phones use. */
  setBases(invite: string | undefined, photos: string | undefined): Promise<void>;
}

export function tokenFileOf(dataDir: string) {
  return path.join(dataDir, "shared-vault", "tunnel.env");
}

export function vaultTunnelHooks(opts: {
  store: VaultTunnelStore;
  dataDir: string;
  joinPort: number | undefined;
  /** Immich's address at home (the one Hearth reaches it at). */
  immichOrigin: () => Promise<string | undefined>;
  /** Whether a name already answers outside Cloudflare's records (vault/names.ts). */
  checkName?: CheckName;
  now?: () => Date;
}): VaultTunnelHooks {
  const file = tokenFileOf(opts.dataDir);
  return {
    ...(opts.checkName ? { checkName: opts.checkName } : {}),
    async origins() {
      if (!opts.joinPort)
        throw new Error(
          "Shared Vault's invite page is turned off on this Hearth (DC_VAULT_JOIN_PORT).",
        );
      const photos = (await opts.immichOrigin())?.replace(/\/+$/, "");
      if (!photos)
        throw new Error("Shared Vault keeps photos in Immich. Add Immich to Hearth first.");
      return { join: `http://127.0.0.1:${opts.joinPort}`, photos };
    },
    async current() {
      const raw = await opts.store.get();
      if (!raw) return undefined;
      try {
        return JSON.parse(raw) as VaultTunnelState;
      } catch {
        return undefined;
      }
    },
    async save(state) {
      await opts.store.set(state ? JSON.stringify(state) : undefined);
      // Only a finished setup gives invite links and phones an address.
      const on = state && !state.partial;
      await opts.store.setBases(
        on ? `https://${state.joinHost}` : undefined,
        on ? `https://${state.photosHost}` : undefined,
      );
    },
    async writeToken(token) {
      if (token === undefined) {
        await fs.rm(file, { force: true });
        return;
      }
      if (/[\r\n]/.test(token)) throw new Error("Cloudflare sent a tunnel token Hearth can't use.");
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      // Written whole to a new file, then moved over the old one, so the app never reads half.
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, `TUNNEL_TOKEN=${token}\n`, { mode: 0o600 });
      await fs.rename(tmp, file);
    },
    ...(opts.now ? { now: opts.now } : {}),
  };
}

/**
 * The tunnel app: cloudflared on the host's network (it reaches the invite page on loopback and
 * Immich at its address at home), reading the token from Hearth's file. Nothing else on it.
 */
export function tunnelAppCompose(tokenFile: string): string {
  return `# Shared Vault's tunnel (made by Hearth): reaches the invite page and Immich, nothing else.
services:
  cloudflared:
    image: ${VAULT_TUNNEL_IMAGE}
    container_name: ${VAULT_TUNNEL_PROJECT}
    restart: unless-stopped
    network_mode: host
    command: ["tunnel", "--no-autoupdate", "run"]
    env_file:
      - path: ${JSON.stringify(tokenFile)}
        required: false
    security_opt:
      - no-new-privileges:true
`;
}

/** The two steps that set outside access up: the tunnel on Cloudflare, then its app at home. */
export function outsideUpSteps(p: {
  cloudflareId: string;
  zone: string;
  joinHost?: string;
  photosHost?: string;
  /** Names the owner chose to use after a warning that something answers there. */
  inUseOk?: string;
  tokenFile: string;
}): JobStepInput[] {
  return [
    {
      kind: "app-cloudflare-control",
      serviceId: p.cloudflareId,
      params: {
        op: "vault-tunnel-up",
        zone: p.zone,
        ...(p.joinHost ? { joinHost: p.joinHost } : {}),
        ...(p.photosHost ? { photosHost: p.photosHost } : {}),
        ...(p.inUseOk ? { inUseOk: p.inUseOk } : {}),
      },
    },
    {
      kind: "compose-install",
      serviceId: THIS_HOST,
      params: { project: VAULT_TUNNEL_PROJECT, compose: tunnelAppCompose(p.tokenFile) },
    },
  ];
}

/** Turning it off: the app at home first, then the tunnel on Cloudflare. */
export function outsideDownSteps(cloudflareId: string): JobStepInput[] {
  return [
    {
      kind: "compose-remove",
      serviceId: THIS_HOST,
      params: { project: VAULT_TUNNEL_PROJECT, removeFiles: true },
    },
    {
      kind: "app-cloudflare-control",
      serviceId: cloudflareId,
      params: { op: "vault-tunnel-down" },
    },
  ];
}
