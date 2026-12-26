import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import {
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  type AuthenticationResponseJSON,
} from "@simplewebauthn/server";
import {
  RIGHTS_GROUPS,
  type AdminRightsView,
  type RightsAction,
  type RightsBlock,
  type RightsGroup,
  type RightsRequest,
  type RightsScope,
} from "@dragon-control/core";
import type { RequestOrigin } from "../auth/service";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import { recordAudit } from "../store/audit";
import { ConflictError, InvalidRequestError, NotFoundError } from "../store/errors";
import { getSetting, setSetting } from "../store/settings";
import {
  classifySudo,
  findSudo,
  realSudo,
  sudoNeedsPassword,
  type SudoOutcome,
  type SudoRunner,
} from "./admin-rights-sudo";
import { PRIVILEGE_PATHS } from "../elevated/executor";
import type { OwnerKey } from "../elevated/protocol";
import { RIGHTS_OFF_SUMMARY, type Elevation, type RightsGate } from "./elevation";
import { ownerKeyOf, type PasskeyRow } from "./root-passkeys";

/**
 * Admin rights for Ember: the owner's one switch (Settings, Security) that sets up, pauses and
 * removes the elevated executor without a terminal. Like Cockpit's "Administrative access": the
 * owner proves they are this computer's administrator once, with its own password, and Hearth
 * uses that only to run its bundled setup script through sudo.
 *
 * What keeps this safe:
 * - Hearth still never runs as root. sudo runs one fixed script (deploy/linux/install-elevation.sh
 *   from this release) with arguments built here from checked values, then exits.
 * - Only the owner, in Hearth: a signed-in owner session (no access key, no AI), then a tap of
 *   one of their passkeys over exactly this change, then the password. A stolen session can do
 *   none of it, and each password try needs its own tap.
 * - The password is bytes on sudo's standard input and nothing else: never stored, logged,
 *   audited, put in a plan, an argument or the environment, and never near an AI. See
 *   admin-rights-sudo.ts.
 * - Turning the switch on only makes the helper available. Every change it makes is still a step
 *   of a plan the owner approved, signed by their passkey, checked by the helper itself.
 * - Ember can ask ("Give me admin rights?"), never answer: nothing here is an AI tool except the
 *   question, and the routes are on her never-list (agent/hearth-api.ts).
 */

/** How long a passkey tap is good for (time to type a password on a phone). */
export const TICKET_MS = 5 * 60_000;
/** Wrong computer passwords allowed in a quarter of an hour, then no more tries until it passes. */
export const MAX_WRONG = 2;
export const WRONG_WINDOW_MS = 15 * 60_000;
/**
 * The admin helper checks a passkey's signature with Node's own crypto (ES256, EdDSA, RS256).
 * A passkey of another kind can sign in to Hearth but can't approve an admin step.
 */
const UNCHECKABLE_PASSKEY =
  "That passkey is of a kind the admin helper can't check yet, so it couldn't approve admin steps. Use another passkey (add one in Passkeys, further down this page). Nothing was changed.";
/** After a No, how long before the same conversation may ask again. */
export const ASK_AGAIN_MS = 10 * 60_000;
/** How long a running plan step waits for the owner's answer. */
export const ASK_WAIT_MS = 15 * 60_000;

const MAX_ROOTS = 12;
const MAX_UNITS = 12;
const UNIT = /^[A-Za-z0-9][A-Za-z0-9@._-]*\.(service|socket|timer|target|path|mount)$/;
const SERVICE = /^[a-z0-9][a-z0-9-]*$/;

/** System folders the switch never takes whole (a narrower one inside, like /etc/caddy, is fine). */
const NEVER_WHOLE = new Set([
  "/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib32",
  "/lib64",
  "/boot",
  "/dev",
  "/proc",
  "/sys",
  "/run",
  "/root",
  "/var",
  "/home",
  "/tmp",
]);
/** ...and trees it never takes any part of. */
const NEVER_INSIDE = ["/proc", "/sys", "/dev", "/run", "/boot", "/usr", "/bin", "/sbin", "/lib"];

const under = (p: string, root: string) => p === root || p.startsWith(`${root}/`);

/** The files the checks read, so tests can describe a machine without being one. */
export interface Probe {
  exists(p: string): boolean;
  read(p: string): string | undefined;
  isDir(p: string): boolean;
  real(p: string): string | undefined;
  /** A file's SHA-256, in hexadecimal. */
  sha256(p: string): string | undefined;
}

/** The two files of its own Hearth reads to see how it was started. */
const PROC_FILES: readonly string[] = ["/proc/self/cgroup", "/proc/self/status"];

/**
 * How Hearth looks at the machine for this switch. `read` and `sha256` open only files on a
 * short allowlist: the two /proc entries above and the ones `own` names (this release's setup
 * script, the helper build, Node.js itself). Any other path, however it is spelled (a "..", a
 * link to somewhere else), is simply not on the list and is never opened; a listed name that
 * turns out to be a link or a folder is refused too.
 */
