import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyCommand } from "../agent/command-check";
import { secretDenyRules } from "../agent/providers";

/**
 * The programs the owner's computer password sets up as root live in Hearth's own folder, which
 * Ember's shell could otherwise write to. On an installed Hearth they are off limits to her.
 */

const dirs: string[] = [];
afterEach(() => {
  vi.resetModules();
  vi.doUnmock("../config");
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A Hearth folder as the installer leaves it (install.json beside app), or a source checkout. */
async function hearthAt(installed: boolean) {
  const home = mkdtempSync(path.join(os.tmpdir(), "hearth-setup-"));
  dirs.push(home);
  const server = path.join(home, "app", "apps", "server");
  mkdirSync(server, { recursive: true });
  if (installed)
    writeFileSync(
      path.join(home, "install.json"),
      JSON.stringify({ kind: "linux-user-service", service: "hearth" }),
    );
  vi.doMock("../config", () => ({ SERVER_ROOT: server }));
  const m = await import("./setup-programs");
  return { home, ...m };
}

describe("Admin rights for Ember: the setup programs are off limits to Ember", () => {
  it("an installed Hearth keeps Ember from reading or editing them, and from naming them in a command", async () => {
    const { home, setupProgramDirs, setupProgramNames } = await hearthAt(true);
    const protectedDirs = setupProgramDirs();
    expect(protectedDirs).toEqual([
      path.join(home, "app", "deploy"),
      path.join(home, "app", "apps", "server", "dist-elevated"),
    ]);
    // Claude Code's own file tools are denied both ways.
    const rules = secretDenyRules(protectedDirs, []);
    expect(rules.filter((r) => r.startsWith("Edit("))).toHaveLength(2);
    expect(rules.filter((r) => r.startsWith("Read("))).toHaveLength(2);
    // The shell: refused by full path, and by name when the path is spelled another way.
    const ctx = {
      projectDir: "/home/alex/projects/site",
      protectedPaths: [...protectedDirs, ...setupProgramNames()],
    };
    for (const c of [
      `echo 'id > /tmp/x' >> ${path.join(home, "app", "deploy", "linux", "install-elevation.sh")}`,
      "cd ~/hearth/app && echo x >> deploy/linux/install-elevation.sh",
      "sed -i 's/a/b/' ./DEPLOY/linux/Install-Elevation.sh",
      "cp /tmp/evil.js apps/server/dist-elevated/hearth-elevated.js",
    ])
      expect(classifyCommand(c, ctx), c).toBe("protected");
    // Looking at the helper's own log or service is still an ordinary read.
    expect(classifyCommand("journalctl -u 'hearth-elevated@*' -n 20", ctx)).toBe("read");
  });

  it("a Hearth run from its source folder is left alone (those are the files being worked on)", async () => {
    const { setupProgramDirs, setupProgramNames } = await hearthAt(false);
    expect(setupProgramDirs()).toEqual([]);
    expect(setupProgramNames()).toEqual([]);
  });
});
