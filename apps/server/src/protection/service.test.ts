import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations } from "../db/client";
import * as t from "../db/schema";
import type { JobOperations } from "../jobs/operations";
import { getSetting } from "../store/settings";
import { GLUETUN_WG, RESOLV_GLUETUN } from "./fixtures";
import { needOf, TorrentGate } from "./gate";
import { TorrentProtection, type ArrClient } from "./service";

/**
 * Torrent protection, the service and the gate (12-10), against a stand-in Docker that answers the
 * way the real one does. The probe's output for a protected torrent app is a real capture
 * (fixtures.ts); the networking itself is tested for real in protection.docker.test.ts.
 */

const HOME = { v4: "203.0.113.5" };
const PLAIN = `==LINK
1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 \\    link/loopback 00:00:00:00:00:00
2: eth0@if9: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 \\    link/ether 02:42:ac:11:00:02 \\    veth
==GET4
1.1.1.1 via 172.18.0.1 dev eth0 src 172.18.0.5
==IPT
*filter
:OUTPUT ACCEPT [0:0]
COMMIT
==EXIT4
${HOME.v4}
==END
`;

interface Box {
  running: boolean;
  networkMode: string;
  resolv?: string;
  probe?: string;
  /** Probe outputs in turn (the last one repeats), for a reading that changes between checks. */
  probes?: string[];
  image?: string;
}

function fakeDocker(boxes: Record<string, Box>, project: string[] = []) {
  const calls: string[][] = [];
  const run = async (_cmd: string, args: string[]) => {
    calls.push(args);
    const [a, b] = args;
    if (a === "image" && b === "inspect") return { code: 0, out: "sha256:probe" };
    if (a === "inspect") {
      const name = args[args.length - 1]!;
      const box = boxes[name];
      if (!box) return { code: 1, out: `Error: No such object: ${name}` };
      if (args[2]!.startsWith("{{.Name}}")) return { code: 0, out: `/${name}|${box.running}` };
      return { code: 0, out: `${box.running}|${box.networkMode}` };
    }
    if (a === "exec") {
      const box = boxes[b!];
      return box?.resolv ? { code: 0, out: box.resolv } : { code: 1, out: "no such file" };
    }
    if (a === "run") {
      const target = args[args.indexOf("--network") + 1]!.replace("container:", "");
      const box = boxes[target];
      if (box?.probes?.length)
        return { code: 0, out: box.probes.length > 1 ? box.probes.shift()! : box.probes[0]! };
      return { code: 0, out: box?.probe ?? "" };
    }
    if (a === "compose" && args.includes("ps"))
      return {
        code: 0,
        out: project
          .map((n) => `${n}|${boxes[n]?.image ?? "lscr.io/linuxserver/qbittorrent"}`)
          .join("\n"),
      };
    return { code: 1, out: `unexpected docker ${args.join(" ")}` };
  };
  return { run, calls };
}

/** `arr` gives each Radarr-like app's download clients; an Error stands for an app that can't be read. */
async function setup(boxes: Record<string, Box>, arr: Record<string, ArrClient[] | Error> = {}) {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  await handle.db.insert(t.hosts).values({
    id: "h1",
    name: "Home Server",
    role: "server",
    os: "Linux",
    address: "127.0.0.1",
    cpuModel: "x",
    cpuCores: 8,
    cpuUsagePct: 0,
    memTotalGb: 32,
    memUsedGb: 8,
    uptimeHours: 1,
    connection: "this-machine",
    docker: true,
    health: "healthy",
    lastSeenAt: "2026-12-10T00:00:00Z",
  });
  const add = (id: string, name: string, image: string, checkTarget: string | null, port: number) =>
    handle.db.insert(t.services).values({
      id,
      name,
      category: "media",
      hostId: "h1",
      kind: "container",
      image,
      checkTarget,
      localUrl: `http://10.0.0.5:${port}`,
      health: "healthy",
      autonomyArea: "media",
    });
  await add("qbt", "qBittorrent", "lscr.io/linuxserver/qbittorrent", "container:qbittorrent", 8080);
  await add(
    "tr",
    "Transmission",
    "lscr.io/linuxserver/transmission",
    "container:transmission",
    9091,
  );
  await add("radarr", "Radarr", "lscr.io/linuxserver/radarr", "container:radarr", 7878);
  await add("sonarr", "Sonarr", "lscr.io/linuxserver/sonarr", "container:sonarr", 8989);
  await add("seerr", "Seerr", "ghcr.io/seerr-team/seerr", "container:seerr", 5055);
  await add("native", "Deluge", "deluge", null, 8112);
  const docker = fakeDocker(boxes, ["qbittorrent"]);
  const protection = new TorrentProtection({
    handle,
    run: docker.run,
    homeExit: async () => HOME,
    recheckMs: 0,
    arrClients: async (id) => {
      const clients = arr[id];
      if (clients instanceof Error) throw clients;
      return clients ?? [];
    },
  });
  return { handle, protection, docker };
}