export function fileProbe(own: () => readonly string[] = () => []): Probe {
  /** The listed file `p` names (the list's own copy of the name, never the caller's), or none. */
  const listed = (p: string): string | undefined => {
    const file = [...PROC_FILES, ...own()].find((f) => f === p);
    if (file === undefined) return undefined;
    try {
      return lstatSync(file).isFile() ? file : undefined;
    } catch {
      return undefined;
    }
  };
  return {
    exists: (p) => existsSync(p),
    read: (p) => {
      const file = listed(p);
      if (file === undefined) return undefined;
      try {
        return readFileSync(file, "utf8");
      } catch {
        return undefined;
      }
    },
    isDir: (p) => {
      try {
        return statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
    real: (p) => {
      try {
        return realpathSync(p);
      } catch {
        return undefined;
      }
    },
    sha256: (p) => {
      const file = listed(p);
      if (file === undefined) return undefined;
      try {
        return createHash("sha256").update(readFileSync(file)).digest("hex");
      } catch {
        return undefined;
      }
    },
  };
}

/** With no files of a Hearth's own: enough to see how this process was started. */
export const realProbe: Probe = fileProbe();

/** The Hearth installation the helper serves: its systemd service, and whose service that is. */
export interface RightsTarget {
  service: string;
  /** A user service (installed by get.sh), not a system one. */
  user: boolean;
}

/**
 * Which systemd service this Hearth is, read from the kernel's own record of the process
 * (/proc/self/cgroup), so a renamed or second installation is never mistaken for another.
 */
export function detectTarget(
  probe: Probe,
  fallback?: { service: string; userService: boolean },
): RightsTarget | undefined {
  const cgroup = probe.read("/proc/self/cgroup") ?? "";
  for (const line of cgroup.split("\n")) {
    const at = line.lastIndexOf(":");
    if (at < 0) continue;
    const parts = line
      .slice(at + 1)
      .split("/")
      .filter(Boolean);
    const unit = [...parts].reverse().find((p) => p.endsWith(".service") && !p.startsWith("user@"));
    const name = unit?.slice(0, -".service".length);
    if (name && SERVICE.test(name))
      return { service: name, user: parts.some((p) => p.startsWith("user@")) };
  }
  if (fallback && SERVICE.test(fallback.service))
    return { service: fallback.service, user: fallback.userService };
  return undefined;
}

/** Why a folder can't be given to the helper from here, or nothing when it can. */
export function rootProblem(p: unknown, probe: Probe, own: readonly string[]): string | undefined {
  if (typeof p !== "string" || !p.startsWith("/"))
    return "Give the folder's full path, like /srv/docker.";
  if (p.length > 300) return "That path is too long.";
  // eslint-disable-next-line no-control-regex
  if (/["'\\\u0000-\u001f\u007f]/.test(p))
    return `${JSON.stringify(p)} has a character a folder here can't have.`;
  if (p === "/" || p.endsWith("/") || path.posix.normalize(p) !== p || p.split("/").includes(".."))
    return `Write ${p} as a plain full path, without a trailing slash or "..".`;
  if (NEVER_WHOLE.has(p))
    return `${p} is a whole system folder. Choose the folder inside it that your apps use (like /etc/caddy).`;
  if (NEVER_INSIDE.some((r) => under(p, r)))
    return `${p} is part of the system itself, so it stays out.`;
  // What the helper itself never touches (accounts, sudo, logins, services, cron, SSH): a folder
  // there would make it refuse everything, so it is refused here first, in plain words.
  if (PRIVILEGE_PATHS.some((d) => under(p, d) || under(d, p)))
    return `${p} holds settings that decide who is administrator on this computer or what the system runs by itself, so admin rights never include it.`;
  for (const o of own)
    if (o && (under(p, o) || under(o, p)))
      return `${p} holds Hearth itself, which admin rights never cover.`;
  if (!probe.isDir(p)) return `There is no folder ${p} on this computer.`;
  const real = probe.real(p);
  if (real && real !== p) return `${p} is a link. Its real place is ${real}; add that instead.`;
  return undefined;
}

const GROUP_IDS = RIGHTS_GROUPS.map((g) => g.id);
const groupOps = (id: RightsGroup) => RIGHTS_GROUPS.find((g) => g.id === id)!.operations;

/** The groups a set of operations switches on (a group counts only when all of it is on). */
export function groupsOf(operations: readonly string[]): {
  groups: RightsGroup[];
  other: string[];
} {
  const on = new Set(operations);
  const groups = GROUP_IDS.filter((id) => groupOps(id).every((o) => on.has(o)));
  const covered = new Set(groups.flatMap((g) => [...groupOps(g)]));
  return {
    groups,
    // unit.control follows the list of units; it is not a choice of its own.
    other: operations.filter((o) => !covered.has(o) && o !== "unit.control"),
  };
}

/** A scope the owner sent, checked: plain values only, nothing that reaches the script unread. */
export function checkScope(
  input: unknown,
  probe: Probe,
  own: readonly string[],
  first: boolean,
): RightsScope {
  const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? [...new Set(v as unknown[])] : []);
  const roots = list(b.roots);
  const units = list(b.units);
  const groups = list(b.groups);
  if (roots.length > MAX_ROOTS) throw new InvalidRequestError(`At most ${MAX_ROOTS} folders.`);
  if (units.length > MAX_UNITS)
    throw new InvalidRequestError(`At most ${MAX_UNITS} system services.`);
  for (const r of roots) {
    const why = rootProblem(r, probe, own);
    if (why) throw new InvalidRequestError(why);
  }
  for (const u of units)
    if (typeof u !== "string" || u.length > 120 || !UNIT.test(u) || /^hearth/i.test(u))
      throw new InvalidRequestError(
        `${JSON.stringify(u)} isn't a system service name like caddy.service (Hearth's own are never included).`,
      );
  for (const g of groups)
    if (!GROUP_IDS.includes(g as RightsGroup))
      throw new InvalidRequestError("That isn't something admin rights can include.");
  const scope: RightsScope = {
    roots: roots as string[],
    units: units as string[],
    groups: GROUP_IDS.filter((g) => groups.includes(g)),
  };
  if (!scope.groups.length && !scope.units.length)
    throw new InvalidRequestError("Choose at least one thing admin rights should include.");
  if (scope.groups.includes("files") && !scope.roots.length)
    throw new InvalidRequestError(
      "Changing files needs at least one folder. Add a folder, or switch that off.",
    );
  if (first && !scope.roots.length && scope.groups.includes("raid"))
    throw new InvalidRequestError(
      "The first time, managing RAID arrays needs a folder in the list too. Add one, or switch RAID on afterwards.",
    );
  return scope;
}

const base = (target: RightsTarget) => [
  "--service",
  target.service,
  ...(target.user ? ["--user-service"] : []),
];
const each = (flag: string, values: readonly string[]) => values.flatMap((v) => [flag, v]);

/** The script's arguments for a first setup. Every value was checked by checkScope. */
export function installArgs(target: RightsTarget, scope: RightsScope): string[] {
  return [
    ...base(target),
    ...each("--root", scope.roots),
    ...each("--unit", scope.units),
    "--operations",
    scope.groups.flatMap((g) => [...groupOps(g)]).join(","),
    "--no-restart",
  ];
}

/** ...for changing what an installed helper may do: only the differences. Empty when none. */
export function changeArgs(
  target: RightsTarget,
  now: { roots: readonly string[]; units: readonly string[]; operations: readonly string[] },
  next: RightsScope,
): string[] {
  const has = new Set(now.operations);
  const on = groupsOf(now.operations).groups;
  const addOps: string[] = [];
  const removeOps: string[] = [];
  for (const g of GROUP_IDS) {
    const want = next.groups.includes(g);
    if (want && !on.includes(g)) addOps.push(...groupOps(g).filter((o) => !has.has(o)));
    if (!want && on.includes(g)) {
      removeOps.push(...groupOps(g));
      // Drive health's older name goes with it.
      if (g === "drive-read" && has.has("smart.read")) removeOps.push("smart.read");
    }
  }
  const diff = [
    ...each(
      "--add-root",
      next.roots.filter((r) => !now.roots.includes(r)),
    ),
    ...each(
      "--remove-root",
      now.roots.filter((r) => !next.roots.includes(r)),
    ),
    ...each(
      "--add-unit",
      next.units.filter((u) => !now.units.includes(u)),
    ),
    ...each(
      "--remove-unit",
      now.units.filter((u) => !next.units.includes(u)),
    ),
    ...each("--add-operation", addOps),
    ...each("--remove-operation", removeOps),
  ];
  return diff.length ? [...base(target), ...diff] : [];
}

export const removeArgs = (target: RightsTarget) => [
  ...base(target),
  "--uninstall",
  "--no-restart",
];
/** Setting an installed helper up again as it is: updates its program, trusts passkeys if none are. */
export const repairArgs = (target: RightsTarget) => [...base(target), "--no-restart"];

interface Stored {
  off?: boolean;
  requests?: RightsRequest[];
}

interface Intent {
  action: RightsAction;
  args: string[];
  scope?: RightsScope;
  sessionId: string;
  needsPassword: boolean;
  /** No sudo at all: the helper is installed and only Hearth's own switch is off. */
  resume: boolean;
  /**
   * The passkey that signed this change, as the server verified it (set at the tap). On a first
   * setup it is the one passkey the helper is told to trust: never a list read back from disk.
   */
  signedBy?: OwnerKey;
}

export interface ApplyResult {
  ok: boolean;
  /** What was done, or what went wrong, in plain words. */
  message: string;
  problem?: SudoOutcome | "locked-out";
  /** The setup script's own last lines, when it stopped with a reason. */
  detail?: string;
  /** One command that fixes it, when there is one. */
  command?: string;
  view: AdminRightsView;
}

export interface RightsDeps {
  handle: DbHandle;
  elevation: Elevation;
  /** Hearth's release folder (the script and the built helper come from it). */
  appDir: string;
  /** Hearth's own folders, which admin rights never cover. */
  ownDirs?: string[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  sudo?: SudoRunner;
  probe?: Probe;
  /** From install.json, when the kernel's record does not say which service this is. */
  fallbackTarget?: { service: string; userService: boolean };
  /** Writes the owner's current passkeys where the setup step reads them. */
  exportPasskeys?: () => Promise<void>;
  /** The folders Hearth already manages (homelab folders, where Compose projects live). */
  suggestedRoots?: () => Promise<string[]>;
  /** Tests and demos: how a stored passkey becomes the key the helper is told to trust. */
  keyOf?: (row: PasskeyRow) => OwnerKey | undefined;
  /** Tests: the setup script and helper fingerprint, instead of reading them from `appDir`. */
  sealed?: { script: string; helperSha: string; nodeSha?: string };
  /** After a setup: how Hearth reaches the helper (a stand-in in tests and demos). */
  connect?: () => void;
  account?: string;
  computer?: string;
  now?: () => number;
  waitMs?: number;
  onChange?: () => void;
}

export class AdminRights {
  private stored: Stored = {};
  private loaded = false;
  private readonly challenges = new Map<string, { intent: Intent; exp: number }>();
  private readonly tickets = new Map<string, { intent: Intent; exp: number }>();
  private readonly wrong: number[] = [];
  private readonly waiters = new Map<
    string,
    { resolve: (r: Awaited<ReturnType<RightsGate>>) => void; timer: NodeJS.Timeout }
  >();
  private busy = false;
  /** sudo said this account may not become administrator (shown until a try works). */
  private notAdmin = false;
  private passwordless?: { at: number; needs: boolean };
  /**
   * The setup script's text and the helper program's fingerprint, as they were when this Hearth
   * started. Root is only ever given these: Hearth's folder belongs to Hearth's account, so a
   * file changed there while Hearth runs (by anything running as that account) is never used.
   */
  private read?: { script: string; helperSha: string; nodeSha?: string };
  private files?: Probe;
  private offered?: { at: number; scope: RightsScope };

  constructor(private d: RightsDeps) {}

  /** What the server learns after this is made (where Hearth is installed, its passkey list). */
  use(more: Partial<Omit<RightsDeps, "handle" | "elevation">>) {
    this.d = { ...this.d, ...more };
  }

  private now() {
    return this.d.now?.() ?? Date.now();
  }
  private get probe() {
    return (
      this.d.probe ?? (this.files ??= fileProbe(() => [this.script, this.built, process.execPath]))
    );
  }
  private get platform() {
    return this.d.platform ?? process.platform;
  }
  private get env() {
    return this.d.env ?? process.env;
  }
  private get account() {
    if (this.d.account) return this.d.account;
    try {
      return os.userInfo().username;
    } catch {
      return "Hearth's account";
    }
  }
  private get script() {
    return path.posix.join(
      this.d.appDir.replaceAll("\\", "/"),
      "deploy/linux/install-elevation.sh",
    );
  }

  /** Reads the switch and the waiting questions back after a start. */
  async load() {
    if (this.loaded) return;
    this.loaded = true;
    this.stored = (await getSetting(this.d.handle.db, "admin_rights")) ?? {};
    this.d.elevation.setOff(this.stored.off === true);
    // A plan step that was waiting ended with the restart (its plan was interrupted).
    const before = this.stored.requests ?? [];
    const kept = before.filter((r) => !(r.surface === "plan" && r.status === "waiting"));
    if (kept.length !== before.length) await this.save({ requests: kept });
  }

  /**
   * Reads the setup script and the fingerprints of the helper and Node.js, once, when Hearth
   * starts (app.ts calls it then, outside any request). Never again: what root is given later is
   * what was here at start, and no request ever makes Hearth open these files.
   */
  sealAtStart() {
    if (this.read || this.d.sealed || this.platform !== "linux") return;
    const script = this.probe.read(this.script);
    const helperSha = this.probe.sha256(this.built);
    // One argument to bash may be at most 128 KB; the script is a fraction of that.
    if (!script || !helperSha || script.length >= 100_000) return;
    // Node.js too, where it lives in the account's own folder (the helper then gets root's copy).
    const nodeSha = this.probe.sha256(process.execPath);
    this.read = { script, helperSha, ...(nodeSha ? { nodeSha } : {}) };
  }

  /** What was read at start (or handed in by a test or demo). */
  private get sealed(): { script: string; helperSha: string; nodeSha?: string } | undefined {
    return this.d.sealed ?? this.read;
  }

  private async save(change: Partial<Stored>) {
    const day = 24 * 60 * 60_000;
    const requests = (change.requests ?? this.stored.requests ?? [])
      // A question stays a day, answered or not: an old one is never answered by a later Yes.
      .filter((r) => this.now() - Date.parse(r.decidedAt ?? r.createdAt) < day)
      // The newest thirty, and always every plan step that is waiting on its answer right now.
      .filter((r, i) => i < 30 || this.waiters.has(r.id));
    this.stored = { ...this.stored, ...change, requests };
    await setSetting(this.d.handle.db, "admin_rights", this.stored);
    this.d.onChange?.();
  }

  target(): RightsTarget | undefined {
    return detectTarget(this.probe, this.d.fallbackTarget);
  }

  /** Why the switch can't work on this Hearth at all, with the one fix. */
  block(suggested?: RightsScope): RightsBlock | undefined {
    if (this.platform !== "linux")
      return this.platform === "win32"
        ? {
            kind: "not-linux",
            title: "Linux only for now",
            detail:
              "On Windows, Hearth's admin helper does one job (Storage Spaces) and is set up once in PowerShell as administrator. This switch will come to Windows later.",
            command:
              "powershell -ExecutionPolicy Bypass -File deploy\\windows\\install-elevation.ps1 -Operations storage",
          }
        : {
            kind: "not-linux",
            title: "Linux only for now",
            detail:
              "Hearth's admin helper runs on Linux. This switch will come to other systems later.",
          };
    if (this.env.HEARTH_CONTAINER === "1")
      return {
        kind: "container",
        title: "Not available while Hearth runs in Docker",
        detail:
          "The admin helper lives on the computer itself, and a container can't put it there. Hearth installed on the computer (not in Docker) has this switch.",
      };
    const target = this.target();
    if (!target)
      return {
        kind: "no-service",
        title: "Hearth isn't running as a service here",
        detail:
          "The admin helper serves a Hearth that the system starts as a service. Install Hearth with its installer, then come back to this switch.",
      };
    const command = `sudo bash ${JSON.stringify(this.script)} ${installArgs(
      target,
      suggested ?? { roots: [], units: [], groups: ["drive-read"] },
    )
      .filter((a) => a !== "--no-restart")
      .map((a) => (/^[A-Za-z0-9_.,/@:=-]+$/.test(a) ? a : JSON.stringify(a)))
      .join(" ")}`;
    if (!this.sealed)
      return {
        kind: "no-helper-build",
        title: "This Hearth has no admin helper to set up",
        detail:
          "The helper comes with Hearth's releases. A Hearth run from source needs it built first (pnpm build).",
      };
    if (/^NoNewPrivs:\s*1/m.test(this.probe.read("/proc/self/status") ?? ""))
      return {
        kind: "locked-service",
        title: "This Hearth is locked so nothing it starts can become administrator",
        detail: `That is a safety setting of its service (${target.service}), so Hearth can't run the setup for you here. Run it once at the computer instead; after that the switch shows On.`,
        command,
      };
    if (!findSudo((p) => this.probe.exists(p)))
      return {
        kind: "no-sudo",
        title: "This computer has no sudo",
        detail:
          "Hearth asks for administrator rights through sudo, and it isn't installed here. As root, run the setup once at the computer instead.",
        command: command.replace(/^sudo /, ""),
      };
    if (this.notAdmin)
      return {
        kind: "not-admin",
        title: `${this.account} can't become administrator on this computer`,
        detail: `Hearth runs as ${this.account}, and that account isn't allowed to use sudo. From an administrator account, allow it once with the command below (on Fedora the group is wheel), sign out and back in, then use the switch again.`,
        command: `sudo usermod -aG sudo ${this.account}`,
      };
    return undefined;
  }

  private get built() {
    return path.posix.join(
      this.d.appDir.replaceAll("\\", "/"),
      "apps/server/dist-elevated/hearth-elevated.js",
    );
  }

  private ownDirs(): string[] {
    return [this.d.appDir, ...(this.d.ownDirs ?? [])]
      .filter(Boolean)
      .map((p) => p.replaceAll("\\", "/").replace(/\/+$/, ""));
  }

  private async passkeys() {
    return this.d.handle.db.select().from(t.passkeys);
  }

  private async suggested(): Promise<RightsScope> {
    // Remembered a minute: finding where Compose projects live asks Docker, and the page and
    // every waiting question read this view.
    if (this.offered && this.now() - this.offered.at < 60_000) return this.offered.scope;
    const scope = await this.suggestNow();
    this.offered = { at: this.now(), scope };
    return scope;
  }

  private async suggestNow(): Promise<RightsScope> {
    const offered = (await this.d.suggestedRoots?.().catch(() => [])) ?? [];
    const own = this.ownDirs();
    const roots = [...new Set(offered)]
      .filter((r) => !rootProblem(r, this.probe, own))
      // A folder inside another already listed adds nothing.
      .filter((r, _i, all) => !all.some((o) => o !== r && under(r, o)))
      .slice(0, MAX_ROOTS);
    return {
      roots,
      units: [],
      groups: RIGHTS_GROUPS.filter((g) => g.byDefault && (roots.length || !g.needsFolders)).map(
        (g) => g.id,
      ),
    };
  }

  private async needsPassword(): Promise<boolean> {
    if (this.platform !== "linux") return true;
    // Asked of sudo itself (it answers at once, with nothing typed), and remembered ten minutes
    // so an open page does not keep asking.
    if (this.passwordless && this.now() - this.passwordless.at < 10 * 60_000)
      return this.passwordless.needs;
    const needs = await sudoNeedsPassword(this.d.sudo ?? realSudo).catch(() => true);
    this.passwordless = { at: this.now(), needs };
    return needs;
  }

  private lockedUntil(): string | undefined {
    const t0 = this.now() - WRONG_WINDOW_MS;
    while (this.wrong.length && this.wrong[0]! < t0) this.wrong.shift();
    return this.wrong.length >= MAX_WRONG
      ? new Date(this.wrong[0]! + WRONG_WINDOW_MS).toISOString()
      : undefined;
  }

  async view(where?: RequestOrigin): Promise<AdminRightsView> {
    await this.load();
    const el = this.d.elevation;
    // The helper's own answer is remembered half a minute (a change here asks it afresh), so an
    // open page or a waiting question does not start the helper every few seconds.
    const st = await el.state();
    const s = st.status;
    const suggested = await this.suggested();
    const blocked = this.block(suggested);
    const rows = await this.passkeys();
    const state: AdminRightsView["state"] = el.switchedOff
      ? el.configured
        ? "paused"
        : "off"
      : st.available && (s?.ownerKeys === undefined || s.ownerKeys.length > 0)
        ? "on"
        : el.configured && st.rights !== "not-set-up"
          ? "problem"
          : "off";
    const problems =
      state !== "problem"
        ? undefined
        : s?.problems.length
          ? s.problems
          : s && s.ownerKeys?.length === 0
            ? ["No passkey is trusted to approve its changes yet, so it refuses every one."]
            : [st.summary];
    const lockedUntil = this.lockedUntil();
    return {
      state,
      summary:
        state === "on"
          ? "On. Ember can ask for changes that need administrator rights; each one still needs your approval and your passkey."
          : state === "paused"
            ? "Off. The admin helper is still on this computer, but Hearth asks nothing of it."
            : state === "problem"
              ? "Set up, but not working."
              : "Off. Ember can't make changes that need administrator rights.",
      ...(blocked && state !== "on" && state !== "paused" ? { blocked } : {}),
      account: this.account,
      computer: this.d.computer ?? os.hostname(),
      // Paused: switching back on installs nothing, so nothing is typed. Otherwise a password
      // is expected unless sudo already said this account needs none. sudo itself is only ever
      // asked once the owner starts a change (begin), never because a page is open.
      needsPassword: state === "paused" ? false : (this.passwordless?.needs ?? true),
      passkeys: rows.map((p) => ({
        name: p.name,
        idEnd: p.id.slice(-8),
        addedAt: p.createdAt,
        here: !where || p.rpId === where.rpId,
      })),
      ...(s?.ownerKeys
        ? { trusted: s.ownerKeys.map((k) => ({ name: k.name, idEnd: k.id.slice(-8) })) }
        : {}),
      ...(s
        ? {
            scope: {
              roots: s.roots,
              units: s.units,
              groups: groupsOf(s.operations).groups,
              otherOperations: groupsOf(s.operations).other,
              auditLog: s.auditLog,
            },
          }
        : {}),
      suggested,
      ...(lockedUntil ? { lockedUntil } : {}),
      requests: this.requests(),
      ...(problems ? { problems } : {}),
    };
  }

  /* ---------- The owner's changes: a passkey tap, then the computer's password ---------- */

  /**
   * What a change will do, and the passkey request that starts it. The tap signs exactly this
   * change (its action and the script's arguments), so one made for something else can't be used.
   */
  async begin(sessionId: string, where: RequestOrigin, action: RightsAction, scopeInput?: unknown) {
    const view = await this.view(where);
    const el = this.d.elevation;
    const resume = action === "on" && view.state === "paused";
    if (!resume) {
      const blocked = this.block(view.suggested);
      if (blocked) throw new ConflictError(`${blocked.title}. ${blocked.detail}`);
    }
    const locked = this.lockedUntil();
    if (locked && !resume)
      throw new ConflictError(
        `The computer's password was wrong ${MAX_WRONG} times. Try again after ${new Date(locked).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`,
      );
    const target = resume ? undefined : this.target();
    const status = (await el.state()).status;
    let args: string[] = [];
    let scope: RightsScope | undefined;
    if (resume) {
      // Nothing is installed or changed: Hearth only starts using the helper again.
    } else if (action === "on") {
      if (view.state === "on") throw new ConflictError("Admin rights are already on.");
      if (el.configured && view.state === "problem") args = repairArgs(target!);
      else {
        scope = checkScope(scopeInput ?? view.suggested, this.probe, this.ownDirs(), true);
        args = installArgs(target!, scope);
      }
    } else if (action === "repair") {
      if (!el.configured)
        throw new ConflictError("Admin rights aren't set up yet. Turn them on first.");
      args = repairArgs(target!);
    } else if (action === "change") {
      if (!status)
        throw new ConflictError(
          "Admin rights are off. Turn them on, then change what they include.",
        );
      scope = checkScope(scopeInput, this.probe, this.ownDirs(), false);
      args = changeArgs(target!, status, scope);
      if (!args.length) throw new ConflictError("That is what admin rights already include.");
    } else {
      if (!el.configured) throw new ConflictError("The admin helper isn't on this computer.");
      args = removeArgs(target!);
    }
    const rows = await this.passkeys();
    if (!rows.length)
      throw new ConflictError(
        "Add a passkey first (Settings, Security, Passkeys). Every admin step is approved with one.",
      );
    const here = rows.filter((p) => p.rpId === where.rpId);
    if (!here.length)
      throw new ConflictError(
        `Your passkeys work at ${[...new Set(rows.map((p) => p.rpId))].join(", ")}. Open Hearth there to do this.`,
      );
    const intent: Intent = {
      action,
      args,
      ...(scope ? { scope } : {}),
      sessionId,
      needsPassword: resume ? false : await this.needsPassword(),
      resume,
    };
    const challenge = createHash("sha256")
      .update(
        JSON.stringify({
          purpose: "hearth-admin-rights",
          v: 1,
          action,
          args,
          nonce: randomBytes(16).toString("hex"),
        }),
      )
      .digest("base64url");
    for (const [c, v] of this.challenges) if (v.exp < this.now()) this.challenges.delete(c);
    this.challenges.set(challenge, { intent, exp: this.now() + TICKET_MS });
    const options = await generateAuthenticationOptions({
      rpID: where.rpId,
      challenge: Buffer.from(challenge, "base64url"),
      userVerification: "required",
      allowCredentials: here.map((p) => ({ id: p.id })),
    });
    return { options, needsPassword: intent.needsPassword };
  }

  /** The owner's tap, checked. Gives a ticket for one try at exactly the change that was signed. */
  async confirm(sessionId: string, where: RequestOrigin, response: AuthenticationResponseJSON) {
    let challenge: string | undefined;
    try {
      challenge = (
        JSON.parse(Buffer.from(response.response.clientDataJSON, "base64url").toString("utf8")) as {
          challenge?: string;
        }
      ).challenge;
    } catch {
      challenge = undefined;
    }
    const pending = challenge ? this.challenges.get(challenge) : undefined;
    if (challenge) this.challenges.delete(challenge);
    if (!pending || pending.exp < this.now() || pending.intent.sessionId !== sessionId)
      throw new ConflictError("That passkey request expired. Start again.");
    const row = (await this.passkeys()).find((p) => p.id === response.id);
    if (!row) throw new InvalidRequestError("That passkey is not registered here.");
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge!,
      expectedOrigin: where.origin,
      expectedRPID: row.rpId,
      requireUserVerification: true,
      credential: {
        id: row.id,
        publicKey: Buffer.from(row.publicKey, "base64url"),
        counter: row.counter,
        transports: row.transports as never,
      },
    }).catch(() => ({ verified: false as const, authenticationInfo: undefined }));
    if (!result.verified)
      throw new InvalidRequestError("The passkey could not be verified. Try again.");
    await this.d.handle.db
      .update(t.passkeys)
      .set({
        counter: result.authenticationInfo.newCounter,
        lastUsedAt: new Date(this.now()).toISOString(),
      })
      .where(eq(t.passkeys.id, row.id));
    const ticket = randomBytes(24).toString("base64url");
    for (const [k, v] of this.tickets) if (v.exp < this.now()) this.tickets.delete(k);
    const exp = this.now() + TICKET_MS;
    // The passkey just verified, kept with the ticket: what a first setup tells the helper to trust.
    const signedBy = (this.d.keyOf ?? ownerKeyOf)({
      id: row.id,
      name: row.name,
      publicKey: row.publicKey,
      rpId: row.rpId,
      createdAt: row.createdAt,
    });
    // Said now, before any password is typed: this passkey could never approve an admin step.
    if (!signedBy && pending.intent.action === "on" && !pending.intent.resume)
      throw new InvalidRequestError(UNCHECKABLE_PASSKEY);
    this.tickets.set(ticket, {
      intent: { ...pending.intent, ...(signedBy ? { signedBy } : {}) },
      exp,
    });
    return {
      ticket,
      needsPassword: pending.intent.needsPassword,
      expiresAt: new Date(exp).toISOString(),
    };
  }

  /**
   * Carries out the change the ticket was given for. `password` is the owner's computer password
   * as bytes (or null when none is needed); it is overwritten before this returns, whatever happens.
   */
  async apply(
    sessionId: string,
    ticket: string,
    password: Buffer | null,
    /** The question of Ember's this is the answer to (the owner came from its Yes), if any. */
    answering?: string,
  ): Promise<ApplyResult> {
    try {
      const held = this.tickets.get(ticket);
      // One try per tap: the ticket is spent whether or not the password turns out right.
      this.tickets.delete(ticket);
      if (!held || held.exp < this.now() || held.intent.sessionId !== sessionId)
        throw new ConflictError("Your passkey tap expired. Tap it again, then type the password.");
      const { intent } = held;
      if (intent.resume) return await this.resume(answering);
      const locked = this.lockedUntil();
      if (locked)
        return {
          ok: false,
          problem: "locked-out",
          message: `The computer's password was wrong ${MAX_WRONG} times, so Hearth stopped trying. Try again after ${new Date(locked).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`,
          view: await this.view(),
        };
      if (intent.needsPassword) {
        if (!password || !password.length)
          throw new InvalidRequestError("Type your computer's password.");
        if (password.length > 512 || password.includes(0x0a) || password.includes(0x00))
          throw new InvalidRequestError("That can't be a computer password.");
      }
      if (this.busy)
        throw new ConflictError("Hearth is already working on this. Give it a moment.");
      this.busy = true;
      try {
        return await this.run(intent, intent.needsPassword ? password : null, answering);
      } finally {
        this.busy = false;
      }
    } finally {
      password?.fill(0);
    }
  }

  /** Paused, and now on again: nothing is installed, so there is nothing for sudo to do. */
  private async resume(answering?: string): Promise<ApplyResult> {
    this.d.elevation.setOff(false);
    await this.save({ off: false });
    await this.audit("Turned on admin rights for Ember (the admin helper was already set up)");
    await this.grantAll(answering);
    return {
      ok: true,
      message: "Admin rights are on.",
      view: await this.view(),
    };
  }

  private async run(
    intent: Intent,
    password: Buffer | null,
    answering?: string,
  ): Promise<ApplyResult> {
    const { action, args } = intent;
    const el = this.d.elevation;
    const sealed = this.sealed;
    if (!sealed)
      return {
        ok: false,
        problem: "failed",
        message: "This Hearth has no admin helper to set up. Nothing was changed.",
        view: await this.view(),
      };
    const extra: string[] = [];
    if (action !== "remove") {
      // The list the terminal's own setup step reads stays current too.
      await this.d.exportPasskeys?.();
      // Root checks its own copy of the helper against the one this Hearth started with.
      extra.push("--helper-sha256", sealed.helperSha);
      if (sealed.nodeSha) extra.push("--node-sha256", sealed.nodeSha);
      if (action === "on" && !intent.signedBy)
        return {
          ok: false,
          problem: "failed",
          message: UNCHECKABLE_PASSKEY,
          view: await this.view(),
        };
      // Trusted only when no passkey is trusted yet: the one the owner just used, from memory.
      // Always given, so this path never reads the list in Hearth's data folder.
      extra.push("--trust-passkey-json", JSON.stringify(intent.signedBy ? [intent.signedBy] : []));
    }
    // The script's text as it was when Hearth started, never the file as it is now.
    const r = await (this.d.sudo ?? realSudo)(sealed.script, [...args, ...extra], password, {
      cwd: this.d.appDir,
    });
    let outcome = classifySudo(r);
    // Asked without a password (this account didn't need one a moment ago) and sudo wants one now.
    if (outcome === "wrong-password" && password === null) {
      this.passwordless = undefined;
      return {
        ok: false,
        problem: "failed",
        message: "This computer now asks for a password after all. Try again and type it.",
        view: await this.view(),
      };
    }
    if (r.timedOut) outcome = "failed";
    const tail = (r.started ? `${r.out}\n${r.err}` : r.err)
      .split("\n")
      .map((l) => l.trimEnd())
      .filter(Boolean)
      .slice(-8)
      .join("\n")
      .slice(-1200);
    if (outcome !== "ok") {
      if (outcome === "wrong-password") {
        this.wrong.push(this.now());
        await this.audit("A wrong computer password was typed for admin rights", {
          tries: this.wrong.length,
        });
      }
      if (outcome === "not-admin") this.notAdmin = true;
      const locked = this.lockedUntil();
      const message: Record<Exclude<SudoOutcome, "ok">, string> = {
        "wrong-password": locked
          ? `That isn't this computer's password. That was the last try for now: try again after ${new Date(locked).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`
          : `That isn't the password for ${this.account} on this computer. Nothing was changed.`,
        "not-admin": `${this.account} isn't allowed to become administrator on this computer, so nothing was changed.`,
        "locked-service":
          "This Hearth is locked so nothing it starts can become administrator. Nothing was changed.",
        "needs-terminal":
          "This computer only gives administrator rights at a terminal (its sudo is set that way). Nothing was changed.",
        "account-locked": `${this.account}'s account is locked on this computer right now (too many wrong passwords, or it expired). Nothing was changed.`,
        "no-sudo": "This computer has no sudo, so Hearth can't ask for administrator rights.",
        "script-failed": "The setup stopped before finishing. It says:",
        failed: r.timedOut
          ? "The setup took too long and was stopped."
          : "Administrator rights could not be used. Nothing was changed.",
      };
      const blocked = this.block();
      return {
        ok: false,
        problem: outcome,
        message: message[outcome],
        ...(outcome === "script-failed" || outcome === "failed"
          ? tail
            ? { detail: tail }
            : {}
          : {}),
        ...(blocked?.command && (outcome === "not-admin" || outcome === "locked-service")
          ? { command: blocked.command }
          : {}),
        view: await this.view(),
      };
    }
    this.wrong.length = 0;
    this.notAdmin = false;
    if (action === "remove") {
      el.disconnect();
      el.setOff(false);
      await this.save({ off: false });
      await this.audit(
        "Removed the admin helper from this computer (admin rights for Ember are off)",
      );
      return {
        ok: true,
        message:
          "Admin rights are off, and the admin helper is gone from this computer. Its log and backups were kept.",
        view: await this.view(),
      };
    }
    (this.d.connect ?? (() => el.connect()))();
    el.setOff(false);
    await this.save({ off: false });
    const view = await this.view();
    await this.audit(
      action === "change"
        ? "Changed what admin rights for Ember include"
        : action === "repair"
          ? "Set the admin helper up again"
          : "Turned on admin rights for Ember",
      view.scope
        ? { folders: view.scope.roots, includes: view.scope.groups, services: view.scope.units }
        : {},
    );
    if (view.state !== "on")
      return {
        ok: false,
        problem: "failed",
        message: "The setup finished, but the admin helper isn't answering yet.",
        ...(view.problems?.length ? { detail: view.problems.join("\n") } : {}),
        view,
      };
    await this.grantAll(answering);
    return {
      ok: true,
      message:
        action === "change"
          ? "Saved. That is what admin rights include now."
          : "Admin rights are on. Each change still needs your approval and your passkey.",
      view: await this.view(),
    };
  }

  /**
   * The switch, off: takes effect at once and needs nothing (off is never held up). The helper
   * stays on the computer, unused, until the owner removes it with their password.
   */
  async switchOff(): Promise<AdminRightsView> {
    await this.load();
    this.d.elevation.setOff(true);
    await this.save({ off: true });
    await this.audit("Turned off admin rights for Ember");
    // Anything waiting on a Yes has its answer.
    for (const r of this.requests().filter((x) => x.status === "waiting"))
      await this.decline(
        r.id,
        "Admin rights were turned off, so this stopped. Nothing was changed.",
      );
    return this.view();
  }

  private async audit(action: string, detail: Record<string, unknown> = {}) {
    // Never the password, a ticket, or the script's output: only what was decided.
    await recordAudit(this.d.handle.db, { actor: "you", action, target: "security", detail });
  }

  /**
   * Browser tests only (the simulated machine): back to a Hearth where nothing was ever turned
   * on or asked, so one test's switch never leaks into the next.
   */
  async forgetForTests() {
    for (const [id, w] of this.waiters) {
      clearTimeout(w.timer);
      w.resolve({ granted: false, why: "Reset." });
      this.waiters.delete(id);
    }
    this.wrong.length = 0;
    this.notAdmin = false;
    this.d.elevation.disconnect();
    this.d.elevation.setOff(false);
    this.stored = {};
    await setSetting(this.d.handle.db, "admin_rights", {});
    this.d.onChange?.();
  }

  /* ---------- Ember's question: "Give me admin rights?" ---------- */

  requests(): RightsRequest[] {
    return [...(this.stored.requests ?? [])];
  }

  private get paused() {
    return this.d.elevation.switchedOff && this.d.elevation.configured;
  }

  /**
   * Ember (or a Council seat) asks. Returns the question the owner now sees, or says that there
   * is nothing to ask (rights are on already) or that this Hearth can't have them (and why).
   */
  async ask(
    reason: string,
    from: Pick<RightsRequest, "surface" | "conversationId" | "roomId" | "want">,
  ): Promise<
    { request: RightsRequest } | { already: true } | { blocked: RightsBlock } | { declined: true }
  > {
    await this.load();
    // The owner said no here a moment ago: asking again at once would only be nagging.
    const no = this.requests().find(
      (r) =>
        r.status === "declined" &&
        r.surface === from.surface &&
        r.conversationId === from.conversationId &&
        r.roomId === from.roomId &&
        this.now() - Date.parse(r.decidedAt ?? r.createdAt) < ASK_AGAIN_MS,
    );
    if (no) return { declined: true };
    const st = await this.d.elevation.state(true);
    if (st.available && !this.wants(from.want, st.status)) return { already: true };
    // Paused (installed, switched off in Hearth) can always be switched back on.
    const blocked = st.available || this.paused ? undefined : this.block();
    if (blocked) return { blocked };
    const clean =
      reason.replace(/\s+/g, " ").trim().slice(0, 300) ||
      "a change that needs administrator rights";
    // One question per conversation: asking again only updates the reason.
    const same = this.requests().find(
      (r) =>
        r.status === "waiting" &&
        r.surface === from.surface &&
        r.conversationId === from.conversationId &&
        r.roomId === from.roomId,
    );
    const request: RightsRequest = same
      ? { ...same, reason: clean, ...(from.want ? { want: from.want } : {}) }
      : {
          id: randomBytes(9).toString("base64url"),
          reason: clean,
          surface: from.surface,
          ...(from.conversationId ? { conversationId: from.conversationId } : {}),
          ...(from.roomId ? { roomId: from.roomId } : {}),
          ...(from.want ? { want: from.want } : {}),
          createdAt: new Date(this.now()).toISOString(),
          status: "waiting",
        };
    await this.save({
      requests: [request, ...this.requests().filter((r) => r.id !== request.id)],
    });
    return { request };
  }

  /** Whether what was asked for is missing from what the helper may do now. */
  private wants(
    want: RightsRequest["want"],
    status?: { roots: string[]; units: string[]; operations: string[] },
  ): boolean {
    if (!want || !status) return false;
    if (want.root && !status.roots.some((r) => under(want.root!, r))) return true;
    if (want.unit && !status.units.includes(want.unit)) return true;
    if (want.group && !groupsOf(status.operations).groups.includes(want.group)) return true;
    return false;
  }

  /** A running, approved plan step that needs admin rights waits here for the owner's answer. */
  gate: RightsGate = async (reason, job) => {
    await this.load();
    if (!this.paused && this.block()) return { granted: false, why: RIGHTS_OFF_SUMMARY };
    const wait = this.d.waitMs ?? ASK_WAIT_MS;
    const request: RightsRequest = {
      id: randomBytes(9).toString("base64url"),
      reason: reason.slice(0, 300),
      surface: "plan",
      jobId: job.id,
      step: job.seq,
      createdAt: new Date(this.now()).toISOString(),
      until: new Date(this.now() + wait).toISOString(),
      status: "waiting",
    };
    await this.save({ requests: [request, ...this.requests()] });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const why = `Hearth waited ${Math.round(wait / 60_000)} minutes for admin rights, so this step stopped. Nothing was changed.`;
        // The step is let go whatever becomes of the record: it must never wait for ever.
        void this.decline(request.id, why)
          .catch(() => undefined)
          .finally(() => {
            this.waiters.delete(request.id);
            resolve({ granted: false, why });
          });
      }, wait);
      timer.unref?.();
      this.waiters.set(request.id, { resolve, timer });
    });
  };

  /** No (or the wait ran out): the work stops there with a plain note. Nothing is changed. */
  async decline(id: string, why?: string): Promise<RightsRequest> {
    await this.load();
    const r = this.requests().find((x) => x.id === id);
    if (!r) throw new NotFoundError("That question is no longer waiting.");
    if (r.status !== "waiting") return r;
    const done: RightsRequest = {
      ...r,
      status: "declined",
      decidedAt: new Date(this.now()).toISOString(),
    };
    await this.save({ requests: this.requests().map((x) => (x.id === id ? done : x)) });
    const w = this.waiters.get(id);
    if (w) {
      clearTimeout(w.timer);
      this.waiters.delete(id);
      w.resolve({
        granted: false,
        why:
          why ?? "You chose not to give admin rights, so this step stopped. Nothing was changed.",
      });
    }
    if (!why) await this.audit("Said no to Ember's request for admin rights", { reason: r.reason });
    return done;
  }

  /**
   * Admin rights are on: every waiting question has its Yes, and waiting steps carry on. Only
   * the question the owner was answering (`answering`) carries its conversation on by itself;
   * any other waits for the owner to press Continue where it was asked.
   */
  private async grantAll(answering?: string) {
    const at = new Date(this.now()).toISOString();
    const waiting = this.requests().filter((r) => r.status === "waiting");
    if (!waiting.length) return;
    await this.save({
      requests: this.requests().map((r) =>
        r.status === "waiting"
          ? {
              ...r,
              status: "granted" as const,
              decidedAt: at,
              ...(r.id === answering ? { answered: true } : {}),
            }
          : r,
      ),
    });
    for (const r of waiting) {
      const w = this.waiters.get(r.id);
      if (!w) continue;
      clearTimeout(w.timer);
      this.waiters.delete(r.id);
      w.resolve({ granted: true });
    }
  }

  /**
   * The conversation a granted question came from is told to carry on, once: the first page that
   * asks gets true, every other tab and later visit false. By itself only for the question the
   * owner answered; for any other, only when they pressed Continue there (`pressed`).
   */
  async claimContinue(id: string, pressed = false): Promise<boolean> {
    await this.load();
    const r = this.requests().find((x) => x.id === id);
    if (!r || r.status !== "granted" || r.continued || r.surface === "plan") return false;
    if (!r.answered && !pressed) return false;
    // Marked before the await, so two tabs asking at the same moment can't both win.
    r.continued = true;
    await this.save({});
    return true;
  }
}
