import type { ProtectionCheck, ProtectionState } from "@dragon-control/core";

/**
 * Judging a torrent app's protection from what a probe saw inside its own network namespace
 * (probe.ts). Pure: no Docker, no network. Nothing here knows or cares which VPN provider is in
 * use: it looks at where traffic can go, what the internet sees, DNS, IPv6, and the firewall.
 *
 * The rule, in short: the namespace must have a firewall that only lets traffic out through a
 * tunnel interface (or to the VPN server itself, the local network, or loopback), for IPv4 and
 * IPv6 alike; DNS must stay inside it; and what the internet sees must not be this computer's
 * own address. A VPN that is down while that firewall holds is "disconnected" (safe, paused); a
 * way around it is "unprotected".
 */

export type Sections = Record<string, string>;

/** Splits probe output into its "==NAME" sections. */
export function parseSections(out: string): Sections {
  const s: Sections = {};
  let cur = "";
  for (const line of out.split("\n")) {
    const m = /^==([A-Z0-9_]+)\s*$/.exec(line.trim());
    if (m) {
      cur = m[1]!;
      s[cur] = "";
      continue;
    }
    if (cur) s[cur] += `${line}\n`;
  }
  return s;
}

export interface Interface {
  name: string;
  tunnel: boolean;
}

/** Interfaces from `ip -d -o link`: a tunnel is WireGuard, tun or tap, or point-to-point. */
export function interfaces(link: string): Interface[] {
  const out: Interface[] = [];
  for (const line of link.split("\n")) {
    const m = /^\d+:\s+([^:@\s]+)(?:@[^:]+)?:\s+<([^>]*)>(.*)$/.exec(line.trim());
    if (!m) continue;
    const [, name, flags, rest] = m;
    const tunnel =
      /\swireguard\s|\stun type (tun|tap)|link\/none|link\/ppp/.test(` ${rest} `) ||
      /POINTOPOINT/.test(flags!);
    out.push({ name: name!, tunnel });
  }
  return out;
}

/** A name a tunnel interface goes by, for firewall rules that name one that is down right now. */
const TUNNEL_NAME = /^(tun|wg|tap|ppp|utun|nordlynx|proton|mullvad|vpn)[\w.+-]*$/i;

export const isTunnelName = (name: string, ifs: Interface[]) => {
  const bare = name.replace(/\+$/, "");
  const known = ifs.find((i) => i.name === bare);
  return known ? known.tunnel : TUNNEL_NAME.test(bare);
};

/* ---------- addresses ---------- */

function v4(ip: string): number[] | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if (!m) return undefined;
  const p = m.slice(1).map(Number);
  return p.every((n) => n <= 255) ? p : undefined;
}

/** Not the internet: private, loopback, link-local, carrier-grade NAT, multicast, broadcast. */
export function isLocal4(cidr: string): boolean {
  const [ip, bits = "32"] = cidr.split("/");
  const p = v4(ip!);
  if (!p) return false;
  const n = Number(bits);
  const [a, b] = p as [number, number];
  const inside = (base: number[], len: number) => {
    if (n < len) return false;
    const toInt = (q: number[]) => ((q[0]! << 24) | (q[1]! << 16) | (q[2]! << 8) | q[3]!) >>> 0;
    const mask = len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0;
    return (toInt(p) & mask) === (toInt(base) & mask);
  };
  return (
    inside([10, 0, 0, 0], 8) ||
    inside([172, 16, 0, 0], 12) ||
    inside([192, 168, 0, 0], 16) ||
    inside([127, 0, 0, 0], 8) ||
    inside([169, 254, 0, 0], 16) ||
    inside([100, 64, 0, 0], 10) ||
    inside([224, 0, 0, 0], 4) ||
    (a === 255 && b === 255)
  );
}

export function isLocal6(cidr: string): boolean {
  const [ip, bits = "128"] = cidr.toLowerCase().split("/");
  if (!ip!.includes(":")) return false;
  const n = Number(bits);
  if (ip === "::1") return true;
  if (/^fe[89ab]/.test(ip!)) return n >= 10; // link-local
  if (/^f[cd]/.test(ip!)) return n >= 7; // unique local
  if (/^ff/.test(ip!)) return n >= 8; // multicast
  return false;
}

