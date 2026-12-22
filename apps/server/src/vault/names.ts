import { randomBytes } from "node:crypto";
import { promises as dns } from "node:dns";
import type { VaultNameCheck } from "@dragon-control/core";

/**
 * Is an address the owner chose for Shared Vault already in use? Cloudflare's own records are
 * checked when the plan is made (cloudflare-control.ts), but a wildcard (*.example.com to the home
 * address) gives every name an answer without a record of its own: 12-21, photos.<domain> was a
 * live site at home through a wildcard, and the tunnel's record silently took it over. So each
 * name is also looked up over public DNS (not the home's own DNS, which can answer differently),
 * and asked over HTTPS what answers there.
 */
export interface NameDeps {
  /** The name's public addresses ([] when it has none). Throws when DNS can't be asked. */
  resolve(host: string): Promise<string[]>;
  /** What answers at https://host/ (a page title, a server name), or undefined for nothing. */
  probe(host: string): Promise<string | undefined>;
  /** A name nobody would use, to tell whether the domain has a wildcard. */
  random?: () => string;
}

export type CheckName = (host: string, zone: string) => Promise<VaultNameCheck>;

export function nameChecker(deps: NameDeps): CheckName {
  const random = deps.random ?? (() => `hearth-check-${randomBytes(5).toString("hex")}`);
  return async (host, zone) => {
    try {
      const addresses = await deps.resolve(host);
      if (!addresses.length) return { host, state: "free" };
      const wildcard = (await deps.resolve(`${random()}.${zone}`)).length > 0;
      const what = await deps.probe(host).catch(() => undefined);
      if (what) return { host, state: "in-use", what };
      // A name of its own (not the wildcard) is someone's, whether or not it answers from here.
      return wildcard ? { host, state: "wildcard", zone } : { host, state: "in-use" };
    } catch {
      return { host, state: "unknown" };
    }
  };
}

/** Names to suggest, in order: the first pair that nothing uses. */
const PAIRS: readonly (readonly [string, string])[] = [
  ["vault", "vault-photos"],
  ["join", "photos"],
  ["family", "family-photos"],
  ["share", "share-photos"],
];

export async function suggestNames(
  zone: string,
  check: CheckName,
): Promise<{ join: VaultNameCheck; photos: VaultNameCheck }> {
  const tried: { join: VaultNameCheck; photos: VaultNameCheck }[] = [];
  for (const [j, p] of PAIRS) {
    const [join, photos] = await Promise.all([
      check(`${j}.${zone}`, zone),
      check(`${p}.${zone}`, zone),
    ]);
    if (join.state === "free" && photos.state === "free") return { join, photos };
    tried.push({ join, photos });
  }
  // A wildcard gives every name an answer: then the first pair where nothing answered.
  return (
    tried.find((x) => x.join.state === "wildcard" && x.photos.state === "wildcard") ?? tried[0]!
  );
}

/** What answers at https://host/, in a few plain words (never the page itself). */
async function probeHttps(host: string): Promise<string | undefined> {
  let r: Response;
  try {
    r = await fetch(`https://${host}/`, {
      redirect: "manual",
      headers: { "User-Agent": "Hearth Shared Vault address check" },
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    return undefined; // nothing answered (or no certificate for this name): nothing is using it
  }
  const reader = r.body?.getReader();
  let text = "";
  if (reader) {
    const decoder = new TextDecoder();
    while (text.length < 65_536) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (done || !value) break;
      text += decoder.decode(value, { stream: true });
    }
    void reader.cancel().catch(() => undefined);
  }
  return describeAnswer(r.status, r.headers.get("server"), text);
}

/** A page title or server name, short and plain, for the setup form. */
export function describeAnswer(status: number, server: string | null, html: string): string {
  const title = /<title[^>]*>([^<]{1,200})<\/title>/i
    .exec(html)?.[1]
    ?.replace(/&amp;/g, "&")
    .replace(/[^\p{L}\p{N} .,:'&()-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  if (title) return `a page called "${title}"`;
  const name = server?.replace(/[^\w ./-]/g, "").slice(0, 40);
  return name ? `a web server (${name})` : `a web server (it answered ${status})`;
}

/** Public DNS, never the home's own resolver (it can answer differently, for the home only). */
export function publicDns(): NameDeps {
  const resolver = new dns.Resolver({ timeout: 3_000, tries: 2 });
  resolver.setServers(["1.1.1.1", "8.8.8.8"]);
  const none = (e: unknown) => {
    const code = (e as { code?: string }).code;
    if (code === "ENOTFOUND" || code === "ENODATA") return [] as string[];
    throw e;
  };
  return {
    resolve: async (host) => {
      const [v4, v6] = await Promise.all([
        resolver.resolve4(host).catch(none),
        resolver.resolve6(host).catch(none),
      ]);
      return [...v4, ...v6];
    },
    probe: probeHttps,
  };
}
