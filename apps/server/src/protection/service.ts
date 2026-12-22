import {
  isTorrentClient,
  PROTECTION_FRESH_MS,
  PROTECTION_WORDS,
  protectionRefusal,
  type ProtectionRecord,
} from "@dragon-control/core";
import { hostname } from "node:os";
import { eq } from "drizzle-orm";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import { raise, settle } from "../monitor/engine";
import { getSetting, setSetting } from "../store/settings";
import type { Runner } from "../admin/host";
import { evaluate, nameservers, echoed, parseSections, type Evaluation } from "./evaluate";
import { DEFAULT_ECHO, PROBE_IMAGE, probeScript } from "./probe";

/**
 * Torrent protection, system-wide (12-10). Every torrent app Hearth knows (built, adopted, or
 * installed any other way) is verified from inside its own network before Hearth sends it
 * anything to download, and Radarr, Sonarr, Lidarr, Chaptarr, Prowlarr and Seerr are only asked to
 * search or grab when every torrent app they send to is verified. Provider-independent: the VPN
 * can be one Hearth sets up, the owner's own WireGuard or OpenVPN file, or a gateway they already
 * run; what counts is what the checks find (evaluate.ts).
 *
 * Results are kept per service (setting torrent_protection), re-checked on a timer, and a torrent
 * app that loses protection gets an incident (the bell and the owner's alerts) until it's back.
 */

export interface ArrClient {
  name: string;
  enable: boolean;
  protocol: string;
  host?: string;
  port?: number;
}

export interface ProtectionDeps {
  handle: DbHandle;
  /** Runs docker. */
  run: Runner;
  /** "What's my address" services; tests point these at their own echo server. */
  echo?: { v4: string[]; v6: string[] };
  /** This computer's own internet addresses, as the internet sees them without any VPN. */
  homeExit?: () => Promise<{ v4?: string; v6?: string }>;
  probeImage?: string;
  now?: () => number;
  /** The download clients a Radarr-like app sends to (read with its key). */
  arrClients?: (serviceId: string) => Promise<ArrClient[]>;
  /** How long to wait before looking again when a protected app suddenly reads as not (tests: 0). */
  recheckMs?: number;
  pause?: (ms: number) => Promise<void>;
}

/** A protected app that suddenly reads otherwise is looked at again this much later. */
export const RECHECK_MS = 30_000;

type ServiceRow = typeof t.services.$inferSelect;

const ARR_APPS = /radarr|sonarr|lidarr|readarr|chaptarr|prowlarr|whisparr/i;
const SEERR_APPS = /seerr|overseerr|jellyseerr|ombi/i;
/** The only apps Seerr hands a request to: movies to Radarr, shows to Sonarr. */
const SEERR_SENDS_TO = { movie: /radarr/i, tv: /sonarr/i } as const;

export const isArr = (s: { image?: string | null; name: string }) =>
  ARR_APPS.test(s.image ?? "") || ARR_APPS.test(s.name);
export const isSeerr = (s: { image?: string | null; name: string }) =>
  SEERR_APPS.test(s.image ?? "") || SEERR_APPS.test(s.name);

const containerOf = (s: Pick<ServiceRow, "checkTarget">) =>
  s.checkTarget?.startsWith("container:") ? s.checkTarget.slice("container:".length) : undefined;

/** Sample data (demo:) services have no real network: they stand in as protected. */
const isDemo = (s: Pick<ServiceRow, "checkTarget">) => Boolean(s.checkTarget?.startsWith("demo:"));

