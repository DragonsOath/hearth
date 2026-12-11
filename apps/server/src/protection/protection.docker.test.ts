import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { realRun } from "../admin/host";
import { applyCompose } from "../admin/protected";
import { RECIPES } from "../build/recipes";
import { TorrentProtection } from "./service";
import { PROBE_IMAGE } from "./probe";

/**
 * Torrent protection on real Docker networking (12-10), with no VPN account: the test builds its
 * own small internet on the machine (torrent-protection.yml, on a Linux machine with Docker and
 * the WireGuard kernel module).
 *
 *   "hearth" network (10.231.0.0/24)          "outside" network (10.232.0.0/24)
 *   gluetun ── qbittorrent (its network)       echo server on this machine at 10.232.0.1
 *   wg server 10.231.0.20 ───────────────────── wg server 10.232.0.10 (NAT out)
 *   my-gateway (not Gluetun) ── client (its network)
 *
 * The echo server answers with the address each connection came from, and logs every one, so a
 * leak is visible: through the VPN it sees the WireGuard server (10.232.0.10); anything else
 * reaching it from a torrent app's network is traffic that went around the VPN.
 *
 * Hearth's own qBittorrent recipe is used as is, with the "custom" provider (an own WireGuard
 * file), which is the provider-independent path. A second, hand-built gateway (plain WireGuard
 * and iptables, no Gluetun) stands in for a VPN gateway the owner already runs.
 */
const ON = process.env.DC_PROTECTION_DOCKER_TEST === "1";
const LAN = "hearth";
const WAN = "hp-outside";
const WG_IP = "10.231.0.20";
const WG_OUT = "10.232.0.10";
const HOST_OUT = "10.232.0.1";
const ALPINE = "alpine:3.20";

