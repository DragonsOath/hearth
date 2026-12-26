/**
 * Admin rights for Ember (Settings, Security): one switch that sets up Hearth's admin helper (the
 * elevated executor, docs/ELEVATED_EXECUTOR.md) without a terminal. The owner proves it is them
 * with a passkey, then types their computer's password once; Hearth uses it only to run its own
 * bundled setup through sudo and forgets it. Nothing here grants anything: these are the shapes
 * the page and the server share.
 */

/** What the helper may do, in groups the owner can read. Each change still needs their approval and passkey. */
export type RightsGroup = "files" | "drive-read" | "drive-tests" | "software" | "raid";

export interface RightsGroupInfo {
  id: RightsGroup;
  /** On the switch's own list, in plain words. */
  label: string;
  hint: string;
  /** The helper's operations this group switches on together. */
  operations: readonly string[];
  /** Acts inside folders: needs at least one in the list. */
  needsFolders?: boolean;
  /** Part of the scope Hearth suggests the first time. */
  byDefault: boolean;
}

export const RIGHTS_GROUPS: readonly RightsGroupInfo[] = [
  {
    id: "files",
    label: "Change files and Compose projects in your folders",
    hint: "Write, move, copy and remove files, set their permissions, start and stop Compose projects, and undo any of it. Only inside the folders listed.",
    operations: [
      "file.write",
      "file.restore",
      "file.permissions",
      "file.remove",
      "file.rename",
      "file.copy",
      "dir.create",
      "dir.remove",
      "compose.apply",
      "compose.down",
      "revert",
    ],
    needsFolders: true,
    byDefault: true,
  },
  {
    id: "drive-read",
    label: "Read drive health",
    hint: "Reads each drive's own health report (SMART). Changes nothing.",
    operations: ["drive.health.read", "drive.health.list"],
    byDefault: true,
  },
  {
    id: "drive-tests",
    label: "Test drives and watch them",
    hint: "Start a drive's self-test, run a read-only speed test, and set up drive monitoring.",
    operations: ["drive.test", "drive.speed", "drive.monitor"],
    byDefault: false,
  },
  {
    id: "software",
    label: "Install Docker and Tailscale",
    hint: "From Docker's and Tailscale's own package sources, when a plan needs them.",
    operations: ["docker.install", "tailscale.install"],
    byDefault: false,
  },
  {
    id: "raid",
    label: "Manage RAID arrays",
    hint: "Software RAID, ZFS, Btrfs and SnapRAID: add or replace a drive, scrub, grow, create.",
    operations: [
      "raid.member",
      "raid.sync",
      "raid.speed",
      "raid.grow",
      "raid.create",
      "zfs.member",
      "zfs.scrub",
      "zfs.clear",
      "zfs.grow",
      "zfs.create",
      "btrfs.member",
      "btrfs.scrub",
      "btrfs.balance",
      "btrfs.clear",
      "btrfs.create",
      "snapraid.run",
      "storage.read",
    ],
    byDefault: false,
  },
];

/** What the owner chose the helper may do: folders, groups of operations, and system services. */
export interface RightsScope {
  roots: string[];
  groups: RightsGroup[];
  /** systemd units it may start, stop and restart (like caddy.service). */
  units: string[];
}

/** Something Ember (or a running plan step) asked the owner: "Give me admin rights?" */
export interface RightsRequest {
  id: string;
  /** Why, in plain words: what Ember was doing. */
  reason: string;
  /** Where it was asked, so the card shows there and the work carries on there. */
  surface: "lair" | "war-room" | "council" | "plan";
  conversationId?: string;
  /** Council: the room. */
  roomId?: string;
  /** A running plan step that waits for the answer. */
  jobId?: string;
  step?: number;
  /** A folder or group the work needs, offered ready-ticked on the switch. */
  want?: { root?: string; group?: RightsGroup; unit?: string };
  createdAt: string;
  /** A waiting plan step gives up then, changing nothing. */
  until?: string;
  status: "waiting" | "granted" | "declined";
  decidedAt?: string;
  /** The owner turned admin rights on from this question's own Yes: it carries on by itself. */
  answered?: boolean;
  /** The conversation was already told to carry on (once). */
  continued?: boolean;
}

