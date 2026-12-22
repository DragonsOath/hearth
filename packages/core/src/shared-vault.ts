/**
 * Shared Vault: friends and family photo sharing, kept in the owner's own Immich. Each folder is
 * an Immich shared album; each person Hearth invites gets their own Immich account when they
 * accept. Hearth keeps the folders' extras (colour, finished or not) and the invites; Immich keeps
 * the photos, the albums and who is in them.
 */

/** Folder colours: event folders are coloured, the everyday folder is plain. */
export const VAULT_COLORS = ["plain", "ember", "gold", "rose", "sky", "leaf", "violet"] as const;
export type VaultColor = (typeof VAULT_COLORS)[number];

/** How much each new person may upload, in GB, unless the owner changes it. */
export const VAULT_DEFAULT_QUOTA_GB = 50;
/** How long an invite link works. */
export const VAULT_INVITE_DAYS = 7;
/** From this full, the panel warns about the photos' drive and links to Free up space. */
export const VAULT_DISK_WARN_PERCENT = 85;

/** Longest folder or person name. */
export const VAULT_NAME_MAX = 60;

/**
 * A name as typed, made safe to show: no control or direction-changing characters (a name from
 * someone's phone reaches the owner's panel and Ember), single spaces, trimmed.
 */
export function vaultCleanName(v: unknown): string {
  return String(v ?? "")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface VaultMember {
  /** The person's Immich user id. */
  userId: string;
  name: string;
  /** The owner's own Immich account (the folder's owner in Immich). */
  owner?: boolean;
  /** Hearth's person, when Hearth invited them. */
  personId?: string;
}

export interface VaultActivity {
  /** Who added them (their name), or undefined when Immich does not say. */
  who?: string;
  photos: number;
  videos: number;
  /** When the newest of them was added (ISO). */
  at: string;
}

export interface VaultFolder {
  /** Hearth's id for the folder. */
  id: string;
  /** The Immich shared album behind it. */
  albumId: string;
  name: string;
  color: VaultColor;
  status: "active" | "done";
  /** The everyday folder people save to when no event is on. */
  isDefault?: boolean;
  /** The cover photo's Immich id. */
  coverId?: string;
  photos: number;
  videos: number;
  members: VaultMember[];
  latest?: VaultActivity;
  createdAt: string;
  doneAt?: string;
  /** When anything was last added (ISO), for ordering. */
  lastAddedAt?: string;
  /** Who made it from Hearth Camera (their name); absent when the owner made it. */
  madeBy?: string;
  /** Copied to a drive for Studio and the TV, kept in step. */
  copy?: VaultCopy;
}

export interface VaultCopy {
  rootId: string;
  /** Inside the drive: "Shared Vault/<folder>". */
  path: string;
  /** On this machine, for the TV app's library and for Plex's by-hand steps. */
  hostPath: string;
  files: number;
  bytes: number;
  lastSyncAt?: string;
  problem?: string;
}

export interface VaultInvite {
  id: string;
  personId: string;
  folderId: string;
  folderName: string;
  createdAt: string;
  expiresAt: string;
  status: "pending" | "used" | "expired" | "cancelled";
}

export interface VaultPerson {
  id: string;
  name: string;
  status: "invited" | "active" | "removed";
  /** Their Immich user id once they joined. */
  userId?: string;
  quotaGB: number;
  /** What they have uploaded, in bytes (Immich's count). */
  usedBytes?: number;
  /** The folders they are in (Hearth folder ids). */
  folderIds: string[];
  /** When they last added something (ISO). */
  lastActiveAt?: string;
  createdAt: string;
  /** They joined on an iPhone: Hearth moves their Hearth Shared album into their folder. */
  iphone?: { lastSyncAt?: string; problem?: string };
}

/** Immich's feature level for resumable uploads (Immich 4.0): long videos through the tunnel. */
export const VAULT_RESUMABLE_LEVEL = 5;

export interface SharedVaultView {
  /** The Immich Shared Vault keeps photos in; undefined until there is one with a key. */
  immich?: { serviceId: string; name: string };
  /** Why Immich could not be read just now (shown, never a crash). */
  problem?: string;
  /** The address invite links open; undefined until outside access is set up. */
  inviteBase?: string;
  /** The drive Immich keeps photos on, as Immich reports it. */
  disk?: { usedPercent: number; available?: string };
  /**
   * Immich is older than 4.0: phones can't send videos over 100 MB through the tunnel (they need
   * its resumable uploads). Updating Immich is a plan the owner approves.
   */
  immichOld?: { version: string };
  folders: VaultFolder[];
  people: VaultPerson[];
  invites: VaultInvite[];
}

export interface VaultItem {
  id: string;
  type: "photo" | "video";
  /** The file's own name (Immich keeps it). */
  name: string;
  /** Its readable name ("2026-12-15 Tue 4.53pm · Alex · Mindy and Sam.jpg"), or the owner's. */
  title: string;
  /** The owner named it. */
  named?: boolean;
  takenAt?: string;
  addedAt?: string;
  /** Who shared it (their name). */
  by?: string;
  byUserId?: string;
}

export interface VaultItemPage {
  items: VaultItem[];
  next?: number;
}

/** A new invite: the link is shown once, Hearth keeps only a hash of its token. */
export interface VaultInviteMade {
  invite: VaultInvite;
  person: VaultPerson;
  /** The link to send (invites are made only once outside access is set up). */
  link: string;
  /** The ready-made message with the link. */
  message: string;
}

/** Immich operations Shared Vault plans (app-immich-control). */
export const VAULT_OPS = [
  "vault-folder-create",
  "vault-folder-rename",
  "vault-folder-cover",
  "vault-folder-delete",
  "vault-member-add",
  "vault-member-remove",
  "vault-person-remove",
  "vault-quota",
  "vault-items-delete",
] as const;
/** Photos and videos one delete step holds. */
export const VAULT_DELETE_CHUNK = 500;

/** A file in the vault, for Free up space. */
export interface VaultFile {
  id: string;
  type: "photo" | "video";
  name: string;
  bytes: number;
  folderId: string;
  folderName: string;
  by?: string;
  byUserId?: string;
  takenAt?: string;
  addedAt?: string;
}

/** Free up space: what the vault holds, by person and folder, its biggest files and duplicates. */
export interface VaultSpace {
  /** Immich's disk (used and size, in bytes), when Immich says. */
  disk?: { used: number; size: number };
  totalBytes: number;
  people: { userId: string; name: string; bytes: number; files: number }[];
  folders: { id: string; name: string; bytes: number; files: number }[];
  /** Every file in the vault's folders, biggest first (at most 5000 are read). */
  files: VaultFile[];
  /** Groups of the same picture Immich found (the first one is the one to keep). */
  duplicates: string[][];
  /** More than the 5000 Hearth reads at once. */
  partial?: boolean;
}
export type VaultOp = (typeof VAULT_OPS)[number];

/**
 * What a person's app may do in Immich with the key it gets when they join: upload, see the
 * folders they are in (photos, videos, who shared them, their pictures), like and comment on them
 * (the folder's activity), and delete what they shared (removing it from their phone folder).
 * Nothing else: no settings, no other people's libraries, no admin. Immich itself limits every
 * one of these to the albums the person is in.
 */
export const VAULT_APP_PERMISSIONS = [
  "asset.upload",
  "asset.read",
  "asset.view",
  "asset.download",
  "asset.delete",
  "album.read",
  "albumAsset.create",
  "activity.read",
  "activity.create",
  "activity.delete",
  "activity.statistics",
  "userProfileImage.read",
] as const;

/**
 * The key Hearth keeps for a person who joined on an iPhone: it reads the Hearth Shared album the
 * Immich app makes from their phone, and adds what arrives to their folder. Nothing else.
 */
export const VAULT_IPHONE_PERMISSIONS = ["album.read", "asset.read", "albumAsset.create"] as const;

/** The phone album an iPhone shares from (Immich's album sync makes one of the same name). */
export const VAULT_IPHONE_ALBUM = "Hearth Shared";

/**
 * What the invite page shows once, after an iPhone accepts: how to sign in to the Immich app.
 * The password is theirs (their own Immich account); Hearth never keeps it.
 */
export interface VaultIphoneJoined {
  server: string;
  email: string;
  password: string;
  name: string;
  folder: { albumId: string; name: string };
}

/**
 * Shared Vault's outside access: a tunnel on the owner's own Cloudflare account that reaches the
 * invite page and Immich, and nothing else. Hearth keeps what it made so it can take it away.
 */
/**
 * Whether an address chosen for outside access is already in use (looked up over public DNS and
 * asked over HTTPS): free; covered only by the domain's wildcard (*.example.com) with nothing
 * answering there; in use (its own address, or something answered); or it couldn't be checked.
 */
export type VaultNameCheck =
  | { host: string; state: "free" }
  | { host: string; state: "wildcard"; zone: string }
  | { host: string; state: "in-use"; what?: string }
  | { host: string; state: "unknown" };

/** The two addresses for outside access, each checked (or suggested). */
export interface VaultNamesCheck {
  join: VaultNameCheck;
  photos: VaultNameCheck;
}

/** In plain words, for the setup form and the plan. */
export function vaultNameWarning(c: VaultNameCheck, role: "join" | "photos"): string | undefined {
  const keep =
    role === "photos"
      ? "Choose another name, or continue only if that is Immich."
      : "Choose another name, or continue only if nothing you use is there.";
  switch (c.state) {
    case "free":
      return undefined;
    case "in-use":
      return `${c.host} already reaches something${c.what ? ` (${c.what})` : ""}. Shared Vault would take it over. ${keep}`;
    case "wildcard":
      return `${c.host} has no address of its own, but your *.${c.zone} record sends it to your home. Nothing answered there from Hearth, so it looks free. If one of your apps uses this name, choose another.`;
    case "unknown":
      return `Hearth couldn't check whether ${c.host} is in use (public DNS didn't answer). Continue only if you're sure nothing uses it.`;
  }
}

export interface VaultTunnelState {
  accountId: string;
  zoneId: string;
  /** The domain ("example.com"). */
  zone: string;
  tunnelId: string;
  /** The invite page's address ("join.example.com"). */
  joinHost: string;
  /** Immich's address, which joined phones upload to ("photos.example.com"). */
  photosHost: string;
  /** DNS records Hearth made (it removes only these). */
  records: string[];
  at: string;
  /**
   * Set up only part way, or Cloudflare still listed the tunnel after turning it off: kept so that
   * turning it off can remove what Hearth made. Invite links and phones don't use it.
   */
  partial?: boolean;
}

/** The ops a Cloudflare plan (app-cloudflare-control) carries for Shared Vault. */
export const CLOUDFLARE_OPS = ["vault-tunnel-up", "vault-tunnel-down"] as const;
export type CloudflareOp = (typeof CLOUDFLARE_OPS)[number];

/** The tunnel app's own Compose project (cloudflared, reading the token Hearth wrote). */
export const VAULT_TUNNEL_PROJECT = "hearth-vault-tunnel";
/** cloudflared's release the tunnel app runs (cloudflare/cloudflared on Docker Hub). */
export const VAULT_TUNNEL_IMAGE = "cloudflare/cloudflared:2026.12.2";

/** An address under the domain: letters, digits and dashes, then the domain itself. */
export function vaultHostOk(host: string, zone: string): boolean {
  const h = host.toLowerCase();
  const z = zone.toLowerCase();
  if (!h.endsWith(`.${z}`)) return false;
  const label = h.slice(0, -(z.length + 1));
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);
}