const docker = async (args: string[], ms = 120_000) => realRun("docker", args, ms);
const must = async (args: string[], ms?: number) => {
  const r = await docker(args, ms);
  if (r.code !== 0) throw new Error(`docker ${args.join(" ")}: ${r.out.slice(-600)}`);
  return r.out.trim();
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!ON)("torrent protection on real Docker networking", () => {
  let echo: Server;
  let port = 0;
  /** Every connection the echo server saw: when, and from where. */
  const seen: { at: number; from: string }[] = [];
  let dir = "";
  let file = "";
  let ipv6 = false;
  let protection: TorrentProtection;

  /** From inside a container's network: fetch, with a short timeout. Ok or not, never throws. */
  const fetchFrom = async (container: string, url: string, family: 4 | 6 = 4) =>
    docker(
      [
        "run",
        "--rm",
        "--network",
        `container:${container}`,
        PROBE_IMAGE,
        "curl",
        `-${family}`,
        "-fsS",
        "-m",
        "5",
        url,
      ],
      60_000,
    );
  const healthy = async (container: string, ms = 180_000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const h = (await docker(["inspect", "-f", "{{.State.Health.Status}}", container])).out.trim();
      if (h === "healthy") return;
      await sleep(3000);
    }
    throw new Error(
      `${container} never became healthy:\n${(await docker(["logs", "--tail", "80", container])).out}`,
    );
  };

  beforeAll(async () => {
    // The echo server: plain-text "your address", a slow stream for a transfer in progress.
    echo = createServer((req, res) => {
      const from = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
      seen.push({ at: Date.now(), from });
      if (req.url?.startsWith("/stream")) {
        res.writeHead(200);
        const chunk = Buffer.alloc(64 * 1024, 1);
        const timer = setInterval(() => res.write(chunk), 100);
        req.socket.on("close", () => clearInterval(timer));
        setTimeout(() => {
          clearInterval(timer);
          res.end();
        }, 120_000);
        return;
      }
      res.end(from);
    });
    // Both IPv4 and IPv6 ("::" takes both on Linux), so IPv6 attempts reach it too.
    await new Promise<void>((r, j) => {
      echo.once("error", j);
      echo.listen(0, "::", r);
    }).catch(() => new Promise<void>((r) => echo.listen(0, "0.0.0.0", r)));
    port = (echo.address() as { port: number }).port;

    await docker([
      "rm",
      "-f",
      "qbittorrent",
      "gluetun",
      "hp-wg",
      "hp-gw",
      "hp-gw-client",
      "hp-plain",
      "hp-hostnet",
    ]);
    await docker(["network", "rm", LAN, WAN]);
    // IPv6 on the torrent apps' network when this Docker can, so IPv6 leaks can be tried for real.
    const v6 = await docker([
      "network",
      "create",
      "--ipv6",
      "--subnet",
      "10.231.0.0/24",
      "--subnet",
      "fd31::/64",
      LAN,
    ]);
    ipv6 = v6.code === 0;
    if (!ipv6) await must(["network", "create", "--subnet", "10.231.0.0/24", LAN]);
    // The outside network gets IPv6 too: its bridge (fd32::1) is off the torrent apps' own
    // network, so reaching it means getting out, not talking to the local network (which a VPN's
    // firewall rightly allows).
    if (ipv6) {
      const w6 = await docker([
        "network",
        "create",
        "--ipv6",
        "--subnet",
        "10.232.0.0/24",
        "--subnet",
        "fd32::/64",
        WAN,
      ]);
      if (w6.code !== 0) {
        ipv6 = false;
        await must(["network", "create", "--subnet", "10.232.0.0/24", WAN]);
      }
    } else await must(["network", "create", "--subnet", "10.232.0.0/24", WAN]);
    for (const image of [ALPINE, PROBE_IMAGE]) await must(["pull", image], 600_000);

    // The WireGuard server: two peers (Gluetun, and the hand-built gateway), NAT to "outside".
    await must([
      "run",
      "-d",
      "--name",
      "hp-wg",
      "--cap-add",
      "NET_ADMIN",
      "--sysctl",
      "net.ipv4.ip_forward=1",
      "--network",
      LAN,
      "--ip",
      WG_IP,
      ALPINE,
      "sh",
      "-c",
      [
        "apk add --no-cache wireguard-tools iptables >/dev/null",
        "cd / && umask 077",
        // Kept across a restart of this container, as a real VPN server keeps its keys.
        "for k in s c1 c2; do [ -f $k.key ] || { wg genkey > $k.key; wg pubkey < $k.key > $k.pub; }; done",
        "ip link add wg0 type wireguard",
        "wg set wg0 listen-port 51820 private-key /s.key peer $(cat /c1.pub) allowed-ips 10.99.9.2/32 peer $(cat /c2.pub) allowed-ips 10.99.9.3/32",
        "ip addr add 10.99.9.1/24 dev wg0 && ip link set wg0 up",
        "iptables -t nat -A POSTROUTING -s 10.99.9.0/24 ! -o wg0 -j MASQUERADE",
        "touch /ready && sleep infinity",
      ].join(" && "),
    ]);
    await must(["network", "connect", "--ip", WG_OUT, WAN, "hp-wg"]);
    for (
      let i = 0;
      i < 60 && (await docker(["exec", "hp-wg", "test", "-f", "/ready"])).code !== 0;
      i++
    )
      await sleep(2000);
    const key = (k: string) => must(["exec", "hp-wg", "cat", `/${k}`]);
    const [serverPub, c1, c2] = await Promise.all([key("s.pub"), key("c1.key"), key("c2.key")]);

    // Hearth's own qBittorrent recipe, with the owner's own WireGuard file (provider "custom").
    dir = await mkdtemp(path.join(os.tmpdir(), "hearth-protect-"));
    const drive = path.join(dir, "drive");
    await mkdir(path.join(drive, "Downloads"), { recursive: true });
    const compose = RECIPES.qbittorrent.compose({
      uid: process.getuid?.() ?? 1000,
      gid: process.getgid?.() ?? 1000,
      tz: "UTC",
      drive,
      vpn: { provider: "custom", type: "wireguard" },
    });
    file = path.join(dir, "compose.yaml");
    await writeFile(file, compose);
    await writeFile(
      path.join(dir, ".env"),
      [
        `WIREGUARD_PRIVATE_KEY='${c1}'`,
        `WIREGUARD_PUBLIC_KEY='${serverPub}'`,
        "WIREGUARD_PRESHARED_KEY=''",
        "WIREGUARD_ADDRESSES='10.99.9.2/32'",
        `WIREGUARD_ENDPOINT_IP='${WG_IP}'`,
        "WIREGUARD_ENDPOINT_PORT='51820'",
      ].join("\n"),
      { mode: 0o600 },
    );
    const up = await applyCompose(realRun, file);
    if (!up.ok)
      throw new Error(`${up.detail}\n${(await docker(["logs", "--tail", "80", "gluetun"])).out}`);

    // A gateway the owner already runs, not Gluetun: plain WireGuard with its own kill switch.
    await must([
      "run",
      "-d",
      "--name",
      "hp-gw",
      "--cap-add",
      "NET_ADMIN",
      "--network",
      LAN,
      ALPINE,
      "sh",
      "-c",
      [
        "apk add --no-cache wireguard-tools iptables ip6tables >/dev/null",
        `echo '${c2}' > /c2.key && chmod 600 /c2.key`,
        "GW=$(ip route | awk '/default/ {print $3}')",
        "ip link add wg0 type wireguard",
        `wg set wg0 private-key /c2.key peer ${serverPub} endpoint ${WG_IP}:51820 allowed-ips 0.0.0.0/0 persistent-keepalive 5`,
        "ip addr add 10.99.9.3/32 dev wg0 && ip link set wg0 up",
        `ip route add ${WG_IP}/32 via $GW dev eth0`,
        "ip route replace default dev wg0",
        "iptables -P OUTPUT DROP",
        "iptables -A OUTPUT -o lo -j ACCEPT",
        "iptables -A OUTPUT -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT",
        `iptables -A OUTPUT -d ${WG_IP}/32 -o eth0 -p udp --dport 51820 -j ACCEPT`,
        "iptables -A OUTPUT -o wg0 -j ACCEPT",
        "ip6tables -P OUTPUT DROP && ip6tables -A OUTPUT -o lo -j ACCEPT",
        "echo 'nameserver 10.99.9.1' > /etc/resolv.conf",
        "touch /ready && sleep infinity",
      ].join(" && "),
    ]);
    for (
      let i = 0;
      i < 60 && (await docker(["exec", "hp-gw", "test", "-f", "/ready"])).code !== 0;
      i++
    )
      await sleep(2000);
    await must([
      "run",
      "-d",
      "--name",
      "hp-gw-client",
      "--network",
      "container:hp-gw",
      ALPINE,
      "sleep",
      "infinity",
    ]);

    // Unprotected ones: its own network, and this machine's network.
    await must(["run", "-d", "--name", "hp-plain", "--network", LAN, ALPINE, "sleep", "infinity"]);
    await must([
      "run",
      "-d",
      "--name",
      "hp-hostnet",
      "--network",
      "host",
      ALPINE,
      "sleep",
      "infinity",
    ]);

    const url = (h: string) => `http://${h}:${port}/`;
    protection = new TorrentProtection({
      handle: undefined as never, // checkContainer reads nothing from the database
      run: realRun,
      echo: { v4: [url(HOST_OUT)], v6: ipv6 ? [`http://[fd32::1]:${port}/`] : [] },
      homeExit: async () => ({ v4: HOST_OUT }),
    });
    await healthy("gluetun");
  }, 900_000);

  afterAll(async () => {
    await docker(["compose", "-f", file, "down"]).catch(() => undefined);
    await docker(["rm", "-f", "hp-wg", "hp-gw", "hp-gw-client", "hp-plain", "hp-hostnet"]);
    await docker(["network", "rm", LAN, WAN]);
    await new Promise((r) => echo?.close(r));
  });

  it("Hearth's qBittorrent with an own WireGuard file: its only way out is the VPN, verified", async () => {
    const mode = await must(["inspect", "-f", "{{.HostConfig.NetworkMode}}", "qbittorrent"]);
    expect(mode).toMatch(/^container:/);
    const r = await protection.checkContainer("qbittorrent");
    expect(r.state, JSON.stringify(r, null, 2)).toBe("protected");
    expect(r.exit?.v4).toBe(WG_OUT);
    expect(Object.fromEntries(r.checks.map((c) => [c.id, c.result]))).toMatchObject({
      network: "pass",
      firewall: "pass",
      exit: "pass",
      dns: "pass",
      ipv6: "pass",
    });
    // What the internet sees from qBittorrent's network is the VPN server, never this machine.
    const got = await fetchFrom("qbittorrent", `http://${HOST_OUT}:${port}/`);
    expect(got.out.trim()).toBe(WG_OUT);
  }, 300_000);

  it("a gateway the owner already runs (not Gluetun) is verified the same way", async () => {
    const r = await protection.checkContainer("hp-gw-client");
    expect(r.state, JSON.stringify(r, null, 2)).toBe("protected");
    expect(r.exit?.v4).toBe(WG_OUT);
    expect(r.gateway).toBe("hp-gw");
  }, 300_000);

  it("a torrent app with its own network or the machine's network is never authorized", async () => {
    const plain = await protection.checkContainer("hp-plain");
    expect(plain.state).toBe("awaiting-vpn");
    expect(plain.checks.find((c) => c.id === "dns")!.result).toBe("fail"); // Docker's 127.0.0.11
    expect((await protection.checkContainer("hp-hostnet")).state).toBe("unprotected");
  }, 300_000);

  it("IPv6 can't get around the VPN", async () => {
    if (!ipv6) {
      console.warn("[torrent protection] this Docker made no IPv6 network; IPv6 leak test skipped");
      return;
    }
    // The plain container gets out over IPv6; qBittorrent's network doesn't.
    expect((await fetchFrom("hp-plain", `http://[fd32::1]:${port}/`, 6)).code).toBe(0);
    expect((await fetchFrom("qbittorrent", `http://[fd32::1]:${port}/`, 6)).code).not.toBe(0);
    const plain = await protection.checkContainer("hp-plain");
    expect(plain.checks.find((c) => c.id === "ipv6")!.result).toBe("fail");
  }, 300_000);

  it("the VPN dropping mid-transfer: everything stops, nothing goes around it, and Hearth says disconnected", async () => {
    // A transfer through the VPN, then the VPN server goes away.
    await must([
      "run",
      "-d",
      "--name",
      "hp-transfer",
      "--network",
      "container:qbittorrent",
      PROBE_IMAGE,
      "curl",
      "-s",
      "-o",
      "/dev/null",
      `http://${HOST_OUT}:${port}/stream`,
    ]);
    await sleep(3000);
    expect(seen.some((s) => s.from === WG_OUT)).toBe(true);
    const cut = Date.now();
    await must(["stop", "-t", "1", "hp-wg"]);
    await sleep(2000);
    for (let i = 0; i < 3; i++)
      expect((await fetchFrom("qbittorrent", `http://${HOST_OUT}:${port}/`)).code).not.toBe(0);
    // Nothing from qBittorrent's network reached the outside while the VPN was down.
    expect(seen.filter((s) => s.at > cut + 500)).toEqual([]);
    const r = await protection.checkContainer("qbittorrent");
    expect(r.state, JSON.stringify(r, null, 2)).toBe("disconnected");
    await docker(["rm", "-f", "hp-transfer"]);
  }, 300_000);

  it("restarts and startup order never fall back to this machine's connection", async () => {
    // The VPN container restarts while its server is still down: qBittorrent is left with no
    // network at all, and starting qBittorrent before its VPN container fails outright.
    await must(["restart", "gluetun"], 180_000);
    const cut = Date.now();
    expect((await fetchFrom("qbittorrent", `http://${HOST_OUT}:${port}/`)).code).not.toBe(0);
    expect((await protection.checkContainer("qbittorrent")).state).toBe("disconnected");
    await must(["stop", "-t", "2", "qbittorrent", "gluetun"]);
    expect((await docker(["start", "qbittorrent"])).code).not.toBe(0);
    expect(seen.filter((s) => s.at > cut)).toEqual([]);
    // Back in order: the VPN first, then qBittorrent rejoins it, protected again.
    await must(["start", "hp-wg"]);
    await must(["start", "gluetun"]);
    await healthy("gluetun");
    await must(["start", "qbittorrent"]);
    const r = await protection.checkContainer("qbittorrent");
    expect(r.state, JSON.stringify(r, null, 2)).toBe("protected");
  }, 600_000);

  it("expired or revoked VPN credentials: the tunnel goes nowhere, and nothing leaks", async () => {
    const c1pub = await must(["exec", "hp-wg", "cat", "/c1.pub"]);
    await must(["exec", "hp-wg", "wg", "set", "wg0", "peer", c1pub, "remove"]);
    await sleep(3000);
    const cut = Date.now();
    expect((await fetchFrom("qbittorrent", `http://${HOST_OUT}:${port}/`)).code).not.toBe(0);
    expect(seen.filter((s) => s.at > cut && s.from !== WG_OUT)).toEqual([]);
    expect((await protection.checkContainer("qbittorrent")).state).toBe("disconnected");
  }, 300_000);
});