/** Why the switch can't be used on this Hearth, with the one thing that fixes it. */
export interface RightsBlock {
  kind:
    | "not-linux"
    | "container"
    | "locked-service"
    | "no-sudo"
    | "no-service"
    | "no-helper-build"
    | "not-admin";
  /** One plain sentence. */
  title: string;
  detail: string;
  /** A command to run once at the computer, when that is the fix. */
  command?: string;
}

export interface RightsPasskey {
  name: string;
  /** The end of its id, as Settings, Security shows it. */
  idEnd: string;
  addedAt: string;
  /** Works at the address Hearth is open at right now. */
  here: boolean;
}

export interface AdminRightsView {
  /**
   * on: the helper is installed, answering, and Hearth uses it. off: not installed. paused:
   * installed, but switched off in Hearth (nothing is asked of it). problem: installed but not
   * usable (its own check failed, or it is not answering).
   */
  state: "on" | "off" | "paused" | "problem";
  /** In plain words, for the line under the switch. */
  summary: string;
  /** Set when the switch can't work on this Hearth (Windows, Docker, a locked service). */
  blocked?: RightsBlock;
  /** The account whose password is asked for ("your computer's password"), and the computer. */
  account: string;
  computer: string;
  /** False when this account may already use sudo without a password (nothing is typed). */
  needsPassword: boolean;
  /** The owner's passkeys in Hearth: a tap of one starts every change here. */
  passkeys: RightsPasskey[];
  /** Passkeys the helper trusts to approve its changes (when it is installed). */
  trusted?: { name: string; idEnd: string }[];
  /** What the helper may do now (when installed). */
  scope?: RightsScope & {
    /** Operations switched on that belong to no group (set at the terminal). */
    otherOperations: string[];
    auditLog?: string;
  };
  /** What Hearth suggests the first time: the folders it already manages, drive health reads. */
  suggested: RightsScope;
  /** Too many wrong passwords: no more tries until then. */
  lockedUntil?: string;
  /** Asked by Ember or a waiting plan step, newest first. */
  requests: RightsRequest[];
  /** The problems the helper reported about its own setup. */
  problems?: string[];
}

/** What a change here will do, shown before the passkey tap. */
export type RightsAction = "on" | "change" | "remove" | "repair";

/**
 * Ember's own words when she needs admin rights (the owner's wording, 12-25): the reason, the
 * question, and up front that the computer's password will be asked for once.
 */
export function adminRightsQuestion(reason: string): string {
  const why = adminRightsReason(reason);
  return `I need admin rights for this: ${why}. Give me admin rights? You'll be asked for your computer's password once.`;
}

/** The longest reason kept or shown. */
export const ADMIN_RIGHTS_REASON_MAX = 300;

/**
 * A reason as it is shown: at most 300 characters, without the full stops and spaces at its end
 * (the sentence around it supplies them). One pass from the end, so however long or oddly
 * spaced the text an agent sends, the work is proportional to its length.
 */
export function adminRightsReason(reason: string): string {
  const text = reason.slice(0, ADMIN_RIGHTS_REASON_MAX);
  let start = 0;
  let end = text.length;
  const space = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r";
  while (start < end && space(text.charAt(start))) start++;
  while (end > start && (text.charAt(end - 1) === "." || space(text.charAt(end - 1)))) end--;
  return text.slice(start, end);
}

/** The same note beside the switch in Settings. */
export const ADMIN_RIGHTS_PASSWORD_NOTE = "You'll be asked for your computer's password once.";

/** Where Yes goes: the switch itself, highlighted, remembering what asked and where to return. */
export function adminRightsHref(request?: { id: string }, from?: string): string {
  const q: string[] = [];
  if (request) q.push(`ask=${encodeURIComponent(request.id)}`);
  if (from && from.startsWith("/") && !from.startsWith("//"))
    q.push(`from=${encodeURIComponent(from)}`);
  return `/settings${q.length ? `?${q.join("&")}` : ""}#admin-rights`;
}

/**
 * A line an agent without Hearth's tools (a Council seat) writes to ask for admin rights. Read
 * by the server (council/service.ts), which then asks the owner; the line grants nothing.
 */
export const ADMIN_RIGHTS_MARKER = /^[ \t]*ADMIN RIGHTS NEEDED:[ \t]*(.{3,300})$/m;
export function adminRightsMarker(reply: string): string | undefined {
  return ADMIN_RIGHTS_MARKER.exec(reply)?.[1]?.trim();
}
