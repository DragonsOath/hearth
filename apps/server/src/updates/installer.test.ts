import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SERVER_ROOT } from "../config";

/**
 * The one-command installers' questions (deploy/get.sh, deploy/get.ps1). Run by a script or an AI
 * assistant there is no terminal to ask in: every question takes "no" and says what it chose, so
 * an unattended install never opens Hearth to the home network on its own.
 */
const REPO_ROOT = path.resolve(SERVER_ROOT, "../..");
const GET_SH = path.join(REPO_ROOT, "deploy/get.sh").replaceAll("\\", "/");
const GET_PS1 = path.join(REPO_ROOT, "deploy/get.ps1");

const hasBash = spawnSync("bash", ["-c", "true"], { windowsHide: true }).status === 0;
const hasSetsid =
  process.platform !== "win32" && spawnSync("setsid", ["true"], { windowsHide: true }).status === 0;

/** Runs one of get.sh's choice functions with no terminal (its own session, stdin closed). */
function choose(fn: string, env: Record<string, string> = {}) {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("HEARTH_")),
  );
  const script = `HEARTH_GET_FUNCTIONS_ONLY=1 source "${GET_SH}" && ${fn}`;
  // A new session (setsid) has no controlling terminal, so /dev/tty can't be opened, as for an
  // agent. Where setsid is missing (Git Bash on Windows) there is no terminal to open anyway.
  const [cmd, args] = hasSetsid ? ["setsid", ["bash", "-c", script]] : ["bash", ["-c", script]];
  const r = spawnSync(cmd, args, {
    env: { ...clean, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    windowsHide: true,
  });
  return { code: r.status, out: (r.stdout ?? "").trim(), err: r.stderr ?? "" };
}

describe.skipIf(!hasBash)("get.sh with no terminal", () => {
  it("run from inside an install, it is that install, never the default one (11-21)", () => {
    // A second Hearth's own get.sh --uninstall removed the first one: the goodbye line's command.
    const dir = mkdtempSync(path.join(os.tmpdir(), "hearth-second-"));
    mkdirSync(path.join(dir, "app", "deploy"), { recursive: true });
    copyFileSync(GET_SH, path.join(dir, "app", "deploy", "get.sh"));
    writeFileSync(path.join(dir, "install.json"), '{ "service": "hearth-second" }');
    const run = (sh: string, env: Record<string, string> = {}) =>
      spawnSync("bash", ["-c", `HEARTH_GET_FUNCTIONS_ONLY=1 source "${sh}" && install_home`], {
        env: { PATH: process.env.PATH ?? "", HOME: "/home/alex", ...env },
        encoding: "utf8",
        windowsHide: true,
      }).stdout.trim();
    const sh = path.join(dir, "app", "deploy", "get.sh").replaceAll("\\", "/");
    // Its own folder (bash may spell it /c/... on Windows: compare the folder's name).
    expect(run(sh)).toMatch(new RegExp(`${path.basename(dir)}$`));
    // Downloaded (no install around it): the default folder. HEARTH_HOME always wins.
    expect(run(GET_SH)).toBe("/home/alex/hearth");
    expect(run(sh, { HEARTH_HOME: "/srv/h" })).toBe("/srv/h");
  });

  it("keeps Hearth on this computer and says so", () => {
    const r = choose("choose_network");
    expect(r.code).toBe(0);
    expect(r.out).toBe("no");
    expect(r.err).toContain("No terminal to ask in");
    expect(r.err).toContain("Home network: no");
    expect(r.err).toContain("HEARTH_NETWORK=yes");
  });

  it("takes the person's answer when an agent passes it", () => {
    expect(choose("choose_network", { HEARTH_NETWORK: "yes" }).out).toBe("yes");
    expect(choose("choose_network", { HEARTH_NETWORK: "no" }).out).toBe("no");
    expect(choose("choose_network", { HEARTH_NETWORK: "yes" }).err).toContain("Home network: yes");
    expect(choose("choose_network", { HEARTH_NETWORK: "maybe" }).code).not.toBe(0);
  });

  it("never opens a joining PC to the network", () => {
    expect(choose("choose_network", { HEARTH_JOIN: "http://10.0.0.2:7600/join?code=x" }).out).toBe(
      "no",
    );
  });

  it("sets up the admin helper only when HEARTH_HELPER=yes", () => {
    expect(choose("choose_helper").out).toBe("no");
    expect(choose("choose_helper", { HEARTH_HELPER: "no" }).out).toBe("no");
    expect(choose("choose_helper", { HEARTH_HELPER: "yes" }).out).toBe("yes");
    expect(choose("choose_helper", { HEARTH_HELPER: "sure" }).code).not.toBe(0);
  });

  it("follows the stable channel unless fast is asked for", () => {
    expect(choose("choose_channel").out).toBe("stable");
    expect(choose("choose_channel", { HEARTH_CHANNEL: "fast" }).out).toBe("fast");
    expect(choose("choose_channel", { HEARTH_CHANNEL: "beta" }).code).not.toBe(0);
  });
});

