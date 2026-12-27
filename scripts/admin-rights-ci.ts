/**
 * Admin rights for Ember against a real sudo (CI only, run by scripts/test-elevation-install.sh
 * as an account that has a password and sudo rights, the way Hearth's own account does on a
 * get.sh installation). It uses the very code Hearth's switch uses to start sudo
 * (apps/server/src/admin/admin-rights-sudo.ts) and proves, on a real Linux machine:
 *
 * - a wrong password is refused and the setup script never starts;
 * - the right password runs the bundled setup, with --no-restart leaving the service running;
 * - the setup is the text handed over on sudo's input (as Hearth holds it in memory), not a file
 *   root opens, and a helper program that is not the one expected is refused;
 * - the password never appears in any process's arguments while that happens;
 * - sudo keeps no session afterwards (nothing else the account starts can ride on it);
 * - removing the helper works the same way.
 *
 *   node scripts/admin-rights-ci.ts <install-elevation.sh> <service> <folder> <password file>
 *
 * The password comes in a file only this account can read, never in an argument or the
 * environment (which is what the third check looks for).
 *
 * Node runs this TypeScript directly.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  classifySudo,
  realSudo,
  sudoNeedsPassword,
} from "../apps/server/src/admin/admin-rights-sudo.ts";

const [scriptFile, service, folder, passwordFile] = process.argv.slice(2);
const password = passwordFile ? fs.readFileSync(passwordFile, "utf8") : "";
// As Hearth does at start: the script's text and the helper's fingerprint, held in memory.
const script = scriptFile ? fs.readFileSync(scriptFile, "utf8") : "";
const helper = scriptFile
  ? path.resolve(scriptFile, "../../../apps/server/dist-elevated/hearth-elevated.js")
  : "";
const helperSha = helper ? createHash("sha256").update(fs.readFileSync(helper)).digest("hex") : "";
if (!script || !service || !folder || !password) {
  console.log("usage: admin-rights-ci.ts <script> <service> <folder> <password file>");
  process.exit(2);
}

const pass = (what: string) => console.log(`ok    ${what}`);
const fail = (what: string): never => {
  console.log(`FAIL  ${what}`);
  process.exit(1);
};
const bytes = () => Buffer.from(password, "utf8");
const mainPid = () =>
  execFileSync("systemctl", ["show", "-p", "MainPID", "--value", service], {
    encoding: "utf8",
  }).trim();

/** Every process's command line and environment this account may read, while sudo runs. */
function seenInProcesses(needle: string): string | undefined {
  for (const pid of fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d)))
    for (const file of ["cmdline", "environ"]) {
      try {
        if (fs.readFileSync(`/proc/${pid}/${file}`).includes(needle)) return `/proc/${pid}/${file}`;
      } catch {
        // Gone already, or another account's (environ): nothing this account could read.
      }
    }
  return undefined;
}

if (!(await sudoNeedsPassword())) fail("this account was expected to need a password for sudo");
pass("sudo asks this account for a password");

const wrong = await realSudo(script, ["--service", service, "--status"], Buffer.from("not it"));
if (classifySudo(wrong) !== "wrong-password" || wrong.started)
  fail(`a wrong password was not refused cleanly: ${JSON.stringify(wrong)}`);
pass("a wrong password is refused and the setup never starts");

const before = mainPid();
const args = [
  "--service",
  service,
  "--root",
  folder,
  "--operations",
  "file.write,revert,drive.health.read,drive.health.list",
  "--no-restart",
  "--helper-sha256",
  helperSha,
  // No passkey to trust here: the flag's own path still runs (and must change nothing).
  "--trust-passkey-json",
  "[]",
];

// A helper that is not the one Hearth started with is never installed.
const swapped = await realSudo(
  script,
  [...args.slice(0, -3), "0".repeat(64), "--trust-passkey-json", "[]"],
  bytes(),
);
if (classifySudo(swapped) !== "script-failed" || fs.existsSync("/etc/hearth/elevation.json"))
  fail(`a helper with another fingerprint was not refused: ${JSON.stringify(swapped)}`);
if (!/not the one this Hearth started with/.test(`${swapped.out}${swapped.err}`))
  fail(`the refusal did not say why: ${JSON.stringify(swapped)}`);
pass("a helper program that is not the expected one is refused, and nothing is installed");

let leaked: string | undefined;
const watching = setInterval(() => {
  leaked ??= seenInProcesses(password);
}, 5);
const secret = bytes();
const installed = await realSudo(script, args, secret);
clearInterval(watching);
if (classifySudo(installed) !== "ok")
  fail(`the setup did not run with the right password: ${JSON.stringify(installed)}`);
if (leaked) fail(`the password was visible in ${leaked}`);
if (`${installed.out}${installed.err}`.includes(password)) fail("the password was printed");
pass("the right password runs the setup; it is in no process's arguments or environment");
if (!fs.existsSync("/etc/hearth/elevation.json")) fail("the scope was not written");
if (!JSON.parse(fs.readFileSync("/etc/hearth/elevation.json", "utf8")).roots.includes(folder))
  fail("the scope lacks the folder that was asked for");
if (mainPid() !== before) fail(`--no-restart restarted ${service}`);
pass(`installed with the chosen scope, and ${service} was not restarted`);

// -k: sudo kept no session, so a later command from this account gets nothing without a password.
const ride = spawnSync("sudo", ["-n", "true"], { encoding: "utf8" });
if (ride.status === 0) fail("sudo kept a session that another command could use");
pass("sudo kept no session afterwards");

const removed = await realSudo(
  script,
  ["--service", service, "--uninstall", "--no-restart"],
  bytes(),
);
if (classifySudo(removed) !== "ok") fail(`removal did not run: ${JSON.stringify(removed)}`);
if (fs.existsSync("/etc/hearth/elevation.json")) fail("the scope is still there after removal");
if (mainPid() !== before) fail(`removal restarted ${service}`);
pass(`removed the same way, and ${service} was still not restarted`);
