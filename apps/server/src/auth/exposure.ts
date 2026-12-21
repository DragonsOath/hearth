import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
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
  headers: { host?: unknown },
  now = Date.now(),
): void {
  const ip = normalize(peer);
  // The connection itself is what counts: a proxy or tunnel the owner runs connects from home or
  // this machine. A public address connecting straight in is noted even if it sends forwarding
  // headers (anyone can write those).
  if (!ip || isPrivateAddress(ip) || onThisNetwork(ip)) return;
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

/** The first 64 bits of an IPv6 address, expanded ("2a02:8070:0:1"), for the same-network test. */
function prefix64(ip: string): string | undefined {
  if (isIP(ip) !== 6) return undefined;
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const full = [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return full
    .slice(0, 4)
    .map((g) => String(parseInt(g || "0", 16)))
    .join(":");
}

/**
 * Home devices on IPv6 usually connect from global addresses on the same network as this
 * machine: an address in one of this machine's own /64 networks is a neighbour, not the internet.
 */
export function onThisNetwork(
  ip: string,
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces(),
): boolean {
  const mine = prefix64(ip);
  if (!mine) return false;
  return Object.values(interfaces)
    .flat()
    .some((a) => a?.family === "IPv6" && !a.internal && prefix64(a.address) === mine);
}