/** The phone or computer an invite is opened on (the page shows only its steps). */
export type VaultDevice = "android" | "iphone" | "computer";

export function vaultDeviceOf(userAgent: string | undefined): VaultDevice {
  const ua = userAgent ?? "";
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua)) return "iphone";
  return "computer";
}

/** What the invite page shows: never anything secret, and nothing about other people. */
export interface VaultJoinInfo {
  status: "ready" | "used" | "expired" | "cancelled";
  /** The owner's first name, for "Alex invited you". */
  owner: string;
  person: string;
  folder: string;
}

/**
 * What a person's app gets once, when it accepts the invite: where the photos are (the outside
 * address of Immich) and a key limited to VAULT_APP_PERMISSIONS for their own Immich account.
 */
export interface VaultJoined {
  server: string;
  apiKey: string;
  /**
   * The app's own key for the invite page's folder routes (make a folder from the camera, choose
   * who sees it). Hearth keeps only its SHA-256; it is not an Immich key.
   */
  appKey: string;
  userId: string;
  name: string;
  folder: { albumId: string; name: string };
}

/** A folder as a person's app sees it (Hearth Camera asks the invite page with its app key). */
export interface VaultAppFolder {
  albumId: string;
  name: string;
  color: VaultColor;
  done: boolean;
  isDefault: boolean;
  /** This person made it from the camera, so they choose who sees it. */
  mine: boolean;
}

