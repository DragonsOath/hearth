import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { codexProgram } from "./runners";

describe("Codex on Windows", () => {
  it("uses Codex's own program from the npm package instead of its codex.cmd launcher", () => {
    const npm = mkdtempSync(path.join(tmpdir(), "codex-npm-"));
    const launcher = path.join(npm, "codex.cmd");
    writeFileSync(launcher, "@echo off");
    // No program in the package yet: the launcher stays.
    expect(codexProgram(launcher)).toBe(launcher);
    const arch = process.arch === "arm64" ? "arm64" : "x64";
    const triple = arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
    const bin = path.join(
      npm,
      "node_modules",
      "@openai",
      "codex",
      "node_modules",
      "@openai",
      `codex-win32-${arch}`,
      "vendor",
      triple,
      "bin",
    );
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, "codex.exe"), "");
    expect(codexProgram(launcher)).toBe(path.join(bin, "codex.exe"));
    // A program given directly is used as it is.
    expect(codexProgram("/usr/local/bin/codex")).toBe("/usr/local/bin/codex");
  });
});