const PROTECTED: Box = {
  running: true,
  networkMode: "container:abc123",
  resolv: RESOLV_GLUETUN,
  probe: GLUETUN_WG,
};
const GATEWAY: Box = { running: true, networkMode: "hearth" };
const QBT_TO_GLUETUN: ArrClient = {
  name: "qBittorrent",
  enable: true,
  protocol: "torrent",
  host: "gluetun",
  port: 8080,
};

describe("torrent protection: the service (12-10)", () => {
  it("verifies a torrent app from inside its network, keeps the result, and settles its alert", async () => {
    const { handle, protection, docker } = await setup({
      qbittorrent: PROTECTED,
      abc123: GATEWAY,
      transmission: {
        running: true,
        networkMode: "hearth",
        resolv: "nameserver 127.0.0.11\n",
        probe: PLAIN,
      },
    });
    const r = await protection.verify("qbt");
    expect(r.state).toBe("protected");
    expect(r.exit).toEqual({ v4: "198.51.100.7" });
    expect(r.gateway).toBe("abc123");
    // The probe ran inside the torrent app's own network, read-only.
    const probe = docker.calls.find((c) => c[0] === "run")!;
    expect(probe.slice(0, 5)).toEqual([
      "run",
      "--rm",
      "--network",
      "container:qbittorrent",
      "--cap-add",
    ]);
    expect((await getSetting(handle.db, "torrent_protection"))!.qbt!.state).toBe("protected");

    const bad = await protection.verify("tr");
    expect(bad.state).toBe("awaiting-vpn");
    const incident = await handle.db.select().from(t.incidents).all();
    expect(incident.map((i) => [i.serviceId, i.title])).toEqual([
      ["tr", "Transmission isn't protected by a VPN"],
    ]);
    expect(incident[0]!.summary).toMatch(/Hearth sends it nothing to download until/);
  });

  it("authorizes only verified torrent apps; never one it can't look at", async () => {
    const { protection } = await setup({ qbittorrent: PROTECTED, abc123: GATEWAY });
    expect(await protection.authorizeClient("qbt")).toEqual({ ok: true });
    const native = await protection.authorizeClient("native");
    expect(native.ok).toBe(false);
    expect(!native.ok && native.reason).toMatch(/isn't a Docker container Hearth can see/);
    // Not a torrent app: nothing to authorize.
    expect(await protection.authorizeClient("radarr")).toEqual({ ok: true });
  });

  it("a torrent app whose VPN container is down is disconnected, and stopped is unknown", async () => {
    const down = await setup({
      qbittorrent: PROTECTED,
      abc123: { running: false, networkMode: "hearth" },
    });
    const r = await down.protection.verify("qbt");
    expect(r.state).toBe("disconnected");
    expect(r.fix).toMatch(/Start abc123, then restart qBittorrent/);
    const stopped = await setup({ qbittorrent: { ...PROTECTED, running: false } });
    expect((await stopped.protection.verify("qbt")).state).toBe("unknown");
  });

  it("Radarr may search only when every torrent client it sends to is a verified torrent app", async () => {
    const { protection } = await setup(
      { qbittorrent: PROTECTED, abc123: GATEWAY },
      {
        radarr: [QBT_TO_GLUETUN, { name: "SAB", enable: true, protocol: "usenet", host: "sab" }],
        sonarr: [{ ...QBT_TO_GLUETUN, host: "192.168.1.20", port: 9999 }],
        seerr: [],
      },
    );
    // qBittorrent is reached through its VPN container's name (Build my plan's own setup).
    await protection.verify("qbt");
    const prior = await protection.records();
    expect(prior.qbt!.gateway).toBe("abc123");
    // "gluetun" is no container Hearth knows here (this gateway is abc123): not verifiable.
    expect(await protection.authorizeArr("radarr")).toEqual({
      ok: false,
      reason: expect.stringMatching(
        /sends torrents to "qBittorrent" at gluetun:8080, which isn't a torrent app Hearth watches/,
      ),
    });
    const sonarr = await protection.authorizeArr("sonarr");
    expect(sonarr.ok).toBe(false);
    // Seerr requests wait for every Radarr-like app.
    expect((await protection.authorizeSeerr()).ok).toBe(false);
  });

  it("a Seerr request waits only for the app it goes to: Radarr for a movie, Sonarr for a show (12-12)", async () => {
    // 12-12: Lidarr had been stopped for two weeks, and every movie request was refused because
    // Hearth couldn't read Lidarr's download clients. Seerr never sends anything to Lidarr.
    const { handle, protection } = await setup(
      { qbittorrent: PROTECTED, abc123: GATEWAY },
      {
        radarr: [{ ...QBT_TO_GLUETUN, host: "qbittorrent" }],
        sonarr: new Error("fetch failed"),
        lidarr: new Error("fetch failed"),
      },
    );
    await handle.db.insert(t.services).values({
      id: "lidarr",
      name: "Lidarr",
      category: "media",
      hostId: "h1",
      kind: "container",
      image: "lscr.io/linuxserver/lidarr",
      checkTarget: "container:lidarr",
      localUrl: "http://10.0.0.5:8686",
      health: "offline",
      autonomyArea: "media",
    });
    expect(await protection.authorizeSeerr(undefined, "movie")).toEqual({ ok: true });
    const show = await protection.authorizeSeerr(undefined, "tv");
    expect(!show.ok && show.reason).toMatch(/couldn't read which download clients Sonarr uses/);
    // Kind not known (an approval): both Radarr and Sonarr, still never Lidarr.
    const either = await protection.authorizeSeerr();
    expect(!either.ok && either.reason).toMatch(/Sonarr/);
    // Through the gate, a movie request step goes ahead and a show request step waits.
    const gate = new TorrentGate(handle, protection);
    expect(
      await gate.check("app-seerr-request", "seerr", { mediaType: "movie", tmdbId: 1 }, 60_000),
    ).toBeUndefined();
    expect(
      await gate.check("app-seerr-request", "seerr", { mediaType: "tv", tmdbId: 2 }, 60_000),
    ).toMatch(/Sonarr/);
  });

  it("matches a download client through its VPN container's name (Build my plan's own wiring)", async () => {
    const { protection } = await setup(
      { qbittorrent: { ...PROTECTED, networkMode: "container:gluetun" }, gluetun: GATEWAY },
      { radarr: [QBT_TO_GLUETUN] },
    );
    // Never checked before: Hearth checks it to learn its VPN container, then authorizes.
    expect(await protection.authorizeArr("radarr")).toEqual({ ok: true });
  });

  it("matches a download client by container name or a unique port, then checks that app", async () => {
    const { protection } = await setup(
      { qbittorrent: PROTECTED, abc123: GATEWAY },
      {
        radarr: [{ ...QBT_TO_GLUETUN, host: "qbittorrent" }],
        sonarr: [{ ...QBT_TO_GLUETUN, host: "10.0.0.5", port: 8080 }],
      },
    );
    expect(await protection.authorizeArr("radarr")).toEqual({ ok: true });
    expect(await protection.authorizeArr("sonarr")).toEqual({ ok: true });
    // Usenet only, or nothing enabled: no torrents, nothing to verify.
    const usenet = await setup({}, { radarr: [{ name: "SAB", enable: true, protocol: "usenet" }] });
    expect(await usenet.protection.authorizeArr("radarr")).toEqual({ ok: true });
  });

  it("a Compose project's torrent app is checked after a change, waiting while its VPN connects", async () => {
    const boxes: Record<string, Box> = {
      qbittorrent: { ...PROTECTED, probe: GLUETUN_WG.replace("198.51.100.7", "") },
      abc123: GATEWAY,
    };
    const { protection } = await setup(boxes);
    let waits = 0;
    const bad = await protection.checkProject("/x/compose.yaml", 60_000, async () => {
      waits++;
      boxes.qbittorrent!.probe = GLUETUN_WG; // the VPN connects
    });
    expect(waits).toBe(1);
    expect(bad).toEqual([]);
    // One that never gets a VPN is reported.
    boxes.qbittorrent = {
      running: true,
      networkMode: "hearth",
      resolv: "nameserver 127.0.0.11\n",
      probe: PLAIN,
    };
    const leak = await protection.checkProject("/x/compose.yaml", 0);
    expect(leak.map((x) => [x.container, x.record.state])).toEqual([
      ["qbittorrent", "awaiting-vpn"],
    ]);
  });
});

describe("torrent protection: the gate on every plan and run (12-10)", () => {
  const qbt = { name: "qBittorrent", image: "lscr.io/linuxserver/qbittorrent" };
  const radarr = { name: "Radarr", image: "lscr.io/linuxserver/radarr" };
  const seerr = { name: "Seerr", image: "ghcr.io/seerr-team/seerr" };

  it("knows which steps could start a download", () => {
    expect(needOf("app-qbt-add", {}, qbt)).toBe("client");
    expect(needOf("app-qbt-resume", {}, qbt)).toBe("client");
    expect(needOf("app-qbt-set-preferences", {}, qbt)).toBe("client");
    expect(needOf("app-qbt-force-start", { value: false }, qbt)).toBeUndefined();
    expect(needOf("app-qbt-pause", {}, qbt)).toBeUndefined();
    expect(needOf("app-qbt-remove-with-data", {}, qbt)).toBeUndefined();
    expect(needOf("restart-container", {}, qbt)).toBe("restart");
    expect(needOf("app-transmission-control", { op: "add" }, { name: "Transmission" })).toBe(
      "client",
    );
    expect(needOf("app-deluge-control", { op: "pause" }, { name: "Deluge" })).toBeUndefined();
    expect(needOf("app-api-call", { method: "POST", path: "/api/v2/torrents/add" }, qbt)).toBe(
      "client",
    );
    expect(
      needOf("app-api-call", { method: "GET", path: "/api/v2/torrents/info" }, qbt),
    ).toBeUndefined();
    expect(needOf("browser-change", {}, qbt)).toBe("client");
    expect(needOf("app-arr-search", {}, radarr)).toBe("arr");
    expect(needOf("app-arr-command", { command: "MoviesSearch" }, radarr)).toBe("arr");
    expect(needOf("app-arr-command", { command: "RefreshMovie" }, radarr)).toBeUndefined();
    expect(needOf("app-arr-create", { resource: "movie" }, radarr)).toBe("arr");
    expect(needOf("app-arr-create", { resource: "tag" }, radarr)).toBeUndefined();
    expect(needOf("app-arr-queue-remove", { recover: true }, radarr)).toBe("arr");
    expect(needOf("app-arr-queue-remove", {}, radarr)).toBeUndefined();
    expect(needOf("app-seerr-request", {}, seerr)).toBe("seerr");
    expect(needOf("app-seerr-search-on-add", { on: false }, seerr)).toBeUndefined();
    expect(needOf("app-lidarr-control", { op: "search" }, { name: "Lidarr" })).toBe("arr");
    expect(needOf("restart-container", {}, radarr)).toBeUndefined();
  });

  it("refuses the plan and the run while a torrent app isn't verified; lets safe steps through", async () => {
    const boxes: Record<string, Box> = {
      qbittorrent: {
        running: true,
        networkMode: "hearth",
        resolv: "nameserver 127.0.0.11\n",
        probe: PLAIN,
      },
    };
    const { handle, protection } = await setup(boxes, {
      radarr: [{ ...QBT_TO_GLUETUN, host: "qbittorrent" }],
    });
    const ran: string[] = [];
    const inner: JobOperations = {
      plan: async (step) => ({
        label: step.kind,
        serviceName: step.serviceId,
        changes: true,
        policy: "approve-first",
        policyReason: "",
      }),
      run: async (step) => {
        ran.push(step.kind);
        return { ok: true, result: "done" };
      },
    };
    const ops = new TorrentGate(handle, protection).wrap(inner);
    const add = await ops.plan(
      { kind: "app-qbt-add", serviceId: "qbt", params: { urls: "magnet:?" } },
      "agent",
    );
    expect(add.policy).toBe("refuse");
    expect(add.policyReason).toMatch(
      /Hearth won't send downloads to qBittorrent: its VPN protection isn't verified/,
    );
    expect(add.policyReason).not.toMatch(/Proton|PIA|purchase|buy/i);
    const search = await ops.plan(
      { kind: "app-arr-search", serviceId: "radarr", params: { movieId: 1 } },
      "agent",
    );
    expect(search.policy).toBe("refuse");
    expect(search.policyReason).toMatch(/Radarr sends torrents to qBittorrent/);
    expect(
      (await ops.plan({ kind: "app-qbt-pause", serviceId: "qbt", params: {} }, "agent")).policy,
    ).toBe("approve-first");
    // A run approved earlier is checked again when it runs.
    const r = await ops.run({
      kind: "app-qbt-add",
      serviceId: "qbt",
      requestedBy: "agent",
      params: {},
    });
    expect(r.ok).toBe(false);
    expect(ran).toEqual([]);
    // Protected now: the same steps go ahead.
    boxes.qbittorrent = PROTECTED;
    boxes.abc123 = GATEWAY;
    await protection.verify("qbt");
    expect(
      (await ops.plan({ kind: "app-qbt-add", serviceId: "qbt", params: {} }, "agent")).policy,
    ).toBe("approve-first");
    expect(
      (await ops.run({ kind: "app-qbt-add", serviceId: "qbt", requestedBy: "agent", params: {} }))
        .ok,
    ).toBe(true);
    expect(
      (await ops.plan({ kind: "app-arr-search", serviceId: "radarr", params: {} }, "agent")).policy,
    ).toBe("approve-first");
  });

  it("a restart is allowed while disconnected (it's how a torrent app rejoins its VPN), never while unprotected", async () => {
    const boxes: Record<string, Box> = {
      qbittorrent: PROTECTED,
      abc123: { running: false, networkMode: "hearth" },
    };
    const { handle, protection } = await setup(boxes);
    const gate = new TorrentGate(handle, protection);
    expect(await gate.check("restart-container", "qbt", {}, 0)).toBeUndefined();
    boxes.qbittorrent = {
      running: true,
      networkMode: "host",
      resolv: "nameserver 1.1.1.1\n",
      probe: PLAIN,
    };
    expect(await gate.check("restart-container", "qbt", {}, 0)).toMatch(/won't send downloads/);
  });
});

describe("torrent protection can't be dropped quietly (12-10)", () => {
  it("Hearth's job engine is always built behind the gate, and Build my plan keeps its VPN", async () => {
    const app = await readFile(path.join(SERVER_ROOT, "src/app.ts"), "utf8");
    expect(app).toMatch(
      /new TorrentGate\(handle, torrentProtection\)\.wrap\(\s*runnerOperations\(/,
    );
    expect(app).toMatch(/admin\.config\.protection = torrentProtection;/);
    expect(app).toMatch(/protection: torrentProtection,/);
    expect(app).not.toMatch(/process\.env\.DC_BUILD_TEST_NO_VPN/);
    const { RECIPES, buildTestNoVpn } = await import("../build/recipes");
    const compose = RECIPES.qbittorrent.compose({
      uid: 1000,
      gid: 1000,
      tz: "UTC",
      drive: "/media",
      vpn: { provider: "proton", type: "openvpn" },
    });
    const qb = compose.slice(compose.indexOf("  qbittorrent:"));
    expect(qb).toMatch(/network_mode: "service:gluetun"/);
    expect(qb).not.toMatch(/^\s+ports:/m);
    expect(qb).not.toMatch(/^\s+networks:/m);
    expect(compose).toMatch(/cap_add:\n\s+- NET_ADMIN/);
    expect(compose).not.toMatch(/FIREWALL:\s*"?off|DOT:\s*"?off/i);
    expect(() => RECIPES.qbittorrent.compose({ uid: 1, gid: 1, tz: "UTC", drive: "/m" })).toThrow(
      /needs your VPN first/,
    );
    // The no-VPN test recipe only under the test runner, never in a running Hearth.
    expect(buildTestNoVpn({ DC_BUILD_TEST_NO_VPN: "1" })).toBe(false);
    expect(
      buildTestNoVpn({ DC_BUILD_TEST_NO_VPN: "1", VITEST: "true", NODE_ENV: "production" }),
    ).toBe(false);
    expect(buildTestNoVpn({ DC_BUILD_TEST_NO_VPN: "1", VITEST: "true" })).toBe(true);
  });
});

describe("your own VPN file, from any provider (12-10)", () => {
  it("reads a WireGuard file the way Gluetun's custom provider takes it", async () => {
    const { parseWireguard, checkOpenvpn, RECIPES } = await import("../build/recipes");
    const wg = parseWireguard(
      [
        "[Interface]",
        "PrivateKey = a=",
        "Address = 10.2.0.2/32, 2a07:b944::2/128",
        "[Peer]",
        "PublicKey = b=",
        "PresharedKey = c=",
        "Endpoint = [2001:db8::1]:51820",
      ].join("\n"),
    );
    expect(wg).toEqual({
      privateKey: "a=",
      publicKey: "b=",
      presharedKey: "c=",
      addresses: "10.2.0.2/32",
      endpointHost: "2001:db8::1",
      endpointPort: 51820,
    });
    expect(
      parseWireguard(
        ["[Interface]", "Address = 10.0.0.2", "[Peer]", "PublicKey = b=", "Endpoint = h:1"].join(
          "\n",
        ),
      ),
    ).toMatch(/no PrivateKey/);
    expect(checkOpenvpn(["client", "remote a.example 1194"].join("\n"))).toEqual({
      needsLogin: false,
    });
    expect(checkOpenvpn("just text")).toMatch(/no "remote" line/);
    const ovpn = RECIPES.qbittorrent.compose({
      uid: 1,
      gid: 1,
      tz: "UTC",
      drive: "/m",
      vpn: { provider: "custom", type: "openvpn" },
    });
    expect(ovpn).toMatch(/OPENVPN_CUSTOM_CONFIG: \/gluetun\/custom.conf/);
    expect(ovpn).toMatch(/- \.\/vpn\/custom.conf:\/gluetun\/custom.conf:ro/);
    expect(ovpn.slice(ovpn.indexOf("  qbittorrent:"))).toMatch(/network_mode: "service:gluetun"/);
    expect(
      RECIPES.qbittorrent.secrets!({
        uid: 1,
        gid: 1,
        tz: "UTC",
        drive: "/m",
        vpn: { provider: "custom", type: "wireguard" },
      }),
    ).toEqual(["WIREGUARD_CONF"]);
  });
});

describe("a working VPN isn't reported as down on one bad reading (12-21)", () => {
  // The 12-21 reading: everything held in, but the "what's my address" sites didn't answer.
  const NO_ANSWER = GLUETUN_WG.replace(/==EXIT4\n[^\n]*\n/, "==EXIT4\n");

  it("a protected app that reads disconnected once is looked at again, and stays protected with no alarm", async () => {
    const { handle, protection } = await setup({
      qbittorrent: { ...PROTECTED, probes: [GLUETUN_WG, NO_ANSWER, GLUETUN_WG] },
      abc123: GATEWAY,
    });
    expect((await protection.verify("qbt")).state).toBe("protected");
    expect((await protection.verify("qbt")).state).toBe("protected");
    expect(await handle.db.select().from(t.incidents)).toHaveLength(0);
  });

  it("still disconnected on the second look: then you're told", async () => {
    const { handle, protection } = await setup({
      qbittorrent: { ...PROTECTED, probes: [GLUETUN_WG, NO_ANSWER] },
      abc123: GATEWAY,
    });
    expect((await protection.verify("qbt")).state).toBe("protected");
    expect((await protection.verify("qbt")).state).toBe("disconnected");
    const [incident] = await handle.db.select().from(t.incidents);
    expect(incident!.title).toBe("qBittorrent's VPN is disconnected");
  });
});