/** The IPv6 echo hosts only have IPv6 addresses, so asking them is asking over IPv6. */
async function fetchText(url: string, ms = 10_000): Promise<string | undefined> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    return r.ok ? await r.text() : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export class TorrentProtection {
  private readonly busy = new Map<string, Promise<ProtectionRecord>>();
  private pulled = false;

  constructor(private readonly d: ProtectionDeps) {}

  private now() {
    return this.d.now ? this.d.now() : Date.now();
  }

  private get echo() {
    return this.d.echo ?? DEFAULT_ECHO;
  }

  /** This computer's own address, without a VPN in the way. */
  async home(): Promise<{ v4?: string; v6?: string }> {
    if (this.d.homeExit) return this.d.homeExit();
    const first = async (urls: string[], family: 4 | 6) => {
      for (const u of urls) {
        const ip = echoed(await fetchText(u));
        if (ip && (family === 6) !== ip.includes(":")) continue;
        if (ip) return ip;
      }
      return undefined;
    };
    const [v4, v6] = await Promise.all([first(this.echo.v4, 4), first(this.echo.v6, 6)]);
    return { ...(v4 ? { v4 } : {}), ...(v6 ? { v6 } : {}) };
  }

  /* ---------- which services ---------- */

  private async services(): Promise<ServiceRow[]> {
    return this.d.handle.db.select().from(t.services).where(eq(t.services.lifecycle, "active"));
  }

  /** Every torrent app Hearth watches, integrated or not. */
  async torrentServices(): Promise<ServiceRow[]> {
    return (await this.services()).filter((s) => isTorrentClient(s));
  }

  private async service(id: string) {
    return this.d.handle.db.select().from(t.services).where(eq(t.services.id, id)).get();
  }

  /* ---------- stored results ---------- */

  async records(): Promise<Record<string, ProtectionRecord>> {
    return (await getSetting(this.d.handle.db, "torrent_protection")) ?? {};
  }

  private async keep(r: ProtectionRecord) {
    const all = await this.records();
    await setSetting(this.d.handle.db, "torrent_protection", { ...all, [r.serviceId]: r });
  }

  /** Every torrent app with its latest result (one that was never checked reads "unknown"). */
  async list(): Promise<ProtectionRecord[]> {
    const all = await this.records();
    return (await this.torrentServices()).map(
      (s) =>
        all[s.id] ?? {
          serviceId: s.id,
          name: s.name,
          state: "unknown",
          reason: "Not checked yet.",
          checkedAt: new Date(0).toISOString(),
          checks: [],
        },
    );
  }

  /* ---------- checking ---------- */

  private async docker(args: string[], ms = 30_000) {
    return this.d.run("docker", args, ms).catch((e: Error) => ({ code: -1, out: e.message }));
  }

  private async ensureProbe(): Promise<string | undefined> {
    const image = this.d.probeImage ?? PROBE_IMAGE;
    if (this.pulled) return undefined;
    const have = await this.docker(["image", "inspect", "-f", "{{.Id}}", image], 20_000);
    if (have.code === 0) {
      this.pulled = true;
      return undefined;
    }
    const pull = await this.docker(["pull", image], 600_000);
    if (pull.code !== 0)
      return `Hearth couldn't download its network checker (${image}): ${pull.out.trim().slice(-200)}`;
    this.pulled = true;
    return undefined;
  }

  /**
   * Checks one container (by name or id) from inside its network. Nothing is stored: callers that
   * check a service use verify(); this one also serves containers Hearth doesn't watch yet (a
   * build or an install, before adoption).
   */
  async checkContainer(
    container: string,
    name = container,
  ): Promise<Omit<ProtectionRecord, "serviceId">> {
    const at = new Date(this.now()).toISOString();
    const base = { name, checkedAt: at, container };
    const unknown = (reason: string, fix?: string) => ({
      ...base,
      state: "unknown" as const,
      reason,
      ...(fix ? { fix } : {}),
      checks: [],
    });
    const fmt = "{{.State.Running}}|{{.HostConfig.NetworkMode}}";
    const ins = await this.docker(["inspect", "-f", fmt, container], 20_000);
    if (ins.code !== 0)
      return unknown(
        "Hearth can't find it as a Docker container on this computer, so it can't look at its network.",
        "Hearth can only verify a torrent app that runs in Docker on the same computer as Hearth. Run it here in Docker behind a VPN, or use the Hearth on the computer it runs on.",
      );
    const [running = "", networkMode = ""] = ins.out.trim().split("|");
    if (running !== "true")
      return unknown(
        "It isn't running, so its protection can't be checked.",
        "Hearth checks it again once it's running.",
      );
    let gateway: string | undefined;
    if (networkMode.startsWith("container:")) {
      const ref = networkMode.slice("container:".length);
      const g = await this.docker(["inspect", "-f", "{{.Name}}|{{.State.Running}}", ref], 20_000);
      const [gname = "", grunning = ""] = g.out.trim().split("|");
      gateway = gname.replace(/^\//, "") || ref.slice(0, 12);
      if (g.code !== 0 || grunning !== "true") {
        return {
          ...base,
          gateway,
          state: "disconnected",
          reason: `Its VPN container (${gateway}) isn't running, so it has no way out at all.`,
          fix: `Start ${gateway}, then restart ${name} so it joins its network again.`,
          checks: [
            {
              id: "network",
              result: "pass",
              detail: "Its VPN container is down; nothing can leave.",
            },
          ],
        };
      }
    }
    // Its DNS settings: from itself, or from its gateway (they share one resolv.conf).
    let resolv: string | undefined;
    for (const c of [container, gateway].filter(Boolean) as string[]) {
      const r = await this.docker(["exec", c, "cat", "/etc/resolv.conf"], 15_000);
      if (r.code === 0) {
        resolv = r.out;
        break;
      }
    }
    const pulled = await this.ensureProbe();
    if (pulled) return unknown(pulled, "Hearth tries again on its next check.");
    const script = probeScript(this.echo, resolv ? nameservers(resolv) : []);
    const [probe, home] = await Promise.all([
      this.docker(
        [
          "run",
          "--rm",
          "--network",
          `container:${container}`,
          "--cap-add",
          "NET_ADMIN",
          "--label",
          "hearth.probe=torrent-protection",
          "--entrypoint",
          "sh",
          this.d.probeImage ?? PROBE_IMAGE,
          "-c",
          script,
        ],
        90_000,
      ),
      this.home(),
    ]);
    if (probe.code !== 0 && !probe.out.includes("==LINK"))
      return unknown(
        `Hearth's network checker didn't run inside it: ${probe.out.trim().slice(-200)}`,
        "Hearth tries again on its next check.",
      );
    const e: Evaluation = evaluate({
      networkMode,
      sections: parseSections(probe.out),
      ...(resolv !== undefined ? { resolvConf: resolv } : {}),
      home,
    });
    return {
      ...base,
      ...(gateway ? { gateway } : {}),
      state: e.state,
      reason: e.reason,
      ...(e.fix ? { fix: e.fix } : {}),
      ...(Object.keys(e.exit).length ? { exit: e.exit } : {}),
      checks: e.checks,
    };
  }

  /** Checks a watched torrent app now, keeps the result, and raises or settles its incident. */
  async verify(serviceId: string): Promise<ProtectionRecord> {
    const running = this.busy.get(serviceId);
    if (running) return running;
    const job = (async () => {
      const s = await this.service(serviceId);
      if (!s) throw new Error(`No service ${serviceId}.`);
      const at = new Date(this.now()).toISOString();
      // The verdict it had before this check (kept across restarts).
      const prior = (await this.records())[serviceId]?.state;
      let r: ProtectionRecord;
      if (isDemo(s))
        r = {
          serviceId,
          name: s.name,
          state: "protected",
          reason: "Sample data: it stands in as protected.",
          checkedAt: at,
          checks: [],
        };
      else {
        const before = (await this.records())[serviceId];
        await this.keep({
          ...(before ?? { checks: [], reason: "Checking now." }),
          serviceId,
          name: s.name,
          state: "verifying",
          reason: "Checking now.",
          checkedAt: before?.checkedAt ?? at,
        });
        const container = containerOf(s);
        r = container
          ? { serviceId, ...(await this.checkContainer(container, s.name)) }
          : {
              serviceId,
              name: s.name,
              state: "unknown",
              reason:
                "It isn't a Docker container Hearth can see, so Hearth can't look at how it reaches the internet.",
              fix: "Hearth can only verify a torrent app that runs in Docker on the same computer as Hearth, behind a VPN. Until then Hearth sends it nothing.",
              checkedAt: at,
              checks: [],
            };
      }
      // 12-21 false alarm: one check couldn't reach the "what's my address" sites, so a working VPN
      // read as disconnected and the owner was told. A protected app that suddenly reads otherwise
      // is looked at again shortly before anyone is told. Nothing is sent to it meanwhile: it reads
      // "verifying", which is not protected.
      const container = isDemo(s) ? undefined : containerOf(s);
      if (container && prior === "protected" && r.state !== "protected") {
        await (this.d.pause ?? ((ms) => new Promise((ok) => setTimeout(ok, ms))))(
          this.d.recheckMs ?? RECHECK_MS,
        );
        r = { serviceId, ...(await this.checkContainer(container, s.name)) };
      }
      await this.keep(r);
      await this.alert(s, r);
      return r;
    })().finally(() => this.busy.delete(serviceId));
    this.busy.set(serviceId, job);
    return job;
  }

  /** An incident while a torrent app is not protected (disconnected or worse); settled when it is. */
  private async alert(s: ServiceRow, r: ProtectionRecord) {
    const db = this.d.handle.db;
    const key = `torrent-protection:${s.id}`;
    const at = r.checkedAt;
    if (r.state === "protected") {
      await settle(
        db,
        key,
        at,
        r.reason,
        `${s.name} is protected by its VPN again; Hearth sends it downloads again.`,
        `${s.name} is protected by its VPN again`,
      );
      return;
    }
    if (r.state === "verifying") return;
    await raise(db, {
      // Confirmed by verify()'s own recheck before it gets here.
      confirm: "checked",
      key,
      at,
      since: at,
      title:
        r.state === "disconnected"
          ? `${s.name}'s VPN is disconnected`
          : `${s.name} isn't protected by a VPN`,
      summary: `${r.reason}${r.fix ? ` ${r.fix}` : ""} Hearth sends it nothing to download until its protection is verified.`,
      severity: r.state === "unprotected" ? "critical" : "warning",
      serviceId: s.id,
      detectedText: `${PROTECTION_WORDS[r.state].label}: ${r.reason}`,
      confirmText: r.reason,
      escalateText:
        "Hearth won't send it downloads or ask Radarr, Sonarr or Seerr to search until it's verified again.",
    });
  }

  /** Checks every watched torrent app (the monitoring timer). */
  async checkAll(): Promise<ProtectionRecord[]> {
    const out: ProtectionRecord[] = [];
    for (const s of await this.torrentServices()) out.push(await this.verify(s.id));
    return out;
  }

  /* ---------- authorization ---------- */

  /**
   * May Hearth send this torrent app something to download? Only when it is verified protected,
   * recently: within `maxAgeMs`, or it is checked again now.
   */
  async authorizeClient(
    serviceId: string,
    maxAgeMs = PROTECTION_FRESH_MS,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const s = await this.service(serviceId);
    if (!s || !isTorrentClient(s)) return { ok: true };
    let r = (await this.records())[serviceId];
    if (!r || r.state !== "protected" || this.now() - Date.parse(r.checkedAt) > maxAgeMs)
      r = await this.verify(serviceId);
    return r.state === "protected" ? { ok: true } : { ok: false, reason: protectionRefusal(r) };
  }

  /**
   * May Hearth ask this Radarr-like app to search or grab? Only when every enabled torrent client
   * it sends to is a verified torrent app Hearth watches. Usenet clients don't count.
   */
  async authorizeArr(
    serviceId: string,
    maxAgeMs = PROTECTION_FRESH_MS,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const s = await this.service(serviceId);
    if (!s || isDemo(s)) return { ok: true };
    if (!this.d.arrClients)
      return { ok: false, reason: `Hearth can't read which download clients ${s.name} uses.` };
    let clients: ArrClient[];
    try {
      clients = await this.d.arrClients(serviceId);
    } catch (error) {
      return {
        ok: false,
        reason: `Hearth couldn't read which download clients ${s.name} uses (${error instanceof Error ? error.message : String(error)}), so it won't ask it to search until it can check they're protected.`,
      };
    }
    const torrent = clients.filter((c) => c.enable && /torrent/i.test(c.protocol));
    if (!torrent.length) return { ok: true };
    const watched = await this.torrentServices();
    for (const c of torrent) {
      let match = await this.matchClient(c, watched);
      if (!match) {
        // Its VPN container's name is learned by checking it: check the ones never checked.
        const recs = await this.records();
        const fresh = watched.filter((w) => !recs[w.id]?.gateway);
        for (const w of fresh) await this.verify(w.id).catch(() => undefined);
        if (fresh.length) match = await this.matchClient(c, watched);
      }
      if (!match)
        return {
          ok: false,
          reason: `${s.name} sends torrents to "${c.name}"${c.host ? ` at ${c.host}${c.port ? `:${c.port}` : ""}` : ""}, which isn't a torrent app Hearth watches, so Hearth can't verify it's behind a VPN. Add it to Hearth (Settings, Discover) so Hearth can check it.`,
        };
      const ok = await this.authorizeClient(match.id, maxAgeMs);
      if (!ok.ok)
        return { ok: false, reason: `${s.name} sends torrents to ${match.name}. ${ok.reason}` };
    }
    return { ok: true };
  }

  /**
   * May Hearth ask Seerr to request something? Only when every app Seerr can hand it to is: Radarr
   * for a movie, Sonarr for a show, both when the kind isn't known. Seerr never sends to Lidarr,
   * Readarr and the like, so one of those being stopped doesn't hold up a movie (12-12: a Lidarr
   * stopped for two weeks blocked every request).
   */
  async authorizeSeerr(
    maxAgeMs = PROTECTION_FRESH_MS,
    mediaType?: "movie" | "tv",
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const targets = mediaType ? [SEERR_SENDS_TO[mediaType]] : Object.values(SEERR_SENDS_TO);
    const sendsTo = (x: ServiceRow) =>
      targets.some((re) => re.test(x.image ?? "") || re.test(x.name));
    for (const s of (await this.services()).filter((x) => isArr(x) && sendsTo(x))) {
      const ok = await this.authorizeArr(s.id, maxAgeMs);
      if (!ok.ok) return ok;
    }
    return { ok: true };
  }

  /** Which watched torrent app a download client entry points at (by container name, or port). */
  private async matchClient(c: ArrClient, watched: ServiceRow[]) {
    const host = (c.host ?? "")
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "");
    if (!host) return undefined;
    const recs = await this.records();
    for (const s of watched) {
      const names = new Set(
        [containerOf(s), recs[s.id]?.gateway, s.name].filter(Boolean).map((x) => x!.toLowerCase()),
      );
      if (names.has(host)) return s;
    }
    // By address: the app's own address and port, or this computer with a port only one app uses.
    const url = (u?: string | null) => {
      try {
        return u ? new URL(u) : undefined;
      } catch {
        return undefined;
      }
    };
    const exact = watched.filter((s) => {
      const u = url(s.localUrl);
      return u && u.hostname.toLowerCase() === host && Number(u.port) === c.port;
    });
    if (exact.length === 1) return exact[0];
    const thisMachine = new Set([
      "localhost",
      "127.0.0.1",
      "host.docker.internal",
      "172.17.0.1",
      hostname().toLowerCase(),
    ]);
    if (!thisMachine.has(host) || !c.port) return undefined;
    const byPort = watched.filter((s) => Number(url(s.localUrl)?.port) === c.port);
    return byPort.length === 1 ? byPort[0] : undefined;
  }

  /* ---------- Compose projects ---------- */

  /** The torrent containers a Compose project runs (from Docker's own labels). */
  async projectTorrentContainers(file: string): Promise<string[]> {
    const r = await this.docker(
      ["compose", "-f", file, "ps", "-a", "--format", "{{.Name}}|{{.Image}}"],
      30_000,
    );
    if (r.code !== 0) return [];
    return r.out
      .split("\n")
      .map((l) => l.trim().split("|"))
      .filter(([n, image]) => n && isTorrentClient({ image: image ?? "", name: n }))
      .map(([n]) => n!);
  }

  /**
   * After a Compose project with a torrent app was installed or changed: each torrent container is
   * checked, waiting (up to `waitMs`) for a VPN that is still connecting. The containers that are
   * not protected, with why; empty when all are.
   */
  async checkProject(
    file: string,
    waitMs = 90_000,
    pause = (ms: number) => new Promise((r) => setTimeout(r, ms)),
  ): Promise<{ container: string; record: Omit<ProtectionRecord, "serviceId"> }[]> {
    const bad: { container: string; record: Omit<ProtectionRecord, "serviceId"> }[] = [];
    for (const c of await this.projectTorrentContainers(file)) {
      const until = this.now() + waitMs;
      let r = await this.checkContainer(c);
      while (r.state === "disconnected" && this.now() < until) {
        await pause(10_000);
        r = await this.checkContainer(c);
      }
      if (r.state !== "protected") bad.push({ container: c, record: r });
    }
    return bad;
  }

  /** Watched torrent apps run by containers in this project get checked (and kept) now. */
  async refreshProject(file: string) {
    const names = new Set(await this.projectTorrentContainers(file));
    for (const s of await this.torrentServices())
      if (names.has(containerOf(s) ?? "")) await this.verify(s.id).catch(() => undefined);
  }
}
