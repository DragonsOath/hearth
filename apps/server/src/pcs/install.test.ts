import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readInstallInfo } from "./install";
import { restartPlan, openNetworkPlan } from "./network";
import { uninstallPlan } from "./uninstall";
import { updatePlan } from "../updates/service";

describe("readInstallInfo", () => {
  it("reads install.json written by Windows PowerShell, byte-order mark and all", () => {
    const home = mkdtempSync(path.join(tmpdir(), "hearth-install-"));
    const app = path.join(home, "app");
    mkdirSync(app);
    writeFileSync(
      path.join(home, "install.json"),
      `${String.fromCharCode(0xfeff)}${JSON.stringify({ home, service: "Hearth", kind: "windows-sign-in-task" })}`,
    );
    expect(readInstallInfo(app)).toEqual({ kind: "windows-sign-in-task", home, service: "Hearth" });
  });

  it("treats a folder with no install.json as installed by hand", () => {
    const home = mkdtempSync(path.join(tmpdir(), "hearth-install-"));
    expect(readInstallInfo(path.join(home, "app"))).toBeNull();
  });

  it("knows it runs in the Docker image, and leaves updates and removal to Docker", () => {
    const home = mkdtempSync(path.join(tmpdir(), "hearth-install-"));
    const info = readInstallInfo(path.join(home, "app"), { HEARTH_CONTAINER: "1" });
    expect(info).toEqual({ kind: "docker-container" });
    expect(readInstallInfo(home, { HEARTH_CONTAINER: "1", HEARTH_CHANNEL: "fast" })?.channel).toBe(
      "fast",
    );
    const update = updatePlan(info, "linux", "1.2.3");
    expect(update.ok).toBe(false);
    expect(!update.ok && update.message).toMatch(/Docker container/);
    expect(uninstallPlan(info, false).ok).toBe(false);
    expect(openNetworkPlan(info, "linux").ok).toBe(false);
    // Restart: stop after the answer, and Docker's restart policy starts it again.
    const restart = restartPlan(info, "linux", 4321);
    expect(restart?.command).toBe(process.execPath);
    expect(restart?.args.join(" ")).toContain("process.kill(4321");
  });
});
