import type { SudoRunner } from "./admin-rights-sudo";
import type { Probe, RightsDeps } from "./admin-rights";
import type { Elevation, ElevationTransport } from "./elevation";
import { PROTOCOL_VERSION, type OperationName } from "../elevated/protocol";

/**
 * A simulated Linux machine for Admin rights for Ember (browser tests and the demo,
 * DC_FAKE_ADMIN_RIGHTS=1): a stand-in sudo that knows one password and a stand-in admin helper
 * that keeps the scope it was set up with. Nothing on the real machine is asked or changed, and
 * no real password is ever involved. The switch, the passkey tap and the routes are the real ones.
 */

/** The only password the stand-in sudo accepts. */
export const SAMPLE_PASSWORD = "the computer's password";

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
  };
  const values = (args: readonly string[], flag: string) =>
    args.flatMap((a, i) => (a === flag && args[i + 1] !== undefined ? [args[i + 1]!] : []));
  const sudo: SudoRunner = async (script, args, password) => {
    // The check "does this account need a password at all": it does.
    if (script === "-c")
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
    if (!scope || !trusted.length) trusted = await passkeys();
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
