import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LaunchError, launchFor } from "./launch";

/** Security checklist F3: programs start without any shell, so no argument is read as a command. */

/** npm's launcher for Codex, as it is installed on Windows. */
const NPM_SHIM = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*
`;

describe("security checklist (F3): no shell, ever", () => {
  const read = (text: string) => () => text;
  const shim = "C:\\Users\\x\\AppData\\Roaming\\npm\\codex.cmd";

  it("starts an npm launcher's own script with Node, never cmd.exe", () => {
    const l = launchFor(shim, {
      platform: "win32",
      node: "C:\\Hearth\\node\\node.exe",
      read: read(NPM_SHIM),
      exists: () => false,
    });
    expect(l).toEqual({
      command: "C:\\Hearth\\node\\node.exe",
      prefix: ["C:\\Users\\x\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js"],
    });
    // The launcher's own rule: the node.exe beside it when it has one.
    expect(
      launchFor(shim, { platform: "win32", read: read(NPM_SHIM), exists: () => true }).command,
    ).toBe("C:\\Users\\x\\AppData\\Roaming\\npm\\node.exe");
    // Older launchers write %~dp0.
    expect(
      launchFor(shim, {
        platform: "win32",
        node: "node.exe",
        read: read('@"%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*'),
        exists: () => false,
      }).prefix,
    ).toEqual([
      "C:\\Users\\x\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js",
    ]);
  });

  it("leaves real programs alone, and refuses a .cmd it can't start without the shell", () => {
    expect(launchFor("C:\\tools\\codex.exe", { platform: "win32" })).toEqual({
      command: "C:\\tools\\codex.exe",
      prefix: [],
    });
    expect(launchFor("/usr/local/bin/codex", { platform: "linux" })).toEqual({
      command: "/usr/local/bin/codex",
      prefix: [],
    });
    expect(() =>
      launchFor("C:\\tools\\odd.bat", { platform: "win32", read: read("echo %1 & del *") }),
    ).toThrow(LaunchError);
    expect(() =>
      launchFor("C:\\tools\\gone.cmd", {
        platform: "win32",
        read: () => {
          throw new Error("ENOENT");
        },
      }),
    ).toThrow(/can't read/);
  });

  it.runIf(process.platform === "win32")(
    "a picture named with & and quotes reaches the program as one plain argument",
    () => {
      // A real npm-style launcher whose script prints the arguments it was given.
      const dir = mkdtempSync(path.join(tmpdir(), "hearth-launch-"));
      mkdirSync(path.join(dir, "node_modules", "tool"), { recursive: true });
      writeFileSync(
        path.join(dir, "node_modules", "tool", "cli.js"),
        "process.stdout.write(JSON.stringify(process.argv.slice(2)))",
      );
      writeFileSync(
        path.join(dir, "tool.cmd"),
        NPM_SHIM.replace("@openai\\codex\\bin\\codex.js", "tool\\cli.js"),
      );
      const marker = path.join(dir, "ran.txt");
      const evil = `cat & echo pwned > "${marker}" & "quoted" ^ %PATH%.png`;
      const l = launchFor(path.join(dir, "tool.cmd"), { exists: () => false });
      const r = spawnSync(l.command, [...l.prefix, "-i", evil, "-C", "D:\\Hearth Projects"], {
        encoding: "utf8",
        windowsHide: true,
      });
      expect(JSON.parse(r.stdout)).toEqual(["-i", evil, "-C", "D:\\Hearth Projects"]);
      expect(spawnSync("cmd.exe", ["/d", "/c", "if", "exist", marker, "exit", "1"]).status).toBe(0);
    },
  );
});
