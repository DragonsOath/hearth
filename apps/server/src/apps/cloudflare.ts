import type {
  AppIssue,
  AppReport,
  CloudflareDashboard,
  CloudflareTunnel,
} from "@dragon-control/core";
import { redactLine } from "../actions/redact";
import { AppKeyError, AppUnreachableError, joinUrl, TIMEOUT_MS, worst, type Fetch } from "./http";

/**
 * Cloudflare, through its own API (api.cloudflare.com, v4) with an API token from the vault.
 * Cloudflare keeps domains and tunnels in its own service, so, like Tailscale, the address is
 * fixed: the vault entry names https://api.cloudflare.com and the broker sends the token nowhere
 * else. Hearth reads domains and tunnels; it never reads or passes on a tunnel's token except to
 * hand it to the tunnel's own connector (cloudflare-control.ts).
 *
 * The calls and fields follow Cloudflare's API reference (cfd_tunnel, configurations,
 * dns_records). This reader has been tested against a stand-in only.
 */

export const CLOUDFLARE_API = "https://api.cloudflare.com";
/** The tunnel Hearth makes for Shared Vault (one per Cloudflare account). */
export const VAULT_TUNNEL = "hearth-shared-vault";

export class CloudflareError extends Error {}

interface Envelope<T> {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: T;
}

export async function cf<T>(
  fetchImpl: Fetch,
  key: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  let res: Awaited<ReturnType<Fetch>>;
  try {
    res = await fetchImpl(joinUrl(CLOUDFLARE_API, `/client/v4${path}`), {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS * 2),
    });
  } catch (error) {
    throw new AppUnreachableError(
      `Cloudflare's API did not answer: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const text = (await res.text?.().catch(() => "")) ?? "";
  const data = (text ? JSON.parse(text) : {}) as Envelope<T>;
  if (res.status === 401)
    throw new AppKeyError(
      "Cloudflare refused the API token. Make a new one in Cloudflare: My Profile, API Tokens.",
    );
  if (res.status === 403)
    throw new AppKeyError(
      "Cloudflare says this token may not do that. It needs Cloudflare Tunnel: Edit, DNS: Edit and Zone: Read for your domain.",
    );
  if (!res.ok || data.success === false) {
    const said = data.errors?.[0]?.message;
    throw new CloudflareError(
      `Cloudflare refused ${method} ${path.split("?")[0]}: ${redactLine(said ?? `answer ${res.status}`)}.`,
    );
  }
  return data.result as T;
}

export interface RawZone {
  id: string;
  name: string;
  status?: string;
  account?: { id?: string; name?: string };
}
export interface RawTunnel {
  id: string;
  name: string;
  status?: string;
  created_at?: string;
  deleted_at?: string | null;
  connections?: unknown[];
}
export interface IngressRule {
  hostname?: string;
  service: string;
  path?: string;
}

export const listZones = (f: Fetch, key: string) =>
  cf<RawZone[]>(f, key, "GET", "/zones?per_page=50").then((r) => r ?? []);

/** The accounts the token reaches, from its domains (a token for one domain reaches its account). */
export const accountsOf = (zones: RawZone[]) => [
  ...new Set(zones.map((z) => z.account?.id).filter((x): x is string => Boolean(x))),
];

export const listTunnels = (f: Fetch, key: string, account: string) =>
  cf<RawTunnel[]>(
    f,
    key,
    "GET",
    `/accounts/${account}/cfd_tunnel?is_deleted=false&per_page=100`,
  ).then((r) => (r ?? []).filter((t) => !t.deleted_at));

export async function tunnelRoutes(
  f: Fetch,
  key: string,
  account: string,
  tunnel: string,
): Promise<IngressRule[]> {
  const r = await cf<{ config?: { ingress?: IngressRule[] } | null }>(
    f,
    key,
    "GET",
    `/accounts/${account}/cfd_tunnel/${tunnel}/configurations`,
  ).catch(() => undefined);
  return r?.config?.ingress ?? [];
}

const STATUSES = new Set(["healthy", "degraded", "down", "inactive"]);

export async function cloudflareDashboard(f: Fetch, key: string): Promise<CloudflareDashboard> {
  const [zones, verify] = await Promise.all([
    listZones(f, key),
    cf<{ expires_on?: string }>(f, key, "GET", "/user/tokens/verify").catch(() => undefined),
  ]);
  const tunnels: CloudflareTunnel[] = [];
  for (const account of accountsOf(zones)) {
    for (const t of await listTunnels(f, key, account).catch(() => [] as RawTunnel[])) {
      const routes = (await tunnelRoutes(f, key, account, t.id))
        .filter((r) => r.hostname)
        .map((r) => ({ hostname: r.hostname!, service: r.service }));
      tunnels.push({
        id: t.id,
        name: t.name,
        status: (STATUSES.has(t.status ?? "")
          ? t.status
          : "inactive") as CloudflareTunnel["status"],
        connections: t.connections?.length ?? 0,
        routes,
        ...(t.name === VAULT_TUNNEL ? { vault: true } : {}),
        ...(t.created_at ? { createdAt: t.created_at } : {}),
      });
    }
  }
  return {
    app: "cloudflare",
    zones: zones.map((z) => ({ id: z.id, name: z.name, status: z.status ?? "active" })),
    tunnels: tunnels.sort(
      (a, b) => Number(Boolean(b.vault)) - Number(Boolean(a.vault)) || a.name.localeCompare(b.name),
    ),
    ...(verify?.expires_on ? { tokenExpires: verify.expires_on } : {}),
  };
}

const DAY = 86_400_000;

export async function readCloudflare(
  key: string,
  fetchImpl: Fetch,
): Promise<Omit<AppReport, "serviceId" | "checkedAt">> {
  const d = await cloudflareDashboard(fetchImpl, key);
  const issues: AppIssue[] = [];
  const vault = d.tunnels.find((t) => t.vault);
  if (vault && vault.status === "down")
    issues.push({
      level: "error",
      key: "vault-tunnel-down",
      text: "Shared Vault's tunnel is down: invite links and phones outside your home can't reach it. Check the hearth-vault-tunnel container is running.",
    });
  for (const t of d.tunnels.filter((x) => !x.vault && x.status === "down"))
    issues.push({ level: "warning", key: `down:${t.id}`, text: `The tunnel ${t.name} is down.` });
  if (d.tokenExpires) {
    const days = Math.floor((Date.parse(d.tokenExpires) - Date.now()) / DAY);
    if (days < 14)
      issues.push({
        level: days < 0 ? "error" : "warning",
        key: "token-expiry",
        text:
          days < 0
            ? "Hearth's Cloudflare API token has expired. Make a new one and replace it in the vault."
            : `Hearth's Cloudflare API token stops working in ${days} days.`,
      });
  }
  if (!d.zones.length)
    issues.push({
      level: "warning",
      key: "no-zones",
      text: "This token reaches no domains. Give it Zone: Read for the domain Shared Vault should use.",
    });
  return {
    app: "cloudflare",
    status: worst(issues),
    issues,
    facts: [
      { label: "Domains", value: String(d.zones.length) },
      {
        label: "Tunnels up",
        value: `${d.tunnels.filter((t) => t.status === "healthy" || t.status === "degraded").length} of ${d.tunnels.length}`,
      },
    ],
  };
}
