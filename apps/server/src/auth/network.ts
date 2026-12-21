import { isIP } from "node:net";
import { hostname } from "node:os";

/**
 * Where a request really comes from, whatever reverse proxy sits in front of Hearth (Caddy,
 * Nginx Proxy Manager, Traefik, a Cloudflare tunnel...). It fails closed: a request counts as
 * from the internet unless every address it passed through is a home-network, Tailscale or
 * loopback address.
 */

/** Home network, Tailscale, loopback and link-local addresses (IPv4, IPv6, IPv4-in-IPv6). */
export function isPrivateAddress(raw: string | undefined): boolean {
  const ip = normalize(raw);
  if (!ip) return false;
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      // Tailscale (and carrier-grade NAT) addresses: 100.64.0.0/10.
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (isIP(ip) === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::1") return true;
    const first = parseInt(lower.split(":")[0] || "0", 16);
    // fc00::/7 unique local (Tailscale's fd7a:115c:a1e0::/48 too), fe80::/10 link-local.
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  }
  return false;
}

/** "::ffff:192.168.1.5" -> "192.168.1.5"; "[::1]:443" and "1.2.3.4:80" lose the port. */
export function normalize(raw: string | undefined): string | undefined {
  let ip = raw?.trim().replace(/^"|"$/g, "");
  if (!ip) return undefined;
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(ip);
  if (bracketed) ip = bracketed[1]!;
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) ip = ip.split(":")[0]!;
  if (ip.toLowerCase().startsWith("::ffff:") && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  return isIP(ip) ? ip : undefined;
}

export interface Hops {
  /** The address that connected to Hearth (a proxy, or the client itself). */
  peer: string | undefined;
  /** X-Forwarded-For, as sent. */
  forwardedFor?: string | string[];
  /** Set by Cloudflare (tunnel or proxy): the request came over the internet. */
  cloudflare?: boolean;
  /** The owner's own proxy can still say so outright (x-dc-public: 1). */
  markedPublic?: boolean;
  /** The Host header: a public web address with no proxy information is the internet (F8). */
  host?: string;
}

/**
 * The owner's own network facts (Settings > Security; security checklist F8), kept in memory so
 * every request is judged without a database read:
 * - homeNames: web addresses that point straight at Hearth on the home network, with no proxy;
 * - proxyAddresses: where the owner's proxy or tunnel connects from. A request from one of these
 *   with no forwarding information is from the internet.
 */
let rules: { homeNames: Set<string>; proxies: Set<string> } = {
  homeNames: new Set(),
  proxies: new Set(),
};

export function setNetworkRules(r: { homeNames?: string[]; proxyAddresses?: string[] }): void {
  rules = {
    homeNames: new Set((r.homeNames ?? []).map((n) => hostName(n)).filter(Boolean)),
    proxies: new Set(
      (r.proxyAddresses ?? []).map((a) => normalize(a)).filter((a): a is string => Boolean(a)),
    ),
  };
}

const LOCAL_SUFFIX = /\.(local|lan|home|home\.arpa|internal|localdomain|localhost|ts\.net)$/;

/**
 * A web address on the public internet's naming, as opposed to an address, a single-label name
 * (hearth), a home-network suffix, Tailscale, this machine's own names, DC_ALLOWED_HOSTS or a
 * name the owner said reaches Hearth at home.
 */
export function publicName(
  header: string | undefined,
  extra: readonly string[] = (process.env.DC_ALLOWED_HOSTS ?? "").split(","),
  machine?: string,
): string | undefined {
  const name = hostName(header);
  if (!name || isIP(name) || !name.includes(".") || name === "localhost") return undefined;
  if (LOCAL_SUFFIX.test(name) || ownNames(machine).includes(name)) return undefined;
  if (rules.homeNames.has(name)) return undefined;
  if (extra.map((e) => e.trim().toLowerCase()).includes(name)) return undefined;
  return name;
}

const forwarded = (h: Hops) =>
  (Array.isArray(h.forwardedFor) ? h.forwardedFor.join(",") : (h.forwardedFor ?? "")).trim() !== "";

/**
 * Why a request counts as from the internet, or undefined when it is at home. "public-name": it
 * came from a home address but named a public web address with no proxy information, which is
 * what a proxy or tunnel that hides the visitor looks like (F8).
 */
export function internetReason(
  h: Hops,
): "marked" | "address" | "proxy" | "public-name" | undefined {
  if (h.markedPublic || h.cloudflare) return "marked";
  const peer = normalize(h.peer);
  if (peer && rules.proxies.has(peer) && !forwarded(h)) return "proxy";
  const ip = clientAddress(h);
  if (!ip || !isPrivateAddress(ip)) return "address";
  if (!forwarded(h) && publicName(h.host)) return "public-name";
  return undefined;
}

/**
 * The client's address. Proxies append the address they saw to X-Forwarded-For, so it is read
 * from the right: the first address that isn't a home or Tailscale one is the real client (an
 * address a client wrote there itself sits further left and is never believed). When every hop
 * is private, the client is the left-most one.
 */
export function clientAddress(h: Hops): string | undefined {
  const peer = normalize(h.peer);
  if (peer && !isPrivateAddress(peer)) return peer;
  const list = (Array.isArray(h.forwardedFor) ? h.forwardedFor.join(",") : (h.forwardedFor ?? ""))
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  for (let i = list.length - 1; i >= 0; i--) {
    const ip = normalize(list[i]);
    if (!ip || !isPrivateAddress(ip)) return ip ?? list[i];
  }
  return normalize(list[0]) ?? peer;
}

/** Whether a request came from the internet: anything not provably at home or on Tailscale. */
export function fromInternet(h: Hops): boolean {
  return internetReason(h) !== undefined;
}

/** "Host: name:port" -> "name" (lower case); "[::1]:80" -> "::1". */
export function hostName(header: string | undefined): string {
  const h = (header ?? "").trim().toLowerCase();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(h);
  if (bracketed) return bracketed[1]!;
  return isIP(h) === 6 ? h : h.replace(/:\d+$/, "");
}

/** This machine's own names, as a browser at home may write them. */
export function ownNames(machine = hostname()): string[] {
  const base = machine.toLowerCase().split(".")[0]!;
  return [
    machine.toLowerCase(),
    ...["", ".local", ".lan", ".home.arpa", ".internal", ".localdomain"].map((s) => base + s),
  ];
}

/**
 * Whether a Host header names this Hearth (against DNS rebinding: a page on someone's domain that
 * resolves to Hearth's address). Addresses, localhost, this machine's names, Tailscale names, the
 * names in DC_ALLOWED_HOSTS, and names the owner has been signed in on are; anything else is not.
 */
export function trustedHost(
  header: string | undefined,
  learned: ReadonlySet<string>,
  extra: readonly string[] = (process.env.DC_ALLOWED_HOSTS ?? "").split(","),
  machine?: string,
): boolean {
  const name = hostName(header);
  if (!name) return false;
  if (isIP(name)) return true;
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  if (name.endsWith(".ts.net")) return true;
  if (ownNames(machine).includes(name)) return true;
  if (
    extra
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
      .includes(name)
  )
    return true;
  return learned.has(name);
}
