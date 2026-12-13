import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { resolvesToItself } from "./links";

const root = mkdtempSync(path.join(tmpdir(), "hearth-links-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("resolvesToItself", () => {
  const real = path.join(root, "real");
  mkdirSync(real);
  const file = path.join(real, "compose.yaml");
  writeFileSync(file, "services: {}\n");

  it("accepts a plain file and its folder", async () => {
    expect(await resolvesToItself(file)).toBe(true);
    expect(await resolvesToItself(real)).toBe(true);
  });

  it("refuses a file reached through a linked folder (a junction on Windows)", async () => {
    const link = path.join(root, "link");
    symlinkSync(real, link, process.platform === "win32" ? "junction" : "dir");
    expect(await resolvesToItself(path.join(link, "compose.yaml"))).toBe(false);
  });

  it.runIf(process.platform === "win32")(
    "accepts a Windows short (8.3) name for the same file",
    async () => {
      const long = path.join(root, "a folder with a long name");
      mkdirSync(long);
      const target = path.join(long, "Caddyfile");
      writeFileSync(target, "");
      const short = execSync(`for %I in ("${target}") do @echo %~sI`, {
        encoding: "utf8",
        shell: "cmd.exe",
      }).trim();
      // Only meaningful where the drive keeps short names (GitHub's runners and most PCs do).
      if (short.toLowerCase() !== target.toLowerCase())
        expect(await resolvesToItself(short)).toBe(true);
    },
  );
});
