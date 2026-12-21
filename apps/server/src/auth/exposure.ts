import { isPrivateAddress, normalize } from "./network";

/**
 * Whether Hearth has been reached straight from the internet: a connection from a public address
 * with no proxy in between (security checklist F10). A forgotten router port or UPnP rule would
 * otherwise go unnoticed; Hearth tells the owner instead (findings/analyzers/exposure.ts). Only the
 * time and the port are kept, in memory: never the visitor's address.
 */
export interface DirectReach {
  first: number;
  last: number;
  count: number;
  port?: number;
}

let reached: DirectReach | undefined;

export function noteDirectReach(
  peer: string | undefined,
  headers: { "x-forwarded-for"?: unknown; "cf-connecting-ip"?: unknown; host?: unknown },
  now = Date.now(),
): void {
  const ip = normalize(peer);
  // A proxy or tunnel in between is the owner's choice; this is only for no proxy at all.
  if (!ip || isPrivateAddress(ip)) return;
  if (headers["x-forwarded-for"] !== undefined || headers["cf-connecting-ip"] !== undefined) return;
  const host = typeof headers.host === "string" ? headers.host : "";
  const port = /:(\d+)$/.exec(host.trim())?.[1];
  reached = {
    first: reached?.first ?? now,
    last: now,
    count: (reached?.count ?? 0) + 1,
    ...(port ? { port: Number(port) } : reached?.port ? { port: reached.port } : {}),
  };
}

export function directReach(): DirectReach | undefined {
  return reached;
}

export function forgetDirectReach(): void {
  reached = undefined;
}