export interface VaultAppPerson {
  /** Their Immich user id. */
  userId: string;
  name: string;
}

/** "Who can see this": who is in a folder, and who else the person could add. */
export interface VaultAppPeople {
  members: VaultAppPerson[];
  others: VaultAppPerson[];
  /**
   * In the folder but not someone in Shared Vault (the owner added them in Immich): shown, never
   * changed from the camera.
   */
  fixed: VaultAppPerson[];
}

/** Folders one person may make from the camera in a day. */
export const VAULT_APP_FOLDERS_PER_DAY = 10;

/** The message sent with an invite. */
export function vaultInviteMessage(owner: string, folder: string, link: string): string {
  return `${owner} invited you to ${folder}. Tap to join: ${link}`;
}

/** "Mindy added 12 photos, 2 hours ago" without the time part (the panel adds it). */
export function vaultActivityWords(a: Pick<VaultActivity, "who" | "photos" | "videos">): string {
  const parts = [
    a.photos ? `${a.photos} photo${a.photos === 1 ? "" : "s"}` : "",
    a.videos ? `${a.videos} video${a.videos === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  return `${a.who ?? "Someone"} added ${parts.join(" and ") || "nothing"}`;
}

/** Active folders first (newest activity first), then finished ones (most recently finished first). */
export function sortVaultFolders(list: VaultFolder[]): VaultFolder[] {
  const time = (f: VaultFolder) => Date.parse(f.lastAddedAt ?? f.createdAt) || 0;
  return [...list].sort((a, b) => {
    if (a.status !== b.status) return a.status === "active" ? -1 : 1;
    if (a.status === "done")
      return (Date.parse(b.doneAt ?? "") || 0) - (Date.parse(a.doneAt ?? "") || 0);
    if (a.isDefault !== b.isDefault) return a.isDefault ? 1 : -1;
    return time(b) - time(a);
  });
}

/* ---------- Readable names (shown in Hearth; Immich keeps each file's own name) ---------- */

/** The longest name the owner may give a photo or video. */
export const VAULT_ITEM_NAME_MAX = 120;

/**
 * "What it is", from what Immich found on the owner's own machine: the people it recognised,
 * else the place, else just Photo or Video. No cloud AI.
 */
export function vaultWhatItIs(p: {
  people?: readonly string[];
  place?: string;
  type: "photo" | "video";
}): string {
  const people = [...new Set((p.people ?? []).map((n) => n.trim()).filter(Boolean))];
  if (people.length === 1) return people[0]!;
  if (people.length === 2) return `${people[0]} and ${people[1]}`;
  if (people.length > 2) return `${people[0]}, ${people[1]} and ${people.length - 2} more`;
  if (p.place?.trim()) return p.place.trim();
  return p.type === "video" ? "Video" : "Photo";
}

/** A video's length, "0:42" or "1:05:10", from Immich's "00:00:42.123". */
export function vaultLength(duration: string | undefined): string | undefined {
  const m = /^(\d+):(\d{2}):(\d{2})/.exec(duration ?? "");
  if (!m) return undefined;
  const [h, min, s] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (!h && !min && !s) return undefined;
  return h
    ? `${h}:${String(min).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${min}:${String(s).padStart(2, "0")}`;
}

/**
 * A file's readable name: "2026-12-15 Sat 4.53pm · Jon · Cutting the cake.jpg", videos with their
 * length, "2026-12-15 Sat 5.02pm · Mindy · Lakeside (0:42).mp4". In the given time zone (Hearth's
 * own when left out).
 */
export function vaultReadableName(
  p: {
    takenAt?: string;
    by?: string;
    what: string;
    /** The original file's name, for its extension. */
    file?: string;
    length?: string;
  },
  timeZone?: string,
): string {
  const ext = /\.([A-Za-z0-9]{1,5})$/.exec(p.file ?? "")?.[1]?.toLowerCase();
  const parts: string[] = [];
  const at = p.takenAt ? new Date(p.takenAt) : undefined;
  if (at && !Number.isNaN(at.getTime())) {
    const f = new Intl.DateTimeFormat("en-GB", {
      ...(timeZone ? { timeZone } : {}),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).formatToParts(at);
    const v = (t: string) => f.find((x) => x.type === t)?.value ?? "";
    const hour = Number(v("hour")) || 12;
    const pm = v("dayPeriod").toLowerCase().startsWith("p");
    parts.push(
      `${v("year")}-${v("month")}-${v("day")} ${v("weekday")} ${hour}.${v("minute")}${pm ? "pm" : "am"}`,
    );
  }
  if (p.by?.trim()) parts.push(p.by.trim());
  parts.push(p.what + (p.length ? ` (${p.length})` : ""));
  return parts.join(" · ") + (ext ? `.${ext}` : "");
}

/* ---------- Events: the everyday folder grouped by time and place (shown in Hearth only) ---------- */

/** A photo or video as event grouping reads it. */
export interface VaultMoment {
  id: string;
  takenAt: string;
  /** The town Immich found from its location, when it had one. */
  place?: string;
  /** Taken by a camera (it has camera details); screenshots and saved images don't. */
  camera: boolean;
}

export interface VaultEvent {
  /** Stable while its first photo stays: "ev-<that photo's id>". */
  id: string;
  kind: "event" | "everyday" | "saved";
  /** "Dec 15 Tue · Lakeside", "Dec 15 Tue · Evening", "Everyday · December", "Screenshots and saved". */
  name: string;
  year: number;
  start: string;
  end: string;
  ids: string[];
}

/** A gap this long starts a new event. */
export const VAULT_EVENT_GAP_MS = 4 * 3_600_000;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function localParts(iso: string, timeZone?: string) {
  const f = new Intl.DateTimeFormat("en-US", {
    ...(timeZone ? { timeZone } : {}),
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    hourCycle: "h23",
    weekday: "short",
  }).formatToParts(new Date(iso));
  const v = (t: string) => f.find((x) => x.type === t)?.value ?? "";
  return {
    year: Number(v("year")),
    month: Number(v("month")) - 1,
    day: Number(v("day")),
    hour: Number(v("hour")) % 24,
    weekday: DAYS.indexOf(v("weekday")),
  };
}

const partOfDay = (h: number) =>
  h < 5 ? "Night" : h < 12 ? "Morning" : h < 17 ? "Afternoon" : h < 21 ? "Evening" : "Night";

/**
 * Groups a folder's photos into events: a gap of four hours starts a new one. An event of a single
 * photo joins "Everyday · <Month>"; screenshots and saved images go to their own group. Events are
 * named "<Mon DD Day> · <place>" (the place most of them share), or by time of day without one.
 */
export function vaultEvents(moments: readonly VaultMoment[], timeZone?: string): VaultEvent[] {
  const timed = moments
    .filter((m) => !Number.isNaN(Date.parse(m.takenAt)))
    .sort((a, b) => Date.parse(a.takenAt) - Date.parse(b.takenAt));
  const saved = timed.filter((m) => !m.camera);
  const runs: VaultMoment[][] = [];
  for (const m of timed.filter((x) => x.camera)) {
    const last = runs.at(-1);
    if (last && Date.parse(m.takenAt) - Date.parse(last.at(-1)!.takenAt) <= VAULT_EVENT_GAP_MS)
      last.push(m);
    else runs.push([m]);
  }
  const out: VaultEvent[] = [];
  const everyday = new Map<string, VaultMoment[]>();
  for (const run of runs) {
    const first = run[0]!;
    const p = localParts(first.takenAt, timeZone);
    if (run.length === 1) {
      const key = `${p.year}-${p.month}`;
      everyday.set(key, [...(everyday.get(key) ?? []), first]);
      continue;
    }
    const places = new Map<string, number>();
    for (const m of run) if (m.place) places.set(m.place, (places.get(m.place) ?? 0) + 1);
    const place = [...places].sort((a, b) => b[1] - a[1])[0]?.[0];
    out.push({
      id: `ev-${first.id}`,
      kind: "event",
      name: `${MONTHS[p.month]} ${p.day} ${DAYS[p.weekday]} · ${place ?? partOfDay(p.hour)}`,
      year: p.year,
      start: first.takenAt,
      end: run.at(-1)!.takenAt,
      ids: run.map((m) => m.id),
    });
  }
  for (const [, list] of everyday) {
    const p = localParts(list[0]!.takenAt, timeZone);
    out.push({
      id: `ev-${list[0]!.id}`,
      kind: "everyday",
      name: `Everyday · ${MONTH_NAMES[p.month]}`,
      year: p.year,
      start: list[0]!.takenAt,
      end: list.at(-1)!.takenAt,
      ids: list.map((m) => m.id),
    });
  }
  if (saved.length)
    out.push({
      id: "ev-saved",
      kind: "saved",
      name: "Screenshots and saved",
      year: localParts(saved.at(-1)!.takenAt, timeZone).year,
      start: saved[0]!.takenAt,
      end: saved.at(-1)!.takenAt,
      ids: saved.map((m) => m.id),
    });
  // Newest first, the saved group last.
  return out.sort((a, b) =>
    a.kind === "saved" ? 1 : b.kind === "saved" ? -1 : Date.parse(b.start) - Date.parse(a.start),
  );
}

/** A folder's events as the panel shows them: the owner's names, a cover, and a likely match. */
export interface VaultEventView extends Omit<VaultEvent, "ids"> {
  count: number;
  coverId: string;
  /** The owner named it. */
  named?: boolean;
  /** Another folder with photos from the same time ("Looks like Lake trip"). */
  looksLike?: { folderId: string; name: string };
  ids: string[];
}
