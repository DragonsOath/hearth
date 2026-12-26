import type { SudoRunner } from "./admin-rights-sudo";
import type { Probe, RightsDeps } from "./admin-rights";
import type { Elevation, ElevationTransport } from "./elevation";
import { PROTOCOL_VERSION, type OperationName } from "../elevated/protocol";
import { ownerKeyOf } from "./root-passkeys";

/**
 * A simulated Linux machine for Admin rights for Ember (browser tests and the demo,
 * DC_FAKE_ADMIN_RIGHTS=1): a stand-in sudo that knows one password and a stand-in admin helper
 * that keeps the scope it was set up with. Nothing on the real machine is asked or changed, and
 * no real password is ever involved. The switch, the passkey tap and the routes are the real ones.
 */

/** The only password the stand-in sudo accepts. */
export const SAMPLE_PASSWORD = "the computer's password";

/** The simulated setup script and helper: named, so tests can see they are what sudo was given. */
export const SAMPLE_SCRIPT = "#!/usr/bin/env bash\n# the simulated install-elevation.sh\n";
export const SAMPLE_HELPER_SHA = "ab".repeat(32);

const FOLDERS = ["/srv/docker/compose", "/srv/docker/config", "/mnt/media", "/etc/caddy"];
const SCRIPT_DIR = "/home/sam/hearth/app";

interface Scope {
  roots: string[];
  units: string[];
  operations: string[];
}

export function sampleRights(
  elevation: Elevation,
  /** The owner's passkeys in Hearth, which the stand-in setup trusts as the real one does. */
  passkeys: () => Promise<{ id: string; name: string; rpId: string }[]>,
): Pick<
  RightsDeps,
  | "platform"
  | "probe"
  | "sudo"
  | "connect"
  | "account"
  | "computer"
  | "appDir"
  | "suggestedRoots"
  | "env"
  | "fallbackTarget"
  | "sealed"
  | "keyOf"
> & { installed: () => boolean; reset: () => void; calls: string[][] } {
  let scope: Scope | undefined;
  let trusted: { id: string; name: string; rpId: string }[] = [];
  const calls: string[][] = [];
  const probe: Probe = {
    exists: (p) =>
      p.startsWith(SCRIPT_DIR) || p === "/usr/bin/sudo" || FOLDERS.some((f) => f === p),
    read: (p) =>
      p === "/proc/self/cgroup"
        ? "0::/user.slice/user-1000.slice/user@1000.service/app.slice/hearth.service\n"
        : p === "/proc/self/status"
          ? "Name:\tnode\nNoNewPrivs:\t0\n"
          : undefined,
    isDir: (p) => FOLDERS.includes(p),
    real: (p) => (FOLDERS.includes(p) ? p : undefined),
    sha256: () => SAMPLE_HELPER_SHA,
  };
  const values = (args: readonly string[], flag: string) =>
    args.flatMap((a, i) => (a === flag && args[i + 1] !== undefined ? [args[i + 1]!] : []));
  const sudo: SudoRunner = async (script, args, password) => {
    // The check "does this account need a password at all": it does.
    if (script === "true")
      return { started: false, code: 1, out: "", err: "sudo: a password is required\n" };
    if (!password || password.toString("utf8") !== SAMPLE_PASSWORD)
      return {
        started: false,
        code: 1,
        out: "",
        err: "Sorry, try again.\nsudo: no password was provided\nsudo: 1 incorrect password attempt\n",
      };
    calls.push([...args]);
    if (args.includes("--uninstall")) {
      scope = undefined;
      return { started: true, code: 0, out: "== Removing the elevated executor\n", err: "" };
    }
    // The same arithmetic as install-elevation.sh's scope step.
    const ops = values(args, "--operations")[0]?.split(",").filter(Boolean);
    const next: Scope = {
      roots: values(args, "--root").length ? values(args, "--root") : (scope?.roots ?? []),
      units: values(args, "--unit").length ? values(args, "--unit") : (scope?.units ?? []),
      operations: ops ?? scope?.operations ?? [],
    };
    const drop = (list: string[], flag: string) =>
      list.filter((x) => !values(args, flag).includes(x));
    next.roots = drop(
      [...new Set([...next.roots, ...values(args, "--add-root")])],
      "--remove-root",
    );
    next.units = drop(
      [...new Set([...next.units, ...values(args, "--add-unit")])],
      "--remove-unit",
    );
    next.operations = drop(
      [...new Set([...next.operations, ...values(args, "--add-operation")])],
      "--remove-operation",
    ).filter((o) => o !== "unit.control");
    if (next.units.length) next.operations.push("unit.control");
    // As the real setup does: with nothing trusted yet, the one passkey it was handed (the one
    // the owner just used); otherwise Hearth's list, as at a terminal.
    if (!scope || !trusted.length) {
      const handed = values(args, "--trust-passkey-json")[0];
      trusted = handed
        ? (JSON.parse(handed) as { id: string; name: string; rpId: string }[]).map((k) => ({
            id: k.id,
            name: k.name,
            rpId: k.rpId,
          }))
        : await passkeys();
    }
    scope = next;
    return {
      started: true,
      code: 0,
      out: "== Scope\n== Units\n",
      err: "",
    };
  };
  const transport: ElevationTransport = {
    send: async (req) => {
      if (!scope) throw new Error("connect ENOENT /run/hearth/elevated.sock");
      if (req.op !== "status")
        return {
          ok: false,
          outcome: "refused",
          result: "This is a simulated admin helper: it describes itself and changes nothing.",
        };
      return {
        ok: true,
        outcome: "done",
        result: "ready",
        status: {
          version: PROTOCOL_VERSION,
          operations: scope.operations as OperationName[],
          roots: scope.roots,
          units: scope.units,
          backupRoot: "/srv/backups",
          auditLog: "/var/log/hearth/elevated.jsonl",
          problems: [],
          ownerKeys: trusted,
        },
      };
    },
  };
  return {
    platform: "linux",
    env: {},
    probe,
    sudo,
    connect: () => elevation.connect({ transport }),
    account: "sam",
    computer: "homeserver",
    appDir: SCRIPT_DIR,
    sealed: { script: SAMPLE_SCRIPT, helperSha: SAMPLE_HELPER_SHA },
    // The browser tests' stand-in authenticator may make a kind of passkey the real helper
    // can't check; the simulated helper checks nothing, so any passkey stands for itself here.
    keyOf: (row) =>
      ownerKeyOf(row) ?? {
        id: row.id,
        name: row.name,
        rpId: row.rpId,
        addedAt: row.createdAt,
        alg: -7,
        jwk: { kty: "EC", crv: "P-256", x: "simulated", y: "simulated" },
      },
    fallbackTarget: { service: "hearth", userService: true },
    suggestedRoots: async () => ["/srv/docker/compose", "/srv/docker/config"],
    installed: () => Boolean(scope),
    reset: () => {
      scope = undefined;
      trusted = [];
      calls.length = 0;
    },
    calls,
  };
}