/** One host, not a range: a VPN server's own address. */
const singleHost = (cidr: string) =>
  /\/32$/.test(cidr) || /\/128$/.test(cidr) || (!cidr.includes("/") && cidr.length > 0);

/* ---------- firewall ---------- */

export interface FirewallVerdict {
  /** A rule set that holds traffic in was found. */
  found: boolean;
  ok: boolean;
  detail: string;
}

/**
 * The filter table's OUTPUT chain (and chains it jumps to) from iptables-save: everything it
 * accepts must be loopback, a tunnel, replies to connections already made, the VPN server itself
 * (one address), or the local network; and what it doesn't accept must be dropped.
 */
export function judgeIptables(save: string, ifs: Interface[], family: 4 | 6): FirewallVerdict {
  const filter = /\*filter\n([\s\S]*?)\nCOMMIT/.exec(save)?.[1];
  if (!filter) return { found: false, ok: false, detail: "no firewall rules" };
  const policy = /^:OUTPUT (\w+)/m.exec(filter)?.[1];
  const rules = new Map<string, string[]>();
  for (const line of filter.split("\n")) {
    const m = /^-A (\S+) (.*)$/.exec(line.trim());
    if (!m) continue;
    rules.set(m[1]!, [...(rules.get(m[1]!) ?? []), m[2]!]);
  }
  const local = family === 4 ? isLocal4 : isLocal6;
  const why = (rule: string): string | undefined => {
    const out = /(?:^|\s)-o (\S+)/.exec(rule)?.[1];
    const dst = /(?:^|\s)-d (\S+)/.exec(rule)?.[1];
    const negated = /(?:^|\s)!\s+-[od]\s/.test(rule);
    if (negated) return "a negated match";
    if (out === "lo") return undefined;
    if (out && isTunnelName(out, ifs)) return undefined;
    if (/--ctstate\s+(RELATED,ESTABLISHED|ESTABLISHED,RELATED|ESTABLISHED)(\s|$)/.test(rule))
      return undefined;
    if (/--state\s+(RELATED,ESTABLISHED|ESTABLISHED,RELATED|ESTABLISHED)(\s|$)/.test(rule))
      return undefined;
    if (dst && dst.split(",").every((d) => singleHost(d) || local(d))) return undefined;
    return "it lets traffic out that doesn't go through the VPN";
  };
  // Walk OUTPUT, following jumps into user chains; a RETURN ends a chain.
  const seen = new Set<string>();
  let endsInDrop = false;
  const walk = (chain: string, top: boolean): string | undefined => {
    if (seen.has(chain)) return undefined;
    seen.add(chain);
    for (const rule of rules.get(chain) ?? []) {
      const target = /(?:^|\s)-j (\S+)/.exec(rule)?.[1];
      if (!target) continue;
      if (target === "ACCEPT") {
        const bad = why(rule);
        if (bad) return `"${rule}": ${bad}`;
      } else if (target === "DROP" || target === "REJECT") {
        // An unconditional drop in OUTPUT closes it like a DROP policy.
        const cond = rule
          .replace(/-m comment --comment ("[^"]*"|\S+)/, "")
          .replace(/-j \S+.*$/, "")
          .trim();
        if (top && !cond) endsInDrop = true;
      } else if (
        !["RETURN", "LOG", "MARK", "CONNMARK", "NFLOG"].includes(target) &&
        rules.has(target)
      ) {
        const bad = walk(target, false);
        if (bad) return bad;
      }
    }
    return undefined;
  };
  const bad = walk("OUTPUT", true);
  const closed = policy === "DROP" || policy === "REJECT" || endsInDrop;
  if (!policy && !rules.size) return { found: false, ok: false, detail: "no firewall rules" };
  if (bad) return { found: true, ok: false, detail: `The IPv${family} firewall has ${bad}.` };
  if (!closed)
    return {
      found: true,
      ok: false,
      detail: `The IPv${family} firewall lets anything out that no rule stops (its default is ${policy ?? "to accept"}).`,
    };
  return {
    found: true,
    ok: true,
    detail: `The IPv${family} firewall only lets traffic out through the VPN.`,
  };
}

/**
 * nftables, when there is no iptables view of it: every output hook chain must drop by default,
 * and each accept must be loopback, a tunnel, replies, or a single or local address.
 */
export function judgeNft(ruleset: string, ifs: Interface[], family: 4 | 6): FirewallVerdict {
  const chains = [...ruleset.matchAll(/chain\s+\S+\s*\{([\s\S]*?)\n\s*\}/g)]
    .map((m) => m[1]!)
    .filter((body) => /hook output/.test(body));
  if (!chains.length) return { found: false, ok: false, detail: "no firewall rules" };
  const local = family === 4 ? isLocal4 : isLocal6;
  for (const body of chains) {
    if (!/policy drop/.test(body))
      return {
        found: true,
        ok: false,
        detail: "The firewall's outgoing chain doesn't drop traffic by default.",
      };
    for (const line of body.split("\n").map((l) => l.trim())) {
      if (!/\baccept\b/.test(line)) continue;
      const oif = /oifname\s+"?([^"\s]+)"?/.exec(line)?.[1];
      if (oif === "lo" || (oif && isTunnelName(oif, ifs))) continue;
      if (/ct state\s+(\{\s*)?(established|related)/.test(line)) continue;
      const dst = /(ip6?) daddr\s+([^\s]+)/.exec(line);
      if (dst && (singleHost(dst[2]!) || local(dst[2]!))) continue;
      return {
        found: true,
        ok: false,
        detail: `The firewall has "${line}": it lets traffic out that doesn't go through the VPN.`,
      };
    }
  }
  return {
    found: true,
    ok: true,
    detail: `The IPv${family} firewall only lets traffic out through the VPN.`,
  };
}

