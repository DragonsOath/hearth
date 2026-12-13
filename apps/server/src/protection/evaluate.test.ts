import { describe, expect, it } from "vitest";
import { evaluate, interfaces, judgeIptables, parseSections, type EvaluateInput } from "./evaluate";
import { GLUETUN_WG, RESOLV_GLUETUN } from "./fixtures";

const HOME = { v4: "203.0.113.5" };

const input = (over: Partial<EvaluateInput> & { out?: string } = {}): EvaluateInput => ({
  networkMode: over.networkMode ?? "container:6aaa1cc4df5f",
  sections: over.sections ?? parseSections(over.out ?? GLUETUN_WG),
  resolvConf: "resolvConf" in over ? over.resolvConf : RESOLV_GLUETUN,
  home: over.home ?? HOME,
});
const swap = (section: string, body: string, out = GLUETUN_WG) =>
  out.replace(new RegExp(`==${section}\\n[\\s\\S]*?(?===)`), `==${section}\n${body}\n`);

describe("torrent protection: judging a torrent app's network from the inside (12-10)", () => {
  it("a real Gluetun (WireGuard) in front of qBittorrent is protected", () => {
    const e = evaluate(input());
    expect(e.state).toBe("protected");
    expect(e.exit).toEqual({ v4: "198.51.100.7" });
    expect(Object.fromEntries(e.checks.map((c) => [c.id, c.result]))).toEqual({
      network: "pass",
      firewall: "pass",
      route: "pass",
      exit: "pass",
      ipv6: "pass",
      dns: "pass",
    });
    expect(interfaces(input().sections.LINK!).map((i) => [i.name, i.tunnel])).toEqual([
      ["lo", false],
      ["eth0", false],
      ["tun0", true],
    ]);
  });

  it("the VPN down while the firewall holds: disconnected (nothing leaks), not protected", () => {
    // While Gluetun reconnects, its tunnel table empties and routes fall back to eth0.
    let out = swap("EXIT4", "");
    out = swap("GET4", "1.1.1.1 via 172.27.0.1 dev eth0 src 172.27.0.2", out);
    const e = evaluate(input({ out }));
    expect(e.state).toBe("disconnected");
    expect(e.checks.find((c) => c.id === "route")!.detail).toMatch(
      /firewall only lets VPN traffic out/,
    );
  });

  it("the internet seeing this computer's own address is a leak, whatever else looks right", () => {
    const e = evaluate(input({ out: swap("EXIT4", HOME.v4) }));
    expect(e.state).toBe("unprotected");
    expect(e.reason).toMatch(/this computer's own address/);
  });

  it("a firewall rule that lets traffic out around the tunnel is caught", () => {
    const leaky = GLUETUN_WG.replace(
      "-A OUTPUT -o tun0 -j ACCEPT\nCOMMIT",
      "-A OUTPUT -o tun0 -j ACCEPT\n-A OUTPUT -o eth0 -j ACCEPT\nCOMMIT",
    );
    const e = evaluate(input({ out: leaky }));
    expect(e.state).toBe("unprotected");
    expect(e.reason).toMatch(/-o eth0 -j ACCEPT.*doesn't go through the VPN/);
    // A public range (not one server) is a way out too.
    const range = GLUETUN_WG.replace("203.0.113.82/32", "203.0.113.0/24");
    expect(evaluate(input({ out: range })).state).toBe("unprotected");
  });

  it("a firewall that accepts by default is no kill switch", () => {
    const open = GLUETUN_WG.replace(
      /(\*filter\n:INPUT DROP \[[^\]]*\]\n:FORWARD DROP \[0:0\]\n):OUTPUT DROP/,
      "$1:OUTPUT ACCEPT",
    );
    const e = evaluate(input({ out: open }));
    expect(e.state).toBe("unprotected");
    expect(e.checks.find((c) => c.id === "firewall")!.result).toBe("fail");
  });

  it("DNS through Docker's resolver (127.0.0.11) or the home router is a leak", () => {
    const docker = evaluate(input({ resolvConf: "nameserver 127.0.0.11\n" }));
    expect(docker.state).toBe("unprotected");
    expect(docker.reason).toMatch(/Docker's DNS/);
    const lan = evaluate(
      input({
        out: swap("DNS", "ns 192.168.1.1\n192.168.1.1 via 172.27.0.1 dev eth0 src 172.27.0.2"),
        resolvConf: "nameserver 192.168.1.1\n",
      }),
    );
    expect(lan.state).toBe("unprotected");
    expect(lan.reason).toMatch(/asks 192.168.1.1/);
    // A VPN's own DNS, reached through the tunnel, is fine.
    const vpnDns = evaluate(
      input({
        out: swap("DNS", "ns 10.2.0.1\n10.2.0.1 dev tun0 table 51820 src 10.2.0.2"),
        resolvConf: "nameserver 10.2.0.1\n",
      }),
    );
    expect(vpnDns.state).toBe("protected");
    // Unreadable DNS settings: can't confirm, so not authorized.
    expect(evaluate(input({ resolvConf: undefined })).state).toBe("unknown");
  });

  it("IPv6 that can get out with no firewall holding it is caught", () => {
    let out = swap("IP6T", "");
    out = swap("GET6", "2606:4700:4700::1111 from :: via fe80::1 dev eth0 src 2001:db8::5", out);
    out = swap(
      "ADDR",
      "1: lo    inet 127.0.0.1/8 scope host lo\n2: eth0    inet6 2001:db8::5/64 scope global",
      out,
    );
    const e = evaluate(input({ out }));
    expect(e.state).toBe("unprotected");
    expect(e.checks.find((c) => c.id === "ipv6")!.result).toBe("fail");
    // IPv6 out as this computer's own address is a leak even with rules in place.
    const own = evaluate(
      input({ out: swap("EXIT6", "2001:db8::5"), home: { ...HOME, v6: "2001:db8::5" } }),
    );
    expect(own.state).toBe("unprotected");
  });

  it("a torrent app with no VPN at all needs one; on the machine's own network it is unprotected", () => {
    const plain = `==LINK
1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN \\    link/loopback 00:00:00:00:00:00
2: eth0@if9: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP \\    link/ether 02:42:ac:11:00:02 \\    veth
==ADDR
2: eth0    inet 172.18.0.5/16 scope global eth0
==GET4
1.1.1.1 via 172.18.0.1 dev eth0 src 172.18.0.5
==GET6
RTNETLINK answers: Network unreachable
==IPT
*filter
:INPUT ACCEPT [0:0]
:FORWARD ACCEPT [0:0]
:OUTPUT ACCEPT [0:0]
COMMIT
==EXIT4
${HOME.v4}
==DNS
ns 127.0.0.11
127.0.0.11 dev lo
==END
`;
    const e = evaluate(
      input({ networkMode: "hearth", out: plain, resolvConf: "nameserver 127.0.0.11\n" }),
    );
    expect(e.state).toBe("awaiting-vpn");
    expect(e.fix).toMatch(/your own VPN's WireGuard or OpenVPN file/);
    expect(e.fix).not.toMatch(/Proton|PIA|buy|purchase/i);
    expect(evaluate(input({ networkMode: "host", out: plain })).state).toBe("unprotected");
  });

  it("a torrent app whose VPN container restarted has no network at all: disconnected and safe", () => {
    const e = evaluate(
      input({
        out: swap(
          "LINK",
          "1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN \\    link/loopback 00:00:00:00:00:00",
        ),
      }),
    );
    expect(e.state).toBe("disconnected");
    expect(e.fix).toMatch(/Restart the torrent app/);
  });

  it("works the same for other providers and gateways: OpenVPN tun with legacy iptables, nftables only", () => {
    const ovpn = `==LINK
1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 \\    link/loopback 00:00:00:00:00:00
2: eth0@if12: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 \\    link/ether 02:42:ac:14:00:03 \\    veth
3: tun0: <POINTOPOINT,MULTICAST,NOARP,UP,LOWER_UP> mtu 1500 \\    link/none \\    tun type tun pi off vnet_hdr off persist off
==ADDR
3: tun0    inet 10.8.8.2/24 scope global tun0
==GET4
1.1.1.1 via 10.8.8.1 dev tun0 src 10.8.8.2
==GET6
RTNETLINK answers: Network unreachable
==IPT
==IPTL
*filter
:INPUT DROP [0:0]
:FORWARD DROP [0:0]
:OUTPUT DROP [0:0]
-A OUTPUT -o lo -j ACCEPT
-A OUTPUT -m state --state RELATED,ESTABLISHED -j ACCEPT
-A OUTPUT -d 192.0.2.44/32 -o eth0 -p udp -m udp --dport 1194 -j ACCEPT
-A OUTPUT -d 172.20.0.0/16 -o eth0 -j ACCEPT
-A OUTPUT -o tun+ -j ACCEPT
COMMIT
==IP6T
==EXIT4
198.51.100.90
==DNS
ns 10.8.8.1
10.8.8.1 dev tun0 src 10.8.8.2
==END
`;
    const e = evaluate(
      input({ networkMode: "bridge", out: ovpn, resolvConf: "nameserver 10.8.8.1\n" }),
    );
    expect(e.state).toBe("protected");
    expect(e.checks.find((c) => c.id === "network")!.detail).toMatch(
      /own network with a VPN tunnel inside/,
    );

    const nft = ovpn.replace(/==IPTL[\s\S]*?==IP6T\n/, "==IPTL\n==IP6T\n").replace(
      "==EXIT4",
      `==NFT
table inet gateway {
	chain output {
		type filter hook output priority 0; policy drop;
		oifname "lo" accept
		ct state established,related accept
		ip daddr 192.0.2.44 udp dport 1194 accept
		oifname "tun0" accept
	}
}
==EXIT4`,
    );
    expect(
      evaluate(input({ networkMode: "bridge", out: nft, resolvConf: "nameserver 10.8.8.1\n" }))
        .state,
    ).toBe("protected");
    const nftLeak = nft.replace(
      'oifname "tun0" accept',
      'oifname "tun0" accept\n\t\toifname "eth0" accept',
    );
    expect(
      evaluate(input({ networkMode: "bridge", out: nftLeak, resolvConf: "nameserver 10.8.8.1\n" }))
        .state,
    ).toBe("unprotected");
  });

  it("can't look, or can't compare: unknown, never protected", () => {
    expect(evaluate(input({ out: "probe failed\n" })).state).toBe("unknown");
    expect(evaluate(input({ home: {} })).state).toBe("unknown");
  });

  it("an unconditional DROP at the end of OUTPUT closes it like a DROP policy", () => {
    const save = `*filter
:OUTPUT ACCEPT [0:0]
-A OUTPUT -o lo -j ACCEPT
-A OUTPUT -o wg0 -j ACCEPT
-A OUTPUT -m comment --comment "kill switch" -j DROP
COMMIT`;
    expect(judgeIptables(save, [], 4).ok).toBe(true);
    expect(
      judgeIptables(save.replace(' -m comment --comment "kill switch"', " -d 10.0.0.0/8"), [], 4)
        .ok,
    ).toBe(false);
  });
});
