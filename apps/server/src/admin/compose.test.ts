import { describe, expect, it } from "vitest";
import { classify } from "./scope";
import {
  guardService,
  homelabRootsFrom,
  newIssues,
  semanticDiff,
  type ComposeServiceSpec,
} from "./compose";

const policy = {
  homelabRoots: ["/mnt/storage/docker", "/mnt/d"],
  classify: (p: string) =>
    classify(p, { secretRoots: ["/mnt/storage/secrets"], protectedRoots: [] }),
};

const svc = (over: Partial<ComposeServiceSpec> = {}): ComposeServiceSpec => ({
  name: "app",
  volumes: [],
  ports: [],
  environment: [],
  privileged: false,
  capAdd: [],
  devices: [],
  securityOpt: [],
  ...over,
});
const bind = (source: string, readOnly = false) => ({
  type: "bind",
  source,
  target: "/x",
  readOnly,
});

describe("the mount guard", () => {
  it("allows the homelab's own folders and the clock, and judges the rest", () => {
    expect(
      guardService(
        svc({ volumes: [bind("/mnt/d/tv"), bind("/mnt/storage/docker/config/app")] }),
        policy,
      ),
    ).toEqual([]);
    expect(guardService(svc({ volumes: [bind("/etc/localtime", true)] }), policy)).toEqual([]);
    // The clock, writable, is a different matter.
    expect(guardService(svc({ volumes: [bind("/etc/localtime")] }), policy)[0]?.verdict).toBe(
      "protected",
    );
    expect(guardService(svc({ volumes: [bind("/home/me/stuff")] }), policy)[0]).toMatchObject({
      verdict: "protected",
      why: expect.stringMatching(/outside your homelab folders/),
    });
    expect(guardService(svc({ volumes: [bind("/var/run/docker.sock")] }), policy)[0]).toMatchObject(
      {
        verdict: "protected",
        why: expect.stringMatching(/control of Docker/),
      },
    );
    expect(
      guardService(svc({ volumes: [bind("/mnt/storage/secrets/hearth")] }), policy)[0]?.verdict,
    ).toBe("refused");
    expect(guardService(svc({ volumes: [bind("/")] }), policy)[0]?.verdict).toBe("refused");
    // Named volumes are Docker's own storage, not host folders.
    expect(
      guardService(
        svc({ volumes: [{ type: "volume", source: "db", target: "/data", readOnly: false }] }),
        policy,
      ),
    ).toEqual([]);
  });

  it("asks you about host access, privileges, and devices", () => {
    const issues = guardService(
      svc({
        privileged: true,
        networkMode: "host",
        capAdd: ["NET_ADMIN"],
        devices: ["/dev/dri:/dev/dri"],
        securityOpt: ["apparmor:unconfined"],
      }),
      policy,
    );
    expect(issues.map((i) => i.verdict)).toEqual(Array(5).fill("protected"));
  });

  it("with no homelab folders configured, every folder mount needs you", () => {
    expect(homelabRootsFrom({})).toEqual([]);
    expect(homelabRootsFrom({ DC_HOMELAB_ROOTS: "/mnt/d, /, relative ,/srv/x/" })).toEqual([
      "/mnt/d",
      "/srv/x/",
    ]);
    const none = { ...policy, homelabRoots: [] };
    expect(guardService(svc({ volumes: [bind("/mnt/d/tv")] }), none)[0]?.why).toMatch(
      /no homelab folders/,
    );
  });

  it("judges only what a change adds, and describes it in Compose's terms", () => {
    const before = [
      svc({
        name: "jellyfin",
        image: "jellyfin:10.9",
        devices: ["/dev/dri:/dev/dri"],
        environment: ["TZ"],
      }),
    ];
    const after = [
      svc({
        name: "jellyfin",
        image: "jellyfin:10.10",
        devices: ["/dev/dri:/dev/dri"],
        environment: ["TZ", "JELLYFIN_URL"],
        volumes: [bind("/home/me/x")],
      }),
    ];
    const added = newIssues(
      before.flatMap((s) => guardService(s, policy)),
      after.flatMap((s) => guardService(s, policy)),
    );
    expect(added.map((i) => i.what)).toEqual(["/home/me/x mounted at /x"]);
    expect(semanticDiff(before, after).map((d) => d.change)).toEqual([
      "Image: jellyfin:10.9 to jellyfin:10.10",
      "Volumes added: /home/me/x:/x",
      "Environment variables added: JELLYFIN_URL",
    ]);
  });
});

describe("the torrent rule: a torrent app only ever inside a VPN's network (12-10)", () => {
  const torrent = (over: Partial<ComposeServiceSpec> = {}) =>
    svc({ name: "qbittorrent", image: "lscr.io/linuxserver/qbittorrent:5.3.0", ...over });
  const refused = (s: ComposeServiceSpec) =>
    guardService(s, policy).filter((i) => i.verdict === "refused");

  it("refuses a torrent app with its own way to the internet, or on the machine's network", () => {
    expect(refused(torrent())[0]).toMatchObject({
      what: "a way to the internet outside a VPN",
      why: expect.stringMatching(/Any VPN works, including your own WireGuard or OpenVPN file/),
    });
    expect(refused(torrent({ networkMode: "host" }))).toHaveLength(1);
    expect(refused(torrent({ networkMode: "bridge" }))).toHaveLength(1);
    // Any torrent client, not only the ones Hearth has panels for; never a metrics exporter.
    expect(refused(svc({ name: "rt", image: "crazymax/rtorrent-rutorrent" }))).toHaveLength(1);
    expect(refused(svc({ name: "x", image: "metalmatze/transmission-exporter" }))).toEqual([]);
  });

  it("allows any VPN's network: one in the same file, a gateway already running, or a VPN built in", () => {
    expect(refused(torrent({ networkMode: "service:gluetun" }))).toEqual([]);
    expect(refused(torrent({ networkMode: "service:my-wireguard" }))).toEqual([]);
    expect(refused(torrent({ networkMode: "container:vpn-gateway" }))).toEqual([]);
    expect(refused(torrent({ image: "binhex/arch-qbittorrentvpn" }))).toEqual([]);
  });

  it("an edit that takes a torrent app out of its VPN is refused; an unrelated edit is not", () => {
    const before = [torrent({ networkMode: "service:gluetun" })];
    const out = [torrent()];
    expect(
      newIssues(
        before.flatMap((s) => guardService(s, policy)),
        out.flatMap((s) => guardService(s, policy)),
      ),
    ).toHaveLength(1);
    // Already outside a VPN before (it stays blocked from downloads by the gate): not made worse.
    const unrelated = [torrent({ restart: "always" })];
    expect(
      newIssues(
        out.flatMap((s) => guardService(s, policy)),
        unrelated.flatMap((s) => guardService(s, policy)),
      ),
    ).toEqual([]);
  });
});