/* ---------- the whole judgement ---------- */

export interface EvaluateInput {
  /** Docker's NetworkMode for the torrent app. */
  networkMode: string;
  /** The probe's sections. */
  sections: Sections;
  /** The torrent app's /etc/resolv.conf, or undefined when it couldn't be read. */
  resolvConf?: string;
  /** This computer's own internet addresses (what the internet sees without a VPN). */
  home: { v4?: string; v6?: string };
}

export interface Evaluation {
  state: Exclude<ProtectionState, "verifying">;
  reason: string;
  fix?: string;
  checks: ProtectionCheck[];
  exit: { v4?: string; v6?: string };
}

const IP4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const IP6 = /^[0-9a-f:]{2,45}$/i;

/** The address an echo service answered with (plain text, or a whoami-style RemoteAddr line). */
export function echoed(body: string | undefined): string | undefined {
  if (!body) return undefined;
  const remote = /RemoteAddr:\s*\[?([0-9a-fA-F:.]+?)\]?:\d+\s*$/m.exec(body)?.[1];
  const ip = (remote ?? body).trim().split(/\s+/)[0] ?? "";
  return IP4.test(ip) || (ip.includes(":") && IP6.test(ip)) ? ip : undefined;
}

export function nameservers(resolv: string): string[] {
  return [...resolv.matchAll(/^\s*nameserver\s+(\S+)/gm)].map((m) => m[1]!);
}

/** Which interface `ip route get` picked, or "unreachable". */
function routeDevs(get: string): string[] {
  return get
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("cache"))
    .map(
      (l) => /\bdev (\S+)/.exec(l)?.[1] ?? (/unreachable|prohibit/i.test(l) ? "unreachable" : ""),
    )
    .filter(Boolean);
}

