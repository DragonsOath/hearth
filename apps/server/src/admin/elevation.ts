import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  PROTOCOL_VERSION,
  fingerprint,
  signAuthorization,
  type ElevatedRequest,
  type ElevatedResponse,
  type ExecutorStatus,
  type OperationName,
  type OwnerApproval,
  type Params,
  type RootItem,
} from "../elevated/protocol";
import type { StepRun } from "../jobs/operations";
import type { RootApprovals } from "./root-approvals";

/**
 * Hearth's side of the elevated executor (src/elevated). The backend, never the model, asks it
 * to act: only while carrying out an approved plan step, with a single-use authorization for the
 * exact request, signed with the key the installer shares between root and Hearth's service.
 * Nothing here is reachable from an AI tool except `status`, which only describes the scope.
 */

export interface ElevationTransport {
  send(req: ElevatedRequest): Promise<ElevatedResponse>;
}

const DEFAULT_SOCKET = "/run/hearth/elevated.sock";
/** Where the Windows executor listens (deploy/windows/install-elevation.ps1). */
export const WINDOWS_PIPE = "\\\\.\\pipe\\hearth-elevated";
const DEFAULT_KEY = "/etc/hearth/elevation.key";
/** How long an authorization lives: enough for one operation (Compose may take minutes). */
const AUTH_MS = 10 * 60_000;

/** How long the owner's tap over one root action may be used (the root helper allows an hour). */
const SIGN_MS = 30 * 60_000;

const ROOT_WORDS: Partial<Record<OperationName, string>> = {
  "file.write": "Write a file",
  "file.restore": "Restore a file from its backup",
  "file.permissions": "Change a file's permissions",
  "file.remove": "Remove a file",
  "file.rename": "Move a file",
  "file.copy": "Copy a file or folder",
  "dir.create": "Create a folder",
  "dir.remove": "Remove an empty folder",
  "compose.apply": "Start a Compose project",
  "compose.down": "Stop a Compose project",
  "unit.control": "Control a system service",
  revert: "Undo an earlier root change",
  "docker.install": "Install Docker",
  "tailscale.install": "Install Tailscale",
};

/** One root action in plain words, with what it acts on. */
export function describeRoot(op: OperationName, params: Params): string {
  const words = ROOT_WORDS[op] ?? `Change storage (${op})`;
  const on = ["path", "to", "unit", "device", "array", "pool", "member", "receipt"]
    .map((k) => params[k])
    .filter((v): v is string => typeof v === "string" && v.length > 0);
  const action = typeof params.action === "string" ? ` (${params.action})` : "";
  return `${words}${action}${on.length ? `: ${on.join(" to ").slice(0, 300)}` : ""}`;
}

/** One request per connection: write it, then read the whole answer. */
export function socketTransport(socketPath: string, timeoutMs = 7 * 60_000): ElevationTransport {
  return {
    send(req) {
      return new Promise((resolve, reject) => {
        const sock = net.createConnection(socketPath);
        let out = "";
        const timer = setTimeout(() => {
          sock.destroy();
          reject(new Error("The elevated executor did not answer in time."));
        }, timeoutMs);
        sock.setEncoding("utf8");
        sock.on("connect", () => sock.write(`${JSON.stringify(req)}\n`));
        sock.on("data", (d: string) => {
          out += d;
        });
        sock.on("error", (e) => {
          clearTimeout(timer);
          reject(e);
        });
        sock.on("close", () => {
          clearTimeout(timer);
          try {
            resolve(JSON.parse(out.trim()) as ElevatedResponse);
          } catch {
            reject(new Error("The elevated executor's answer could not be read."));
          }
        });
      });
    },
  };
}

export interface ElevationState {
  /** Installed and answering, with no problems in its own setup. */
  available: boolean;
  /** In plain words, for the owner and Ember. */
  summary: string;
  status?: ExecutorStatus;
  /**
   * Set when the owner's own switch is what is missing (Settings, Security, Admin rights for
   * Ember): "off" when they switched it off, "not-set-up" when it was never turned on.
   */
  rights?: "off" | "not-set-up";
}

/**
 * Asked when an approved step needs admin rights and they are off: the owner sees the question
 * (admin/admin-rights.ts) and the step waits for their answer. Never something an AI can answer.
 */
