/**
 * Torrent protection (12-10): Hearth never authorizes automated torrent downloading without
 * verified network-level VPN protection, whichever VPN provider or gateway gives it.
 *
 * Provider compatibility and protection are separate things. Which VPN someone uses (one Hearth
 * sets up by name, their own WireGuard or OpenVPN file, or a gateway they already run) only
 * decides how it gets connected. Whether a torrent app is protected is decided the same way for
 * all of them: by looking at the torrent app's own network from the inside (where its traffic
 * can go, what the internet sees, its DNS, IPv6, and the firewall that stops traffic when the VPN
 * drops). A healthy-looking VPN container is never enough by itself.
 */

/** Where a torrent app stands. Only "protected" lets Hearth send it anything to download. */
export type ProtectionState =
  /** Verified: every check passed, recently. */
  | "protected"
  /** A check is running now. */
  | "verifying"
  /** No VPN at all yet: it talks to the internet over the normal connection. */
  | "awaiting-vpn"
  /** It has a way around the VPN (or leaks DNS or IPv6): blocked. */
  | "unprotected"
  /** The VPN is down, and the firewall is holding everything in: nothing leaks, nothing moves. */
  | "disconnected"
  /** Hearth can't look (not in Docker here, stopped, Docker unavailable): blocked until it can. */
  | "unknown";

export type ProtectionCheckId = "network" | "route" | "firewall" | "exit" | "dns" | "ipv6";

export interface ProtectionCheck {
  id: ProtectionCheckId;
  result: "pass" | "fail" | "unknown";
  /** What was found, in plain words. */
  detail: string;
}

export interface ProtectionRecord {
  serviceId: string;
  name: string;
  state: ProtectionState;
  /** Why, in plain words. */
  reason: string;
  /** What to do about it, when there is something to do. */
  fix?: string;
  checkedAt: string;
  /** The container checked, and the one whose network it shares (its VPN gateway), if any. */
  container?: string;
  gateway?: string;
  /** What the internet sees from inside it, when it could be read. */
  exit?: { v4?: string; v6?: string };
  checks: ProtectionCheck[];
}

/** Torrent apps Hearth integrates with. Any other torrent image is still recognized below. */
export const TORRENT_APPS = ["qbittorrent", "transmission", "deluge"] as const;

/**
 * A torrent client by its image (or name): the integrated ones, and the others people run, so a
 * torrent app Hearth has no panel for is held to the same rule.
 */
const TORRENT_IMAGE =
  /qbittorrent|transmission|deluge|rtorrent|rutorrent|biglybt|vuze|tixati|aria2|porla|picotorrent|webtorrent|(^|[/_.-])flood([/_.:@-]|$)/i;
/** Helpers named after a client that don't download anything themselves (metrics exporters). */
const NOT_A_CLIENT = /exporter|metrics|prometheus|telegraf/i;

export function isTorrentClient(s: { image?: string | null; name?: string | null }): boolean {
  const is = (v?: string | null) => Boolean(v && TORRENT_IMAGE.test(v) && !NOT_A_CLIENT.test(v));
  return s.image ? is(s.image) : is(s.name);
}

/** Torrent images that carry their own VPN inside (binhex's *vpn, haugene's transmission-openvpn). */
export function bundlesOwnVpn(image: string | undefined): boolean {
  return /vpn/i.test(image ?? "");
}

/** How each state reads in Hearth, the same everywhere. */
export const PROTECTION_WORDS: Record<
  ProtectionState,
  { label: string; tone: "good" | "neutral" | "attention" | "critical"; allowed: boolean }
> = {
  protected: { label: "Protected by VPN", tone: "good", allowed: true },
  verifying: { label: "Checking the VPN", tone: "neutral", allowed: false },
  "awaiting-vpn": { label: "Needs a VPN", tone: "attention", allowed: false },
  unprotected: { label: "Not protected: blocked", tone: "critical", allowed: false },
  disconnected: { label: "VPN disconnected: paused", tone: "attention", allowed: false },
  unknown: { label: "Can't check: blocked", tone: "attention", allowed: false },
};

/** How long a passed check counts before planning anything that downloads. */
export const PROTECTION_FRESH_MS = 15 * 60_000;
/** How long a passed check counts right before carrying it out. */
export const PROTECTION_RUN_FRESH_MS = 2 * 60_000;

/** The refusal Hearth gives when a torrent app is not verified, the same everywhere. */
export function protectionRefusal(r: Pick<ProtectionRecord, "name" | "state" | "reason" | "fix">) {
  const lead =
    r.state === "disconnected"
      ? `${r.name}'s VPN is disconnected, so Hearth won't send it anything to download until the VPN is back.`
      : r.state === "verifying"
        ? `Hearth is still checking ${r.name}'s VPN protection; try again in a moment.`
        : `Hearth won't send downloads to ${r.name}: its VPN protection isn't verified.`;
  return `${lead} ${r.reason}${r.fix ? ` ${r.fix}` : ""}`;
}