describe("the installers' text", () => {
  const sh = readFileSync(GET_SH, "utf8");
  const ps1 = readFileSync(GET_PS1, "utf8");

  it("get.sh no longer asks about the admin helper during install", () => {
    expect(sh).not.toMatch(/Set up the admin helper\? \[/);
    expect(sh).toContain("Admin helper: not set up. If a plan needs Docker or Tailscale");
  });

  it("get.sh picks releases by channel and never moves to an older one", () => {
    expect(sh).toContain("select(.isPrerelease | not)");
    expect(sh).toContain("releases/latest");
    expect(sh).toContain("so it stays as it is");
    expect(sh).toContain('"channel": "$channel"');
  });

  it("get.ps1 takes no with no one to ask, and follows a channel", () => {
    expect(ps1).toContain("No one to ask, so Hearth stays on this PC only (home network: no).");
    expect(ps1).toContain('Write-Host "Home network: $Network"');
    expect(ps1).toContain("-not $_.prerelease");
    expect(ps1).toContain("channel = $Channel");
  });
});

/**
 * get.ps1 rewrote the Hearth window shortcuts to localhost on every update (12-23). On a PC
 * joined to another Hearth, localhost bounces to the hub's plain http address, where the
 * microphone is blocked; the owner's shortcuts pointed at the hub's https address and an update
 * undid that. KeptAppAddress, taken out of get.ps1 as written, decides what an update keeps.
 */
describe.skipIf(process.platform !== "win32")("get.ps1 keeps a shortcut's own address", () => {
  function kept(args: string | null): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "hearth-lnk-"));
    const lnk = path.join(dir, "Hearth.lnk");
    const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
    const make =
      args === null
        ? ""
        : `$l = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(lnk)}); ` +
          `$l.TargetPath = 'C:/Windows/notepad.exe'; $l.Arguments = ${q(args)}; $l.Save(); `;
    const script =
      `$ast = [Management.Automation.Language.Parser]::ParseFile(${q(GET_PS1)}, [ref]$null, [ref]$null); ` +
      `$fn = $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'KeptAppAddress' }, $true) | Select-Object -First 1; ` +
      `. ([ScriptBlock]::Create($fn.Extent.Text)); ${make}` +
      `$r = KeptAppAddress ${q(lnk)}; if ($r) { $r } else { 'none' }`;
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      windowsHide: true,
    });
    return (r.stdout ?? "").trim() || `error: ${r.stderr}`;
  }
  const base =
    '--user-data-dir="C:/Users/alex/AppData/Local/Hearth/app-window" --no-first-run --no-default-browser-check --autoplay-policy=no-user-gesture-required';

  it("keeps an https address the person set", () => {
    expect(kept(`${base} --app=https://hearth.example.com/?window=app`)).toBe(
      "https://hearth.example.com/?window=app",
    );
  });

  it("rewrites the default localhost one, and a fresh install has nothing to keep", () => {
    expect(kept(`${base} --app=http://localhost:7600/?window=app`)).toBe("none");
    expect(kept(`${base} --app=http://127.0.0.1:7601/?window=app`)).toBe("none");
    expect(kept(null)).toBe("none");
  });

  it("ignores anything that is not a web address", () => {
    expect(kept(`${base} --app=file:///C:/x.html`)).toBe("none");
    expect(kept(base)).toBe("none");
  });

  it("uses the kept address for the shortcut, its taskbar ID, and hearth:// links", () => {
    const ps1 = readFileSync(GET_PS1, "utf8");
    expect(ps1).toContain("--autoplay-policy=no-user-gesture-required --app=$address");
    expect(ps1).toContain("$u = [Uri]$address");
    expect(ps1).toContain('"--app=$openUrl`$page`${sep}window=app"');
  });
});