export type RightsGate = (
  reason: string,
  job: { id: string; seq: number },
) => Promise<{ granted: true } | { granted: false; why: string }>;

/** Where the owner adds a folder, a system service or a kind of change (never a terminal). */
const RIGHTS_CHANGE =
  "Settings, Security, Admin rights for Ember, Change what's included (ask them with request_admin_rights, naming it)";

/** What Ember and the owner read while admin rights are off: where the switch is, never a terminal. */
export const RIGHTS_OFF_SUMMARY =
  "Admin rights for Ember are off, so changes that need administrator rights wait. Only the owner turns them on, with one switch: Settings, Security, Admin rights for Ember (it asks for their passkey, and their computer's password once).";

const under = (p: string, root: string) =>
  p === root || p.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`);

export class Elevation {
  private cache?: { at: number; state: ElevationState };
  private transport?: ElevationTransport;
  private keyFile: string;
  private readonly key?: Buffer;
  /** The owner switched admin rights off in Settings: installed or not, nothing is asked of it. */
  private off = false;
  private gate?: RightsGate;
  /** Installed only once its key file exists (Windows: noticed without restarting Hearth). */
  private detect: boolean;
  /**
   * Windows: the executor's scope is still changed at the machine (the switch in Settings is
   * Linux only for now), so what is missing is said the way it always was.
   */
  private readonly byTerminal: boolean;
  /** Where the owner's passkey signs root actions (F31). */
  private approvals?: RootApprovals;

  constructor(
    opts: {
      transport?: ElevationTransport;
      socketPath?: string;
      keyFile?: string;
      key?: Buffer;
      /** Off unless configured (DC_ELEVATION=1 or a socket path): no executor is assumed. */
      enabled?: boolean;
      detect?: boolean;
    } = {},
  ) {
    this.keyFile = opts.keyFile ?? DEFAULT_KEY;
    this.key = opts.key;
    this.detect = opts.detect === true;
    this.byTerminal = opts.detect === true;
    if (opts.transport) this.transport = opts.transport;
    else if (opts.enabled) this.transport = socketTransport(opts.socketPath ?? DEFAULT_SOCKET);
  }

  useApprovals(approvals: RootApprovals) {
    this.approvals = approvals;
  }

  /** How a running step asks the owner for admin rights when they are off. */
  useRightsGate(gate: RightsGate) {
    this.gate = gate;
  }

  /**
   * The owner just turned admin rights on from Settings (admin/admin-rights.ts installed the
   * executor): Hearth uses it from now on, without the restart that would stop running plans.
   */
  connect(opts: { socketPath?: string; keyFile?: string; transport?: ElevationTransport } = {}) {
    this.transport = opts.transport ?? socketTransport(opts.socketPath ?? DEFAULT_SOCKET);
    if (opts.keyFile) this.keyFile = opts.keyFile;
    // Connected on purpose: no longer "there when its key file turns up".
    this.detect = false;
    this.cache = undefined;
  }

  /** The executor was removed from this computer: nothing is asked of it any more. */
  disconnect() {
    this.transport = undefined;
    this.cache = undefined;
  }

  /** The owner's switch. Off wins over an installed executor, at once. */
  setOff(off: boolean) {
    this.off = off;
    this.cache = undefined;
  }

  get switchedOff(): boolean {
    return this.off;
  }

  /** Whether an executor is configured at all (installed, as far as Hearth knows). */
  get configured(): boolean {
    return Boolean(this.transport) && !(this.detect && !existsSync(this.keyFile));
  }

  get rootApprovals(): RootApprovals | undefined {
    return this.approvals;
  }

  /** The passkeys the root helper trusts; undefined for an older root helper that doesn't ask. */
  async trustedPasskeys() {
    return (await this.state()).status?.ownerKeys;
  }

  static fromEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Elevation {
    // Windows: the executor's installer leaves its key where Hearth's account may read it, and the
    // executor listens on a named pipe; finding the key is the sign it is installed.
    if (platform === "win32" && !env.DC_ELEVATION_SOCKET) {
      const dir = path.join(env.ProgramData ?? "C:\\ProgramData", "Hearth", "elevation");
      const key = env.DC_ELEVATION_KEY ?? path.join(dir, "elevation.key");
      return new Elevation({ enabled: true, socketPath: WINDOWS_PIPE, keyFile: key, detect: true });
    }
    return new Elevation({
      enabled: env.DC_ELEVATION === "1" || Boolean(env.DC_ELEVATION_SOCKET),
      ...(env.DC_ELEVATION_SOCKET ? { socketPath: env.DC_ELEVATION_SOCKET } : {}),
      ...(env.DC_ELEVATION_KEY ? { keyFile: env.DC_ELEVATION_KEY } : {}),
    });
  }

  async state(force = false): Promise<ElevationState> {
    if (!force && this.cache && Date.now() - this.cache.at < 30_000) return this.cache.state;
    let state: ElevationState;
    if (this.off) {
      state = { available: false, rights: "off", summary: RIGHTS_OFF_SUMMARY };
    } else if (this.detect && !existsSync(this.keyFile)) {
      state = {
        available: false,
        summary:
          "The elevated executor is not set up on this machine. Administrator-level changes need it; the owner installs it once (deploy/windows/install-elevation.ps1, in PowerShell as administrator).",
      };
    } else if (!this.transport) {
      state = { available: false, rights: "not-set-up", summary: RIGHTS_OFF_SUMMARY };
    } else {
      try {
        const r = await this.transport.send({ v: PROTOCOL_VERSION, op: "status" });
        const s = r.status;
        if (!r.ok || !s)
          state = { available: false, summary: `The elevated executor answered: ${r.result}` };
        else if (s.problems.length)
          state = {
            available: false,
            status: s,
            summary: `The elevated executor refuses everything until its setup is fixed: ${s.problems.join(" ")}`,
          };
        else
          state = {
            available: true,
            status: s,
            summary: `The elevated executor is ready: ${s.operations.join(", ")} inside ${s.roots.join(", ") || "no folders"}${s.units.length ? `; units ${s.units.join(", ")}` : ""}.${
              !s.ownerKeys
                ? " It is an older version that doesn't ask for the owner's passkey: running the root setup step again updates it."
                : !s.ownerKeys.length
                  ? " No passkey is trusted for root actions yet, so it refuses every change: running the root setup step again lets the owner choose one."
                  : ` Each change needs the owner's passkey (${s.ownerKeys.map((k) => k.name).join(", ")}).`
            }`,
          };
      } catch (error) {
        state = {
          available: false,
          summary: `The elevated executor is configured but not answering (${error instanceof Error ? error.message : String(error)}).`,
        };
      }
    }
    this.cache = { at: Date.now(), state };
    return state;
  }

  /**
   * Whether the executor may do `op` on `target` (a path, or a unit name), and if not, what would
   * make it possible, in words Ember can pass on: never "impossible", always what the owner can do.
   */
  async covers(
    op: OperationName,
    target?: string,
  ): Promise<{ ok: true } | { ok: false; why: string; scope: boolean }> {
    const st = await this.state();
    if (!st.available || !st.status) return { ok: false, why: st.summary, scope: false };
    const s = st.status;
    if (!s.operations.includes(op))
      return {
        ok: false,
        scope: true,
        why: this.byTerminal
          ? `The elevated executor has ${op} switched off. The owner can switch it on in its scope file (deploy/linux/install-elevation.sh --operations).`
          : `Admin rights for Ember don't include this kind of change yet (${op}). The owner can add it: ${RIGHTS_CHANGE}.`,
      };
    if (target && op === "unit.control" && !s.units.includes(target))
      return {
        ok: false,
        scope: true,
        why: this.byTerminal
          ? `${target} is not among the units the executor may control (${s.units.join(", ") || "none yet"}). The owner can add it (install-elevation.sh --add-unit ${target}).`
          : `Admin rights for Ember don't include the system service ${target} yet (they include ${s.units.join(", ") || "none"}). The owner can add it: ${RIGHTS_CHANGE}.`,
      };
    if (target && op !== "unit.control") {
      // The executor's own notion of paths: the machine's (it runs there).
      const p = path.normalize(target);
      if (!s.roots.some((r) => under(p, r) && p !== r))
        return {
          ok: false,
          scope: true,
          why: this.byTerminal
            ? `${target} is outside the executor's scope (${s.roots.join(", ") || "no folders"}). The owner can widen it (install-elevation.sh --add-root <folder>).`
            : `${target} is outside the folders admin rights for Ember include (${s.roots.join(", ") || "no folders"}). The owner can add its folder: ${RIGHTS_CHANGE}.`,
        };
    }
    return { ok: true };
  }

  /**
   * A read-only operation (smart.read). No authorization: the owner approved it by switching it on
   * in the executor's scope, and the executor refuses it otherwise.
   */
  async read(
    op: "smart.read" | "storage.read" | "drive.health.read" | "drive.health.list",
    params: Params,
  ): Promise<ElevatedResponse> {
    if (!this.transport || this.off)
      return { ok: false, outcome: "refused", result: (await this.state()).summary };
    try {
      return await this.transport.send({ v: PROTOCOL_VERSION, op, params });
    } catch (error) {
      return {
        ok: false,
        outcome: "failed",
        result: `The elevated executor could not be reached: ${error instanceof Error ? error.message : String(error)}.`,
      };
    }
  }

  private signingKey(): Buffer {
    if (this.key) return this.key;
    return readFileSync(this.keyFile);
  }

  /**
   * Carries out one operation as part of an approved plan step. The authorization is made here,
   * for exactly these parameters, and used once.
   */
  async perform(
    op: OperationName,
    params: Params,
    step: Pick<StepRun, "job">,
  ): Promise<ElevatedResponse> {
    if (!step.job?.approvedAt)
      return {
        ok: false,
        outcome: "refused",
        result: "Elevated operations run only as a step of a plan the owner approved.",
      };
    // Admin rights are off: the approved step asks the owner and waits for their answer, instead
    // of failing with a setup step to go and find. Yes is theirs alone (their passkey and their
    // computer's password, in Settings); then this carries on by itself.
    if ((!this.transport || this.off) && this.gate) {
      const rights = (await this.state(true)).rights;
      if (rights) {
        const answer = await this.gate(describeRoot(op, params), {
          id: step.job.id,
          seq: step.job.seq,
        });
        if (!answer.granted) return { ok: false, outcome: "refused", result: answer.why };
      }
    }
    const transport = this.off ? undefined : this.transport;
    if (!transport) return { ok: false, outcome: "refused", result: (await this.state()).summary };
    let key: Buffer;
    try {
      key = this.signingKey();
    } catch {
      return {
        ok: false,
        outcome: "refused",
        result: `Hearth cannot read the executor's key (${this.keyFile}); the installer sets it up.`,
      };
    }
    // F31: the owner's passkey signs the action itself. A tap given when the plan was approved
    // covers it when it is exactly what was signed; otherwise the step waits for one more tap.
    let owner: OwnerApproval | undefined;
    const trusted = await this.trustedPasskeys();
    if (trusted) {
      const item: RootItem = {
        op,
        fingerprint: fingerprint(op, params),
        jobId: step.job.id,
        step: step.job.seq,
        expiresAt: new Date(Date.now() + SIGN_MS).toISOString(),
      };
      owner = this.approvals?.find(item);
      if (!owner) {
        if (!trusted.length || !this.approvals)
          return {
            ok: false,
            outcome: "refused",
            result:
              "Root actions need your passkey, and none is trusted yet. Run the root setup step again to choose yours.",
          };
        const r = await this.approvals.ask(
          step.job.id,
          step.job.seq,
          [item],
          [describeRoot(op, params)],
        );
        if ("refused" in r) return { ok: false, outcome: "refused", result: r.refused };
        owner = r;
      }
    }
    const now = Date.now();
    const auth = signAuthorization(key, {
      id: randomBytes(16).toString("hex"),
      op,
      fingerprint: fingerprint(op, params),
      jobId: step.job.id,
      step: step.job.seq,
      approvedBy: "you",
      approvedAt: step.job.approvedAt,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + AUTH_MS).toISOString(),
    });
    try {
      return await transport.send({
        v: PROTOCOL_VERSION,
        op,
        params,
        auth,
        ...(owner ? { owner } : {}),
      });
    } catch (error) {
      return {
        ok: false,
        outcome: "failed",
        result: `The elevated executor could not be reached: ${error instanceof Error ? error.message : String(error)}. Whether it acted is not known; check its log before trying again.`,
      };
    }
  }
}