export function evaluate(i: EvaluateInput): Evaluation {
  const checks: ProtectionCheck[] = [];
  const add = (id: ProtectionCheck["id"], result: ProtectionCheck["result"], detail: string) =>
    checks.push({ id, result, detail });
  const s = i.sections;
  const exit = { v4: echoed(s.EXIT4), v6: echoed(s.EXIT6) };
  const out = (state: Evaluation["state"], reason: string, fix?: string): Evaluation => ({
    state,
    reason,
    ...(fix ? { fix } : {}),
    checks,
    exit: dropEmpty(exit),
  });

  if (i.networkMode === "host") {
    add("network", "fail", "It uses this computer's own network directly.");
    return out(
      "unprotected",
      "It runs on this computer's own network, so its traffic goes out the normal internet connection.",
      'Run it inside a VPN container\'s network instead (in Compose: network_mode: "service:<your VPN>").',
    );
  }

  const ifs = interfaces(s.LINK ?? "");
  if (!ifs.some((x) => x.name === "lo")) {
    add("network", "unknown", "Its network couldn't be read.");
    return out(
      "unknown",
      "Hearth couldn't look inside its network to check it.",
      "Hearth checks again shortly; if this keeps happening, make sure Docker is running.",
    );
  }
  const outside = ifs.filter((x) => x.name !== "lo");
  const tunnels = ifs.filter((x) => x.tunnel);
  const shares = i.networkMode.startsWith("container:");
  if (!outside.length) {
    add("network", "pass", "It has no network at all right now, so nothing can leave.");
    return out(
      "disconnected",
      "It has no network connection at all right now (this happens when its VPN container restarts without it).",
      "Restart the torrent app so it joins its VPN container's network again.",
    );
  }
  add(
    "network",
    shares || tunnels.length ? "pass" : "fail",
    shares
      ? "It shares its VPN container's network and has none of its own."
      : tunnels.length
        ? "It has its own network with a VPN tunnel inside."
        : "It has its own network and no VPN tunnel.",
  );

  // Firewall: IPv4, then IPv6 (iptables first, legacy next, nftables last).
  const pick = (a?: string, b?: string) =>
    [a, b].find((x) => x && /\*filter/.test(x) && /:OUTPUT/.test(x)) ?? "";
  const fw4 = (() => {
    const save = pick(s.IPT, s.IPTL);
    if (save) return judgeIptables(save, ifs, 4);
    if (s.NFT?.trim()) return judgeNft(s.NFT, ifs, 4);
    return { found: false, ok: false, detail: "no firewall rules" };
  })();
  const fw6 = (() => {
    const save = pick(s.IP6T, s.IP6TL);
    if (save) return judgeIptables(save, ifs, 6);
    if (s.NFT?.trim()) return judgeNft(s.NFT, ifs, 6);
    return { found: false, ok: false, detail: "no firewall rules" };
  })();
  add(
    "firewall",
    fw4.ok ? "pass" : "fail",
    fw4.found
      ? fw4.detail
      : "There is no firewall to stop traffic if the VPN drops (no kill switch).",
  );

  // Where IPv4 goes now.
  const devs4 = routeDevs(s.GET4 ?? "");
  const viaTunnel =
    devs4.length > 0 && devs4.every((d) => d === "unreachable" || isTunnelName(d, ifs));
  // A route outside the tunnel is only a way out if the firewall lets it through: while a VPN
  // reconnects its route falls back, and the firewall is what holds traffic in.
  const via = [...new Set(devs4)].join(", ");
  add(
    "route",
    viaTunnel || (devs4.length && fw4.ok) ? "pass" : devs4.length ? "fail" : "unknown",
    viaTunnel
      ? devs4.every((d) => d === "unreachable")
        ? "There is no route to the internet right now."
        : `Internet traffic goes through ${via} (the VPN).`
      : devs4.length && fw4.ok
        ? `Internet traffic is routed to ${via} right now, but the firewall only lets VPN traffic out.`
        : devs4.length
          ? `Internet traffic goes through ${via}, not a VPN tunnel.`
          : "Where its internet traffic goes couldn't be read.",
  );

  // What the internet sees.
  if (exit.v4 && i.home.v4 && exit.v4 === i.home.v4) {
    add("exit", "fail", `The internet sees ${exit.v4}, this computer's own address.`);
  } else if (exit.v4 && i.home.v4) {
    add("exit", "pass", `The internet sees ${exit.v4}, not this computer's address.`);
  } else if (exit.v4) {
    add("exit", "unknown", "This computer's own internet address couldn't be read to compare.");
  } else {
    add("exit", "unknown", "It couldn't reach the internet to check (the VPN may be down).");
  }

  // IPv6: held in by a firewall, or there is no IPv6 route at all; never this computer's address.
  const global6 = /inet6 (?!fe80|::1)[0-9a-f:]+\/\d+ scope global/i.test(s.ADDR ?? "");
  const devs6 = routeDevs(s.GET6 ?? "");
  const route6Out = devs6.some((d) => d !== "unreachable" && !isTunnelName(d, ifs));
  const leak6 = Boolean(exit.v6 && i.home.v6 && exit.v6 === i.home.v6);
  const ipv6Ok = !leak6 && (fw6.ok || (!global6 && !route6Out && !exit.v6));
  add(
    "ipv6",
    ipv6Ok ? "pass" : "fail",
    leak6
      ? `IPv6 goes out as ${exit.v6}, this computer's own address.`
      : fw6.ok
        ? fw6.detail
        : !global6 && !route6Out && !exit.v6
          ? "It has no IPv6 route out, so IPv6 can't bypass the VPN."
          : fw6.found
            ? fw6.detail
            : "IPv6 can get out with no firewall holding it to the VPN.",
  );

  // DNS: the resolver it uses must be inside its own network (never Docker's 127.0.0.11, which
  // asks this computer's DNS) or reached through the tunnel.
  let dnsOk: boolean | undefined;
  let dnsDetail = "Its DNS settings couldn't be read.";
  if (i.resolvConf !== undefined) {
    const ns = nameservers(i.resolvConf);
    const routes = new Map<string, string>();
    for (const m of (s.DNS ?? "").matchAll(/^ns (\S+)\n(.*)$/gm))
      routes.set(m[1]!, routeDevs(m[2]!)[0] ?? "");
    const bad = ns.find((n) => {
      if (n === "127.0.0.11") return true;
      if (/^127\./.test(n) || n === "::1") return false;
      const dev = routes.get(n);
      return !dev || (dev !== "unreachable" && !isTunnelName(dev, ifs));
    });
    if (!ns.length) {
      dnsOk = false;
      dnsDetail = "It has no DNS server set.";
    } else if (bad === "127.0.0.11") {
      dnsOk = false;
      dnsDetail =
        "It asks Docker's DNS (127.0.0.11), which looks names up through this computer's normal connection.";
    } else if (bad) {
      dnsOk = false;
      dnsDetail = `It asks ${bad} for names, which isn't reached through the VPN.`;
    } else {
      dnsOk = true;
      dnsDetail = `Its DNS (${ns.join(", ")}) stays inside the VPN.`;
    }
  }
  add("dns", dnsOk === undefined ? "unknown" : dnsOk ? "pass" : "fail", dnsDetail);

  // The verdict.
  const failed = checks.filter((c) => c.result === "fail");
  if (!shares && !tunnels.length)
    return out(
      "awaiting-vpn",
      "It isn't behind a VPN: it reaches the internet over the normal connection.",
      "Put it behind a VPN: your own VPN's WireGuard or OpenVPN file works, or a VPN container you already run. Ember can set that up with you, and Hearth checks it before sending it anything.",
    );
  if (failed.length) {
    const first = failed.find((c) => c.id === "exit") ?? failed[0]!;
    return out(
      "unprotected",
      first.detail,
      first.id === "firewall"
        ? "Its VPN needs a kill switch (a firewall that blocks traffic when the VPN drops). A VPN container such as Gluetun has one built in."
        : first.id === "dns"
          ? "Its DNS has to go through the VPN. A VPN container such as Gluetun does this by itself."
          : first.id === "ipv6"
            ? "Block IPv6 for it, or make the VPN's firewall cover IPv6 too."
            : "Run it inside the VPN container's network so the VPN is its only way out.",
    );
  }
  const exitCheck = checks.find((c) => c.id === "exit")!;
  if (!exit.v4)
    return out(
      "disconnected",
      "Its VPN isn't connected right now. The firewall is holding its traffic in, so nothing leaks, and nothing downloads until the VPN is back.",
      "Check the VPN container: an expired login, a server that's down, or no internet. It reconnects on its own once that's fixed.",
    );
  if (exitCheck.result !== "pass")
    return out(
      "unknown",
      "This computer's own internet address couldn't be read, so Hearth can't confirm what the internet sees.",
      "Hearth checks again shortly.",
    );
  if (dnsOk === undefined)
    return out(
      "unknown",
      "Its DNS settings couldn't be read, so Hearth can't confirm lookups stay in the VPN.",
    );
  return out(
    "protected",
    `Verified: its only way out is the VPN (the internet sees ${exit.v4}), with a kill switch, DNS and IPv6 held in.`,
  );
}

function dropEmpty(e: { v4?: string; v6?: string }) {
  return {
    ...(e.v4 ? { v4: e.v4 } : {}),
    ...(e.v6 ? { v6: e.v6 } : {}),
  };
}
