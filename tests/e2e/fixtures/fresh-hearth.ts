import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { APIRequestContext } from "@playwright/test";

/**
 * The chaotic-user tests (12-13): each one gets a brand new Hearth of its own, never set up, in a
 * temp folder, with the same stand-ins as the other e2e servers (sample machine, stand-in apps and
 * AI). It can be stopped and started again on the same data, the way a PC reboots mid-install.
 */
export interface FreshHearth {
  url: string;
  dir: string;
  setupCode: () => string;
  stop: () => Promise<void>;
  start: () => Promise<void>;
}

export const OWNER_PASSWORD = "chaos e2e owner password";

// Their own ports, past the shared e2e servers (playwright.config.ts uses the first five).
let nextPort = Number(process.env.DC_E2E_PORT || 7410) + 40;

export async function freshHearth(extraEnv: Record<string, string> = {}): Promise<FreshHearth> {
  const port = nextPort++;
  const dir = mkdtempSync(path.join(tmpdir(), "hearth-e2e-chaos-"));
  const url = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;
  const start = async () => {
    child = spawn(process.execPath, ["apps/server/dist/index.js"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "production",
        DC_PORT: String(port),
        DC_DATA_DIR: dir,
        DC_ADDONS_DIR: path.resolve("tests/e2e/fixtures/addons"),
        DC_FAKE_DISCOVERY: "1",
        DC_MONITOR: "off",
        DC_BACKUPS: "off",
        DC_FAKE_AGENT: "1",
        DC_VOICE_SHARE_PORT: "0",
        DC_FAKE_APPS: "1",
        DC_FAKE_MEMORY: "1",
        DC_FAKE_VOICE: "1",
        DC_FAKE_RAID: "1",
        DC_FAKE_DISCORD_BOT: "1",
        DC_UPDATE_CHECK: "off",
        ...extraEnv,
      },
      stdio: "ignore",
    });
    for (let i = 0; i < 120; i++) {
      const up = await fetch(`${url}/api/health`).then(
        (r) => r.ok,
        () => false,
      );
      if (up) return;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`The test Hearth on port ${port} did not start.`);
  };
  const stop = async () => {
    const c = child;
    child = undefined;
    if (!c || c.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      c.once("exit", () => resolve());
      c.kill();
    });
  };
  await start();
  return {
    url,
    dir,
    setupCode: () => readFileSync(path.join(dir, "setup-code.txt"), "utf8").trim(),
    stop,
    start,
  };
}

/** Claims a fresh Hearth the way its owner would, through the API; the request is signed in. */
export async function claim(request: APIRequestContext, h: FreshHearth) {
  const r = await request.post(`${h.url}/api/auth/setup`, {
    data: { code: h.setupCode(), password: OWNER_PASSWORD },
  });
  if (!r.ok()) throw new Error(`Claiming the test Hearth: ${r.status()} ${await r.text()}`);
  return (await r.json()) as { recoveryKey: string };
}
