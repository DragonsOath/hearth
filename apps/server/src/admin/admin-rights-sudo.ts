import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

/**
 * How Hearth runs its own bundled setup script as administrator when the owner turns on Admin
 * rights for Ember (admin/admin-rights.ts). Node built-ins only, so the Linux CI job can run this
 * very file against a real sudo (scripts/admin-rights-ci.ts).
 *
 * The owner's computer password is the most sensitive thing Hearth ever touches, so the rules
 * here are strict:
 * - It arrives as bytes and is handed to sudo on its standard input (`sudo -S`), never as an
 *   argument (anyone on the machine can read arguments) and never in the environment.
 * - `-k` makes sudo ask every time and remember nothing afterwards, so no later command from
 *   Hearth's account (Ember's shell included) can ride on this one.
 * - The bytes are overwritten as soon as sudo has them. The caller overwrites its own copy too.
 * - Whatever sudo or the script prints has the password cut out before anyone sees it, in case
 *   a tool ever echoed it.
 * - The command is fixed: bash, a constant one-line wrapper, and the script with checked
 *   arguments. There is no shell string built from input.
 */

/** Printed by the wrapper once sudo has let it start: tells "sudo said no" from "the script failed". */
export const STARTED_MARK = "hearth-admin-rights: started";

/** Runs the script given as its arguments, after saying it started. A constant: nothing is spliced in. */
const WRAPPER = `printf '%s\\n' '${STARTED_MARK}'; exec /bin/bash "$@"`;

const SUDO_PATHS = ["/usr/bin/sudo", "/bin/sudo", "/usr/local/bin/sudo"];

/** The only environment sudo and the script get: fixed paths and plain English messages. */
const ENV = { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C", LANG: "C" };

const MAX_OUTPUT = 64 * 1024;

export interface SudoResult {
  /** sudo let the command start (the script itself ran). */
  started: boolean;
  code: number | null;
  /** What the script printed, password removed, the start mark removed. */
  out: string;
  err: string;
  /** sudo could not be started at all. */
  spawnError?: string;
  timedOut?: boolean;
}

export type SudoOutcome =
  | "ok"
  | "wrong-password"
  | "not-admin"
  | "locked-service"
  | "needs-terminal"
  | "account-locked"
  | "no-sudo"
  | "script-failed"
  | "failed";

/**
 * Runs `script args...` as root through sudo. `password` null means sudo is asked without one
 * (an account that may use sudo without a password); it then fails rather than wait.
 */
export type SudoRunner = (
  script: string,
  args: readonly string[],
  password: Buffer | null,
  opts?: { cwd?: string; timeoutMs?: number },
) => Promise<SudoResult>;

export function findSudo(exists: (p: string) => boolean = existsSync): string | undefined {
  return SUDO_PATHS.find((p) => exists(p));
}

/** The exact command line sudo is started with. The password is never part of it. */
export function sudoArgv(script: string, args: readonly string[], withPassword: boolean): string[] {
  return [
    "-k",
    ...(withPassword ? ["-S", "-p", ""] : ["-n"]),
    "--",
    "/bin/bash",
    "-c",
    WRAPPER,
    "hearth-admin-rights",
    script,
    ...args,
  ];
}

/** Every copy of `secret` in `text` replaced, so output can be shown and logged. */
export function withoutSecret(text: string, secret: Buffer | null): string {
  if (!secret || secret.length === 0) return text;
  const s = secret.toString("utf8");
  return s.length ? text.split(s).join("[removed]") : text;
}

export const realSudo: SudoRunner = (script, args, password, opts = {}) =>
  new Promise<SudoResult>((resolve) => {
    const sudo = findSudo();
    if (!sudo) {
      resolve({ started: false, code: null, out: "", err: "", spawnError: "ENOENT" });
      return;
    }
    const child = spawn(sudo, sudoArgv(script, args, password !== null), {
      env: ENV,
      cwd: opts.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = setTimeout(
      () => {
        timedOut = true;
        child.kill("SIGKILL");
      },
      opts.timeoutMs ?? 4 * 60_000,
    );
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      if (out.length < MAX_OUTPUT) out += d;
    });
    child.stderr.on("data", (d: string) => {
      if (err.length < MAX_OUTPUT) err += d;
    });
    // sudo may exit before reading (no sudo rights at all, a locked service): not an error here.
    child.stdin.on("error", () => undefined);
    if (password !== null) {
      // One line, as sudo -S reads it. Built in its own buffer so it can be overwritten.
      const line = Buffer.alloc(password.length + 1);
      password.copy(line);
      line[password.length] = 0x0a;
      child.stdin.end(line, () => line.fill(0));
    } else child.stdin.end();
    const done = (code: number | null, spawnError?: string) => {
      clearTimeout(timer);
      const clean = (s: string) => withoutSecret(s, password);
      const started = out.includes(STARTED_MARK);
      resolve({
        started,
        code,
        out: clean(out).replace(`${STARTED_MARK}\n`, ""),
        err: clean(err),
        ...(spawnError ? { spawnError } : {}),
        ...(timedOut ? { timedOut } : {}),
      });
    };
    child.on("error", (e: NodeJS.ErrnoException) => done(null, e.code ?? e.message));
    child.on("close", (code) => done(code));
  });

/** What happened, from sudo's own words (read in plain English: LC_ALL=C). */
export function classifySudo(r: SudoResult): SudoOutcome {
  if (r.spawnError) return r.spawnError === "ENOENT" ? "no-sudo" : "failed";
  if (r.started) return r.code === 0 ? "ok" : "script-failed";
  const e = r.err;
  if (/no new privileges/i.test(e)) return "locked-service";
  if (/not in the sudoers file|is not allowed to (run|execute)|may not run sudo/i.test(e))
    return "not-admin";
  if (/account.*(locked|expired)|temporarily locked|faillock/i.test(e)) return "account-locked";
  if (
    /incorrect password|sorry, try again|no password was provided|a password is required|authentication fail/i.test(
      e,
    )
  )
    return "wrong-password";
  if (/a terminal is required|must have a tty|no tty present/i.test(e)) return "needs-terminal";
  return "failed";
}

/** Whether this account may use sudo without typing a password at all (nothing is then asked). */
export async function sudoNeedsPassword(run: SudoRunner = realSudo): Promise<boolean> {
  const r = await run("-c", ["true"], null, { timeoutMs: 15_000 });
  return !(r.started && r.code === 0);
}
