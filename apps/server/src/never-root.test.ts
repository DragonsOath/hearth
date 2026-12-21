import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SERVER_ROOT } from "./config";
import { rootRefusal } from "./never-root";

/** Security checklist F2: Hearth never runs as root, whatever started it. */

describe("security checklist (F2): never as root", () => {
  it("refuses root and the root group, in plain words with the way forward", () => {
    expect(rootRefusal(0, 0)).toMatch(/won't run as root.*PUID and PGID.*1000.*99 and 100/);
    expect(rootRefusal(0, 1000)).toMatch(/won't run as root/);
    expect(rootRefusal(1000, 0)).toMatch(/won't run in the root group.*PGID/);
    expect(rootRefusal(1000, 1000)).toBeUndefined();
    expect(rootRefusal(99, 100)).toBeUndefined();
    // Windows has no uid: nothing to refuse there.
    expect(rootRefusal(undefined, undefined)).toBeUndefined();
  });

  const entrypoint = path.resolve(SERVER_ROOT, "../../deploy/docker/entrypoint.sh");
  const run = (env: Record<string, string>) => {
    const data = mkdtempSync(path.join(tmpdir(), "hearth-entry-"));
    try {
      return spawnSync("sh", [entrypoint, "true"], {
        env: { PATH: process.env.PATH ?? "", DC_DATA_DIR: data, CLAUDE_CODE: "no", ...env },
        encoding: "utf8",
      });
    } finally {
      rmSync(data, { recursive: true, force: true });
    }
  };

  it.skipIf(process.platform === "win32")(
    "the Docker image refuses PUID=0, PGID=0 and ids that aren't numbers",
    () => {
      for (const [env, why] of [
        [{ PUID: "0", PGID: "1000" }, /won't run as root \(PUID=0\)/],
        [{ PUID: "0" }, /won't run as root/],
        [{ PUID: "1000", PGID: "0" }, /root group \(PGID=0\)/],
        [{ PUID: "root" }, /PUID must be a number/],
        [{ PUID: "00" }, /won't run as root/],
        [{ PGID: "1000 0" }, /PGID must be a number/],
      ] as const) {
        const r = run(env);
        expect(r.status, JSON.stringify(env)).toBe(1);
        expect(r.stderr).toMatch(why);
      }
    },
  );
});
