import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations, type DbHandle } from "../db/client";
import * as t from "../db/schema";
import { testPasskey } from "../elevated/test-passkey";
import { listAudit } from "../store/audit";
import {
  AdminRights,
  MAX_WRONG,
  changeArgs,
  checkScope,
  detectTarget,
  fileProbe,
  groupsOf,
  installArgs,
  realProbe,
  removeArgs,
  rootProblem,
  type Probe,
  type RightsDeps,
} from "./admin-rights";
import {
  SAMPLE_HELPER_SHA,
  SAMPLE_PASSWORD,
  SAMPLE_SCRIPT,
  sampleRights,
} from "./admin-rights-sample";
import {
  SCRIPT_MARK,
  STARTED_MARK,
  classifySudo,
  passwordLine,
  sudoArgv,
  withoutSecret,
  type SudoResult,
  type SudoRunner,
} from "./admin-rights-sudo";
import { Elevation } from "./elevation";

/**
 * Admin rights for Ember: the switch that sets up the admin helper with the owner's passkey and
 * their computer's password. sudo is a stand-in here; the real one is exercised on Linux in CI
 * (scripts/admin-rights-ci.ts).
 */

const handles: DbHandle[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const h of handles.splice(0)) h.close();
});

const WHERE = { origin: "https://hearth.example", rpId: "hearth.example" };
const SESSION = "session-1";
/** A password with shell and quote characters, to prove none of it is ever interpreted. */
const TRICKY = `p'a"s$(touch /tmp/x)\`id\`; rm -rf ~ \\ wörd`;

async function harness(over: Partial<RightsDeps> = {}, opts: { passkey?: boolean } = {}) {
  const handle = openDatabase(":memory:");
  handles.push(handle);
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  const passkey = testPasskey(WHERE.rpId, "Phone");
  if (opts.passkey !== false) {
    const jwk = passkey.key.jwk as { x: string; y: string };
    const cose = isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x, "base64url")],
        [-3, Buffer.from(jwk.y, "base64url")],
      ]),
    );
    await handle.db.insert(t.passkeys).values({
      id: passkey.key.id,
      name: "Phone",
      publicKey: Buffer.from(cose).toString("base64url"),
      counter: 0,
      transports: ["internal"],
      rpId: WHERE.rpId,
      createdAt: "2026-12-20T00:00:00.000Z",
    });
  }
  const elevation = new Elevation({ key: Buffer.alloc(32, 7) });
  const sample = sampleRights(elevation, async () => [
    { id: passkey.key.id, name: "Phone", rpId: WHERE.rpId },
  ]);
  /** Everything sudo was started with, and the password as it was at that moment. */
  const sudoCalls: { script: string; args: string[]; password: string | null }[] = [];
  const sudo: SudoRunner = async (script, args, password, o) => {
    if (script !== "true")
      sudoCalls.push({
        script,
        args: [...args],
        password: password ? password.toString("utf8") : null,
      });
    return sample.sudo!(script, args, password, o);
  };
  const exported: number[] = [];
  const rights = new AdminRights({
    handle,
    elevation,
    ...sample,
    sudo,
    exportPasskeys: async () => void exported.push(Date.now()),
    ...over,
  });
  elevation.useRightsGate(rights.gate);
  /** The owner's tap over whatever `begin` asked to be signed. */
  const tap = async (challenge: string): Promise<AuthenticationResponseJSON> => {
    // The stand-in passkey always signs with the same use count; a real one counts up.
    await handle.db.update(t.passkeys).set({ counter: 0 });
    const a = passkey.approve([], { challenge, origin: WHERE.origin }).assertion;
    return {
      id: a.credentialId,
      rawId: a.credentialId,
      type: "public-key",
      clientExtensionResults: {},
      response: {
        authenticatorData: a.authenticatorData,
        clientDataJSON: a.clientDataJSON,
        signature: a.signature,
      },
    };
  };
  /** Passkey tap, then the password: one whole try at a change. */
  const attempt = async (
    action: Parameters<AdminRights["begin"]>[2],
    password: string | null,
    scope?: unknown,
    /** The question of Ember's the owner is answering, when they came from its Yes. */
    answering?: string,
  ) => {
    const b = await rights.begin(SESSION, WHERE, action, scope);
    const { ticket } = await rights.confirm(SESSION, WHERE, await tap(b.options.challenge));
    const bytes = password === null ? null : Buffer.from(password, "utf8");
    const result = await rights.apply(SESSION, ticket, bytes, answering);
    return { result, bytes, ticket };
  };
  return { handle, rights, elevation, sample, sudoCalls, passkey, tap, attempt, exported };
}

/** Every place Hearth keeps anything: the password must be in none of them. */
async function everythingStored(handle: DbHandle) {
  const rows = [
    await handle.db.select().from(t.auditLog),
    await handle.db.select().from(t.settings),
    await handle.db.select().from(t.jobs),
    await handle.db.select().from(t.jobSteps),
  ];
  return JSON.stringify(rows);
}

describe("Admin rights for Ember: the switch", () => {
  it("is off until the owner turns it on, and says plainly what it will include", async () => {
    const { rights, elevation } = await harness();
    const v = await rights.view(WHERE);
    expect(v.state).toBe("off");
    expect(v.blocked).toBeUndefined();
    expect(v.account).toBe("sam");
    expect(v.needsPassword).toBe(true);
    expect(v.passkeys).toEqual([
      { name: "Phone", idEnd: expect.any(String), addedAt: expect.any(String), here: true },
    ]);
    // The folders Hearth already manages, and reading drive health: nothing wider.
    expect(v.suggested).toEqual({
      roots: ["/srv/docker/compose", "/srv/docker/config"],
      units: [],
      groups: ["files", "drive-read"],
    });
    // Until then every admin step is refused, with where the switch is (never a terminal).
    const st = await elevation.state(true);
    expect(st).toMatchObject({ available: false, rights: "not-set-up" });
    expect(st.summary).toContain("Settings, Security, Admin rights for Ember");
    expect(st.summary).not.toMatch(/install-elevation|sudo |terminal/);
  });

  it("turns on with a passkey tap and the computer's password, which is used once and kept nowhere", async () => {
    const h = await harness();
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.join(" "))),
    );
    const out: string[] = [];
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((c: unknown) => (out.push(String(c)), true));
    let bytes: Buffer | null;
    let result;
    try {
      // The stand-in sudo accepts one password; here it is given characters a shell would act on.
      h.rights.use({
        sudo: async (script, args, password, o) => {
          if (script !== "true")
            h.sudoCalls.push({ script, args: [...args], password: password!.toString("utf8") });
          return h.sample.sudo!(
            script,
            args,
            password && password.toString("utf8") === TRICKY
              ? Buffer.from(SAMPLE_PASSWORD)
              : password,
            o,
          );
        },
      });
      ({ result, bytes } = await h.attempt("on", TRICKY));
    } finally {
      for (const s of spies) s.mockRestore();
      write.mockRestore();
    }
    expect(result.ok, result.message).toBe(true);
    expect(result.view.state).toBe("on");
    expect(result.message).toContain("Each change still needs your approval and your passkey");
    // sudo got the fixed script, checked arguments, and the password on its input only.
    expect(h.sudoCalls).toHaveLength(1);
    const call = h.sudoCalls[0]!;
    // The script is the text this Hearth started with, from memory: never a path root would open.
    expect(call.script).toBe(SAMPLE_SCRIPT);
    expect(call.args).toEqual([
      "--service",
      "hearth",
      "--user-service",
      "--root",
      "/srv/docker/compose",
      "--root",
      "/srv/docker/config",
      "--operations",
      "file.write,file.restore,file.permissions,file.remove,file.rename,file.copy,dir.create,dir.remove,compose.apply,compose.down,revert,drive.health.read,drive.health.list",
      "--no-restart",
      // Root checks its own copy of the helper against the one this Hearth started with...
      "--helper-sha256",
      SAMPLE_HELPER_SHA,
      // ...and is told to trust exactly the passkey the owner just used, nothing read from disk.
      "--trust-passkey-json",
      expect.any(String),
    ]);
    expect(JSON.parse(call.args.at(-1)!)).toEqual([
      {
        id: h.passkey.key.id,
        name: "Phone",
        rpId: WHERE.rpId,
        alg: -7,
        jwk: expect.objectContaining({ kty: "EC", crv: "P-256", x: h.passkey.key.jwk.x }),
        addedAt: "2026-12-20T00:00:00.000Z",
      },
    ]);
    expect(call.password).toBe(TRICKY);
    expect(JSON.stringify(call.args)).not.toContain("p'a");
    expect(sudoArgv(call.args, true).join(" ")).not.toContain("p'a");
    // Overwritten in memory as soon as it was used.
    expect(bytes!.every((b) => b === 0)).toBe(true);
    // Not in the audit trail, the settings, a plan, the answer, or anything logged.
    const stored = await everythingStored(h.handle);
    for (const hay of [stored, JSON.stringify(result), logged.join("\n"), out.join("")]) {
      expect(hay).not.toContain(TRICKY);
      expect(hay).not.toContain("touch /tmp/x");
    }
    expect((await listAudit(h.handle.db, 5)).map((a) => a.action)).toContain(
      "Turned on admin rights for Ember",
    );
    // The passkey list the setup step reads was made current first.
    expect(h.exported).toHaveLength(1);
    // Hearth uses the helper from now on, without a restart, and it trusts the owner's passkey.
    expect((await h.elevation.state(true)).available).toBe(true);
    expect(result.view.trusted).toEqual([{ name: "Phone", idEnd: h.passkey.key.id.slice(-8) }]);
    expect(result.view.scope).toMatchObject({
      roots: ["/srv/docker/compose", "/srv/docker/config"],
      groups: ["files", "drive-read"],
      otherOperations: [],
    });
  });

  it("needs a fresh passkey tap for every try: a ticket works once, for its own session and its own change", async () => {
    const h = await harness();
    const b = await h.rights.begin(SESSION, WHERE, "on");
    // A tap over something else (another challenge) is not a tap over this change.
    await expect(
      h.rights.confirm(SESSION, WHERE, await h.tap(Buffer.alloc(32, 1).toString("base64url"))),
    ).rejects.toThrow(/expired/);
    // Another session can't finish what this one started.
    const b2 = await h.rights.begin(SESSION, WHERE, "on");
    await expect(
      h.rights.confirm("someone-else", WHERE, await h.tap(b2.options.challenge)),
    ).rejects.toThrow(/expired/);
    // (and that request is spent, even for the right session)
    await expect(
      h.rights.confirm(SESSION, WHERE, await h.tap(b2.options.challenge)),
    ).rejects.toThrow(/expired/);
    const { ticket } = await h.rights.confirm(SESSION, WHERE, await h.tap(b.options.challenge));
    // The ticket belongs to the session that tapped.
    await expect(
      h.rights.apply("someone-else", ticket, Buffer.from(SAMPLE_PASSWORD)),
    ).rejects.toThrow(/Tap it again/);
    // ...and that spent it: one try per tap.
    await expect(h.rights.apply(SESSION, ticket, Buffer.from(SAMPLE_PASSWORD))).rejects.toThrow(
      /Tap it again/,
    );
    expect(h.sudoCalls).toHaveLength(0);
    expect((await h.rights.view()).state).toBe("off");
    // No ticket at all: nothing runs.
    await expect(h.rights.apply(SESSION, "x".repeat(32), Buffer.from("x"))).rejects.toThrow();
  });

  it("refuses without a passkey in Hearth, and at an address the passkeys don't work at", async () => {
    const none = await harness({}, { passkey: false });
    await expect(none.rights.begin(SESSION, WHERE, "on")).rejects.toThrow(/Add a passkey first/);
    const h = await harness();
    await expect(
      h.rights.begin(SESSION, { origin: "http://192.168.1.20:7600", rpId: "192.168.1.20" }, "on"),
    ).rejects.toThrow(/Your passkeys work at hearth\.example/);
  });

  it("says at the tap, before any password, when that passkey could never approve an admin step", async () => {
    // A passkey of a kind the helper's own crypto can't check (a newer algorithm): it signs in
    // to Hearth, but turning admin rights on with it would leave nobody able to approve a step.
    const h = await harness({ keyOf: () => undefined });
    await expect(h.attempt("on", SAMPLE_PASSWORD)).rejects.toThrow(
      /of a kind the admin helper can't check yet.*Use another passkey/,
    );
    expect(h.sudoCalls).toHaveLength(0);
    expect((await h.rights.view()).state).toBe("off");
  });

  it("says so plainly when the password is wrong, and stops trying after two", async () => {
    const h = await harness();
    for (let i = 1; i <= MAX_WRONG; i++) {
      const { result, bytes } = await h.attempt("on", `wrong guess ${i}`);
      expect(result.ok).toBe(false);
      expect(result.problem).toBe("wrong-password");
      expect(result.message).toMatch(
        i < MAX_WRONG ? /isn't the password for sam on this computer/ : /last try for now/,
      );
      expect(bytes!.every((b) => b === 0)).toBe(true);
    }
    expect((await h.rights.view()).lockedUntil).toBeDefined();
    // Locked: not even the passkey step starts, so the right password is never tried either.
    await expect(h.rights.begin(SESSION, WHERE, "on")).rejects.toThrow(/wrong 2 times/);
    expect((await h.rights.view()).state).toBe("off");
    // Each wrong try is in the audit trail, without what was typed.
    const audit = JSON.stringify(await listAudit(h.handle.db, 10));
    expect(audit).toContain("A wrong computer password was typed");
    expect(audit).not.toContain("wrong guess");
  });

  it("lets the tries through again once a quarter of an hour has passed", async () => {
    let now = Date.parse("2026-12-25T10:00:00Z");
    const h = await harness({ now: () => now });
    for (let i = 0; i < MAX_WRONG; i++) await h.attempt("on", "nope");
    await expect(h.rights.begin(SESSION, WHERE, "on")).rejects.toThrow(/wrong 2 times/);
    now += 16 * 60_000;
    const { result } = await h.attempt("on", SAMPLE_PASSWORD);
    expect(result.ok).toBe(true);
  });

  it("refuses a password that could not be one, before sudo is ever started", async () => {
    const h = await harness();
    for (const bad of ["", "two\nlines", "nul\0byte", "x".repeat(600)]) {
      await expect(h.attempt("on", bad)).rejects.toThrow(/password/i);
    }
    expect(h.sudoCalls).toHaveLength(0);
  });

  it("says what to do when the account may not become administrator", async () => {
    const h = await harness({
      sudo: async (script) =>
        script === "true"
          ? { started: false, code: 1, out: "", err: "sudo: a password is required\n" }
          : {
              started: false,
              code: 1,
              out: "",
              err: "sam is not in the sudoers file.  This incident will be reported.\n",
            },
    });
    const { result } = await h.attempt("on", "whatever it is");
    expect(result).toMatchObject({ ok: false, problem: "not-admin" });
    expect(result.message).toContain("sam isn't allowed to become administrator");
    expect(result.command).toBe("sudo usermod -aG sudo sam");
    // And it stays said on the page, with the one fix.
    expect((await h.rights.view()).blocked).toMatchObject({
      kind: "not-admin",
      command: "sudo usermod -aG sudo sam",
    });
  });

  it("shows the setup's own reason when it stops, with the password cut out of it", async () => {
    const secret = "hunter2 is my password";
    const h = await harness({
      sudo: async (script, _args, password) =>
        script === "true"
          ? { started: false, code: 1, out: "", err: "sudo: a password is required\n" }
          : {
              started: true,
              code: 1,
              // As admin-rights-sudo hands it over: already scrubbed of the password.
              out: withoutSecret(
                `== Program\nOther accounts share the group sam (backup); they could reach the executor.\nGive sam a group of its own first.\necho ${secret}\n`,
                password,
              ),
              err: "",
            },
    });
    const { result } = await h.attempt("on", secret);
    expect(result).toMatchObject({ ok: false, problem: "script-failed" });
    expect(result.detail).toContain("Give sam a group of its own first.");
    expect(JSON.stringify(result)).not.toContain(secret);
    expect((await h.rights.view()).state).toBe("off");
  });

  it("does not ask for a password on a computer that never asks for one", async () => {
    const calls: (string | null)[] = [];
    const h = await harness();
    h.rights.use({
      sudo: async (script, args, password, o) => {
        if (script === "true") return { started: true, code: 0, out: "", err: "" };
        calls.push(password ? "bytes" : null);
        return h.sample.sudo!(script, args, Buffer.from(SAMPLE_PASSWORD), o);
      },
    });
    // Looking at the page never starts sudo; starting the change asks it, once.
    expect((await h.rights.view(WHERE)).needsPassword).toBe(true);
    expect((await h.rights.begin(SESSION, WHERE, "on")).needsPassword).toBe(false);
    expect((await h.rights.view(WHERE)).needsPassword).toBe(false);
    const { result } = await h.attempt("on", null);
    expect(result.ok).toBe(true);
    // Even if a page sent something, nothing is handed to sudo.
    expect(calls).toEqual([null]);
  });

  it("off takes effect at once and needs nothing; on again is a passkey tap, no password", async () => {
    const h = await harness();
    await h.attempt("on", SAMPLE_PASSWORD);
    const off = await h.rights.switchOff();
    expect(off.state).toBe("paused");
    expect(off.summary).toContain("still on this computer");
    expect(off.needsPassword).toBe(false);
    // Hearth asks nothing of the helper, whatever is installed.
    expect(await h.elevation.state(true)).toMatchObject({ available: false, rights: "off" });
    expect(await h.elevation.read("drive.health.list", {})).toMatchObject({
      ok: false,
      outcome: "refused",
    });
    // The switch survives a restart of Hearth.
    const again = new AdminRights({ handle: h.handle, elevation: h.elevation, ...h.sample });
    h.elevation.setOff(false);
    await again.load();
    expect(h.elevation.switchedOff).toBe(true);

    const calls = h.sudoCalls.length;
    const b = await h.rights.begin(SESSION, WHERE, "on");
    expect(b.needsPassword).toBe(false);
    const { ticket } = await h.rights.confirm(SESSION, WHERE, await h.tap(b.options.challenge));
    const on = await h.rights.apply(SESSION, ticket, null);
    expect(on).toMatchObject({ ok: true, view: { state: "on" } });
    expect(h.sudoCalls).toHaveLength(calls);
  });

  it("changes what is included, and removes the helper, the same way: tap, then password", async () => {
    const h = await harness();
    await h.attempt("on", SAMPLE_PASSWORD);
    const changed = await h.attempt("change", SAMPLE_PASSWORD, {
      roots: ["/srv/docker/compose", "/etc/caddy"],
      groups: ["files", "drive-read", "software"],
      units: ["caddy.service"],
    });
    expect(changed.result.ok, changed.result.message).toBe(true);
    expect(h.sudoCalls.at(-1)!.args).toEqual([
      "--service",
      "hearth",
      "--user-service",
      "--add-root",
      "/etc/caddy",
      "--remove-root",
      "/srv/docker/config",
      "--add-unit",
      "caddy.service",
      "--add-operation",
      "docker.install",
      "--add-operation",
      "tailscale.install",
      // A change may bring the helper up to this release: checked the same way. The passkey just
      // used rides along (it counts only if none is trusted yet), so no list is read from disk.
      "--helper-sha256",
      SAMPLE_HELPER_SHA,
      "--trust-passkey-json",
      expect.any(String),
    ]);
    expect(changed.result.view.scope).toMatchObject({
      roots: ["/srv/docker/compose", "/etc/caddy"],
      units: ["caddy.service"],
      groups: ["files", "drive-read", "software"],
    });
    // The same again is nothing to do, said before any tap.
    await expect(
      h.rights.begin(SESSION, WHERE, "change", {
        roots: ["/srv/docker/compose", "/etc/caddy"],
        groups: ["files", "drive-read", "software"],
        units: ["caddy.service"],
      }),
    ).rejects.toThrow(/already include/);

    const removed = await h.attempt("remove", SAMPLE_PASSWORD);
    expect(removed.result.ok).toBe(true);
    expect(h.sudoCalls.at(-1)!.args).toEqual([
      "--service",
      "hearth",
      "--user-service",
      "--uninstall",
      "--no-restart",
    ]);
    expect(removed.result.view.state).toBe("off");
    expect(removed.result.message).toContain("log and backups were kept");
    expect((await h.elevation.state(true)).available).toBe(false);
  });

  it("is 'Linux only for now' on Windows, and says why in Docker and in a locked service", async () => {
    const win = await harness({ platform: "win32" });
    const v = await win.rights.view(WHERE);
    expect(v.blocked).toMatchObject({ kind: "not-linux", title: "Linux only for now" });
    await expect(win.rights.begin(SESSION, WHERE, "on")).rejects.toThrow(/Linux only for now/);

    const docker = await harness({ env: { HEARTH_CONTAINER: "1" } });
    expect((await docker.rights.view(WHERE)).blocked?.kind).toBe("container");

    const base = (await harness()).sample.probe!;
    const locked: Probe = {
      ...base,
      read: (p) =>
        p === "/proc/self/status"
          ? "Name:\tnode\nNoNewPrivs:\t1\n"
          : p === "/proc/self/cgroup"
            ? "0::/system.slice/hearth.service\n"
            : base.read(p),
    };
    const sys = await harness({ probe: locked });
    const b = (await sys.rights.view(WHERE)).blocked!;
    expect(b.kind).toBe("locked-service");
    // The one fix: the same setup, run once at the computer (a system service: no --user-service).
    expect(b.command).toBe(
      'sudo bash "/home/sam/hearth/app/deploy/linux/install-elevation.sh" --service hearth --root /srv/docker/compose --root /srv/docker/config --operations file.write,file.restore,file.permissions,file.remove,file.rename,file.copy,dir.create,dir.remove,compose.apply,compose.down,revert,drive.health.read,drive.health.list',
    );
    await expect(sys.rights.begin(SESSION, WHERE, "on")).rejects.toThrow(/locked/);
    expect(sys.sudoCalls).toHaveLength(0);
  });
});

describe("Admin rights for Ember: what may be included", () => {
  const probe: Probe = {
    exists: () => true,
    read: () => undefined,
    isDir: (p) => !p.includes("missing"),
    real: (p) => (p === "/srv/link" ? "/mnt/real" : p),
    sha256: () => "0".repeat(64),
  };
  const own = ["/home/sam/hearth/app", "/home/sam/hearth/data"];

  it("takes plain folders only, never the system's or Hearth's own", () => {
    expect(rootProblem("/srv/docker", probe, own)).toBeUndefined();
    expect(rootProblem("/etc/caddy", probe, own)).toBeUndefined();
    for (const bad of [
      "/",
      "/etc",
      "/usr/local/bin",
      "/proc/1",
      "/home",
      "srv/docker",
      "/srv/docker/",
      "/srv/../etc/shadow",
      "/srv//docker",
      '/srv/"quoted"',
      "/srv/new\nline",
      "/srv/$(id)\\x",
      "/home/sam/hearth/data",
      "/home/sam/hearth/data/keys",
      "/home/sam",
      "/srv/missing",
      "/srv/link",
      // What decides who is administrator, or what the system runs by itself: never, as the
      // helper itself would refuse everything with such a folder in its list.
      "/etc/ssh",
      "/etc/systemd/system",
      "/etc/sudoers.d",
      "/etc/cron.d",
      "/etc/docker",
      "/var/spool/cron/crontabs",
      42,
    ])
      expect(rootProblem(bad, probe, own), String(bad)).toBeTypeOf("string");
    expect(rootProblem("/srv/link", probe, own)).toContain("/mnt/real");
  });

  it("checks a scope before anything is built from it", () => {
    const ok = checkScope(
      { roots: ["/srv/a"], groups: ["drive-read", "files"], units: ["caddy.service"] },
      probe,
      own,
      true,
    );
    expect(ok).toEqual({
      roots: ["/srv/a"],
      groups: ["files", "drive-read"],
      units: ["caddy.service"],
    });
    const bad =
      (scope: unknown, first = true) =>
      () =>
        checkScope(scope, probe, own, first);
    expect(bad({ roots: [], groups: [], units: [] })).toThrow(/at least one thing/);
    expect(bad({ roots: [], groups: ["files"], units: [] })).toThrow(/needs at least one folder/);
    expect(bad({ roots: [], groups: ["shell"], units: [] })).toThrow(/isn't something/);
    expect(bad({ roots: [], groups: ["drive-read"], units: ["hearth.service"] })).toThrow(
      /Hearth's own are never included/,
    );
    expect(bad({ roots: [], groups: ["drive-read"], units: ["--uninstall"] })).toThrow();
    expect(bad({ roots: [], groups: ["drive-read"], units: ["a b.service"] })).toThrow();
    expect(bad({ roots: ["--add-root"], groups: ["files"], units: [] })).toThrow(/full path/);
    expect(bad({ roots: [], groups: ["raid"], units: [] })).toThrow(/first time/);
    expect(bad({ roots: [], groups: ["raid"], units: [] }, false)).not.toThrow();
  });

  it("builds the script's arguments from checked values only", () => {
    const target = { service: "hearth", user: false };
    expect(installArgs(target, { roots: [], units: [], groups: ["drive-read"] })).toEqual([
      "--service",
      "hearth",
      "--operations",
      "drive.health.read,drive.health.list",
      "--no-restart",
    ]);
    expect(removeArgs({ service: "hearth-two", user: true })).toEqual([
      "--service",
      "hearth-two",
      "--user-service",
      "--uninstall",
      "--no-restart",
    ]);
    // A group set at the terminal in part is left alone unless the owner changes it.
    const now = {
      roots: ["/srv/a"],
      units: [],
      operations: ["file.write", "revert", "drive.health.read", "drive.health.list", "smart.read"],
    };
    expect(groupsOf(now.operations)).toEqual({
      groups: ["drive-read"],
      other: ["file.write", "revert", "smart.read"],
    });
    expect(
      changeArgs(target, now, { roots: ["/srv/a"], units: [], groups: ["drive-read"] }),
    ).toEqual([]);
    expect(changeArgs(target, now, { roots: ["/srv/a"], units: [], groups: [] })).toEqual([
      "--service",
      "hearth",
      "--remove-operation",
      "drive.health.read",
      "--remove-operation",
      "drive.health.list",
      "--remove-operation",
      "smart.read",
    ]);
  });

  it("knows which service this Hearth is from the kernel's own record", () => {
    const from = (cgroup: string) =>
      detectTarget({ ...probe, read: (p) => (p === "/proc/self/cgroup" ? cgroup : undefined) });
    expect(
      from("0::/user.slice/user-1000.slice/user@1000.service/app.slice/hearth.service\n"),
    ).toEqual({ service: "hearth", user: true });
    expect(from("0::/system.slice/dragon-control.service\n")).toEqual({
      service: "dragon-control",
      user: false,
    });
    // A terminal session, or a name the setup would refuse: not a service it can serve.
    expect(from("0::/user.slice/user-1000.slice/session-3.scope\n")).toBeUndefined();
    expect(from("0::/system.slice/Bad_Name.service\n")).toBeUndefined();
    expect(
      detectTarget({ ...probe, read: () => undefined }, { service: "hearth", userService: true }),
    ).toEqual({ service: "hearth", user: true });
  });
});

describe("Admin rights for Ember: Ember asks, the owner answers", () => {
  it("keeps one question per conversation, and No leaves a plain note", async () => {
    const h = await harness();
    const a = await h.rights.ask("updating Sonarr's Compose file", {
      surface: "lair",
      conversationId: "c1",
    });
    expect(a).toMatchObject({ request: { status: "waiting", surface: "lair" } });
    const again = await h.rights.ask("  updating   Sonarr  ", {
      surface: "lair",
      conversationId: "c1",
    });
    expect("request" in again && "request" in a && again.request.id === a.request.id).toBe(true);
    expect(h.rights.requests()).toHaveLength(1);
    expect(h.rights.requests()[0]!.reason).toBe("updating Sonarr");
    const no = await h.rights.decline(h.rights.requests()[0]!.id);
    expect(no.status).toBe("declined");
    expect(await h.rights.claimContinue(no.id)).toBe(false);
    expect((await listAudit(h.handle.db, 5)).map((x) => x.action)).toContain(
      "Said no to Ember's request for admin rights",
    );
    // Asking again at once is refused: the owner just said no.
    expect(
      await h.rights.ask("updating Sonarr", { surface: "lair", conversationId: "c1" }),
    ).toEqual({ declined: true });
    // Asking is all Ember can do: nothing was installed or switched on.
    expect(h.sudoCalls).toHaveLength(0);
    expect((await h.rights.view()).state).toBe("off");
  });

  it("Yes (the owner turning it on) lets the conversation carry on, exactly once", async () => {
    const h = await harness();
    const a = await h.rights.ask("moving a root-owned folder", { surface: "war-room" });
    const id = "request" in a ? a.request.id : "";
    // Another question, asked days of chat ago in a Council, that this Yes was not about.
    const o = await h.rights.ask("an older question", { surface: "council", roomId: "room-1" });
    const other = "request" in o ? o.request.id : "";
    expect(await h.rights.claimContinue(id)).toBe(false);
    await h.attempt("on", SAMPLE_PASSWORD, undefined, id);
    expect(h.rights.requests().find((r) => r.id === id)).toMatchObject({
      status: "granted",
      answered: true,
    });
    // Two tabs ask at the same moment: one carries on, the other does not.
    const both = await Promise.all([h.rights.claimContinue(id), h.rights.claimContinue(id)]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await h.rights.claimContinue(id)).toBe(false);
    // The other question has its Yes too, but nothing is said in its room until the owner
    // presses Continue there: one Yes never speaks for them in every conversation.
    expect(h.rights.requests().find((r) => r.id === other)).toMatchObject({ status: "granted" });
    expect(await h.rights.claimContinue(other)).toBe(false);
    expect(await h.rights.claimContinue(other, true)).toBe(true);
    expect(await h.rights.claimContinue(other, true)).toBe(false);
    // Once on, there is nothing to ask.
    expect(await h.rights.ask("something else", { surface: "lair" })).toEqual({ already: true });
    // ...unless the work needs a folder that isn't included yet.
    const more = await h.rights.ask("editing Caddy's site file", {
      surface: "lair",
      want: { root: "/etc/caddy" },
    });
    expect(more).toMatchObject({ request: { want: { root: "/etc/caddy" } } });
  });

  it("where the switch can't work, Ember is told why instead of offering it", async () => {
    const h = await harness({ env: { HEARTH_CONTAINER: "1" } });
    expect(await h.rights.ask("anything", { surface: "lair" })).toMatchObject({
      blocked: { kind: "container" },
    });
    expect(h.rights.requests()).toHaveLength(0);
  });

  it("an approved plan step waits for the answer: Yes carries it on, No stops it with a note", async () => {
    const h = await harness();
    const step = { job: { id: "job-9", seq: 2, approvedAt: "2026-12-25T10:00:00.000Z" } };
    const run = h.elevation.perform("file.write", { path: "/srv/docker/compose/a.yml" }, step);
    await vi.waitFor(() => expect(h.rights.requests()).toHaveLength(1));
    expect(h.rights.requests()[0]).toMatchObject({
      surface: "plan",
      jobId: "job-9",
      step: 2,
      reason: "Write a file: /srv/docker/compose/a.yml",
      status: "waiting",
    });
    await h.attempt("on", SAMPLE_PASSWORD);
    // It went on to the helper itself (the stand-in only describes itself, so it answers no).
    expect(await run).toMatchObject({ ok: false });
    expect((await run).result).not.toContain("Admin rights for Ember are off");

    const off = await harness();
    const stopped = off.elevation.perform("file.write", { path: "/srv/x" }, step);
    await vi.waitFor(() => expect(off.rights.requests()).toHaveLength(1));
    await off.rights.decline(off.rights.requests()[0]!.id);
    expect(await stopped).toEqual({
      ok: false,
      outcome: "refused",
      result: "You chose not to give admin rights, so this step stopped. Nothing was changed.",
    });
  });

  it("a step that nobody answers stops by itself, having changed nothing", async () => {
    const h = await harness({ waitMs: 30 });
    const step = { job: { id: "job-9", seq: 1, approvedAt: "2026-12-25T10:00:00.000Z" } };
    const r = await h.elevation.perform("file.write", { path: "/srv/x" }, step);
    expect(r).toMatchObject({ ok: false, outcome: "refused" });
    expect(r.result).toMatch(/waited .* for admin rights/);
    expect(h.rights.requests()[0]!.status).toBe("declined");
  });

  it("a step without an approved plan never even asks", async () => {
    const h = await harness();
    const r = await h.elevation.perform("file.write", { path: "/srv/x" }, {
      job: { id: "j", seq: 1 },
    } as never);
    expect(r.result).toContain("only as a step of a plan the owner approved");
    expect(h.rights.requests()).toHaveLength(0);
  });
});

describe("Admin rights for Ember: how sudo is started", () => {
  it("gives sudo the password on its input, never in the command, and keeps no sudo session", () => {
    const argv = sudoArgv(["--service", "hearth"], true);
    // -k: ask every time and remember nothing; -S: read the password from input; no prompt text.
    expect(argv.slice(0, 5)).toEqual(["-k", "-S", "-p", "", "--"]);
    expect(argv.slice(5, 7)).toEqual(["/bin/bash", "-c"]);
    // The wrapper is a constant. It reads the script from its input (what follows the password
    // line), so no file in Hearth's own folder is opened as root; arguments are separate words.
    expect(argv[7]).toBe(
      `printf '%s\\n' '${STARTED_MARK}'; script="$(cat)"; exec /bin/bash -c "\${script#*'${SCRIPT_MARK}'}" hearth-admin-rights "$@"`,
    );
    expect(argv.slice(8)).toEqual(["hearth-admin-rights", "--service", "hearth"]);
    expect(argv.join(" ")).not.toContain("install-elevation.sh");
    // Without a password sudo is told not to wait for one.
    expect(sudoArgv([], false).slice(0, 3)).toEqual(["-k", "-n", "--"]);
  });

  it("builds the password line in a buffer of its own, which can be wiped without touching the caller's", () => {
    const password = Buffer.from("p\u00e4ss 1", "utf8");
    const line = passwordLine(password);
    expect(line.length).toBe(password.length + 1);
    expect(line.subarray(0, password.length).equals(password)).toBe(true);
    expect(line[line.length - 1]).toBe(0x0a);
    line.fill(0);
    expect(password.toString("utf8")).toBe("p\u00e4ss 1");
    // An empty password is still exactly one line.
    expect([...passwordLine(Buffer.alloc(0))]).toEqual([0x0a]);
  });

  it("cuts the password out of anything printed, comparing bytes (no string copy of it)", () => {
    const secret = Buffer.from("päss wörd", "utf8");
    expect(withoutSecret("said päss wörd twice: päss wörd.", secret)).toBe(
      "said [removed] twice: [removed].",
    );
    expect(withoutSecret("nothing here", secret)).toBe("nothing here");
    expect(withoutSecret("kept", null)).toBe("kept");
  });

  it("reads sudo's own words: wrong password, no rights, a locked service, a missing sudo", () => {
    const r = (over: Partial<SudoResult>): SudoResult => ({
      started: false,
      code: 1,
      out: "",
      err: "",
      ...over,
    });
    expect(classifySudo(r({ started: true, code: 0 }))).toBe("ok");
    expect(classifySudo(r({ started: true, code: 2 }))).toBe("script-failed");
    expect(
      classifySudo(r({ err: "Sorry, try again.\nsudo: 1 incorrect password attempt\n" })),
    ).toBe("wrong-password");
    expect(classifySudo(r({ err: "sudo: no password was provided\n" }))).toBe("wrong-password");
    expect(classifySudo(r({ err: "sam is not in the sudoers file.\n" }))).toBe("not-admin");
    expect(
      classifySudo(r({ err: "Sorry, user sam is not allowed to execute '/bin/bash' as root.\n" })),
    ).toBe("not-admin");
    expect(
      classifySudo(
        r({
          err: 'sudo: The "no new privileges" flag is set, which prevents sudo from running as root.\n',
        }),
      ),
    ).toBe("locked-service");
    expect(classifySudo(r({ err: "sudo: a terminal is required to read the password\n" }))).toBe(
      "needs-terminal",
    );
    // sudo-rs (the sudo of newer Ubuntu releases) says these its own way.
    expect(classifySudo(r({ err: "sudo: I'm afraid I can't do that\n" }))).toBe("not-admin");
    expect(classifySudo(r({ err: "sudo: Incorrect authentication attempt\n" }))).toBe(
      "wrong-password",
    );
    expect(classifySudo(r({ code: null, spawnError: "ENOENT" }))).toBe("no-sudo");
    expect(classifySudo(r({ err: "something else entirely\n" }))).toBe("failed");
    // A script that printed the mark and then a sudo-looking line is still the script's failure.
    expect(classifySudo(r({ started: true, code: 1, err: "incorrect password" }))).toBe(
      "script-failed",
    );
  });

  it("cuts the password out of anything a tool printed", () => {
    const secret = Buffer.from("s3cr3t pass");
    expect(withoutSecret("echo s3cr3t pass and s3cr3t pass again", secret)).toBe(
      "echo [removed] and [removed] again",
    );
    expect(withoutSecret("nothing here", null)).toBe("nothing here");
  });
});

describe("Admin rights for Ember: the only files Hearth's side opens", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const folder = () => {
    const d = mkdtempSync(path.join(os.tmpdir(), "hearth-probe-"));
    dirs.push(d);
    return d;
  };

  it("reads and fingerprints a file on its list, and nothing else however the path is spelled", () => {
    const app = folder();
    const script = path.join(app, "install-elevation.sh");
    const secret = path.join(app, "secret.txt");
    writeFileSync(script, "#!/usr/bin/env bash\n");
    writeFileSync(secret, "not for reading");
    mkdirSync(path.join(app, "sub"));
    const probe = fileProbe(() => [script, path.join(app, "sub")]);
    expect(probe.read(script)).toBe("#!/usr/bin/env bash\n");
    expect(probe.sha256(script)).toMatch(/^[0-9a-f]{64}$/);
    // Not on the list: never opened, by any spelling, including one that climbs back in.
    for (const p of [
      secret,
      path.join(app, "sub", "..", "secret.txt"),
      // Even the listed file itself, reached by a roundabout spelling: only exact names count.
      `${app}/sub/../install-elevation.sh`,
      `${path.join(app, "sub")}/../secret.txt`,
      `${script}/../secret.txt`,
      "/etc/shadow",
      "",
    ]) {
      expect(probe.read(p), p).toBeUndefined();
      expect(probe.sha256(p), p).toBeUndefined();
    }
    // On the list but a folder: refused.
    expect(probe.read(path.join(app, "sub"))).toBeUndefined();
    // With no list of its own, only Hearth's two /proc files could ever be read.
    expect(realProbe.read(script)).toBeUndefined();
    expect(realProbe.sha256(script)).toBeUndefined();
  });

  it("refuses a listed name that is a link to somewhere else", (ctx) => {
    const app = folder();
    const target = path.join(app, "elsewhere.txt");
    const link = path.join(app, "install-elevation.sh");
    writeFileSync(target, "someone else's file");
    try {
      symlinkSync(target, link);
    } catch {
      // This account may not make links (Windows without developer mode): nothing to check.
      ctx.skip();
      return;
    }
    const probe = fileProbe(() => [link]);
    expect(probe.read(link)).toBeUndefined();
    expect(probe.sha256(link)).toBeUndefined();
  });

  it("reads the setup files once, at start, and never again because a page or a request asked", async () => {
    const reads: string[] = [];
    const probe: Probe = {
      exists: () => true,
      isDir: () => true,
      real: (p) => p,
      read: (p) => {
        reads.push(p);
        if (p === "/proc/self/cgroup")
          return "0::/user.slice/user-1000.slice/user@1000.service/app.slice/hearth.service\n";
        if (p === "/proc/self/status") return "NoNewPrivs:\t0\n";
        return p.endsWith("install-elevation.sh") ? "#!/usr/bin/env bash\n" : undefined;
      },
      sha256: (p) => {
        reads.push(p);
        return "cd".repeat(32);
      },
    };
    // Never sealed (as if the files were missing at start): the switch says so, and looking at
    // the page does not go and read them later.
    const cold = await harness({ probe, sealed: undefined });
    expect((await cold.rights.view(WHERE)).blocked?.kind).toBe("no-helper-build");
    expect(reads.filter((p) => !p.startsWith("/proc/"))).toEqual([]);

    const h = await harness({ probe, sealed: undefined });
    h.rights.sealAtStart();
    const atStart = reads.filter((p) => !p.startsWith("/proc/"));
    expect(atStart).toHaveLength(3);
    expect(atStart[0]).toMatch(/deploy\/linux\/install-elevation\.sh$/);
    expect(atStart[1]).toMatch(/dist-elevated\/hearth-elevated\.js$/);
    expect((await h.rights.view(WHERE)).blocked).toBeUndefined();
    await h.attempt("on", SAMPLE_PASSWORD);
    h.rights.sealAtStart();
    // The page, a whole turn-on and a second call: nothing more was opened.
    expect(reads.filter((p) => !p.startsWith("/proc/"))).toEqual(atStart);
    // And what sudo was given is what was read at start.
    expect(h.sudoCalls.at(-1)!.script).toBe("#!/usr/bin/env bash\n");
    expect(h.sudoCalls.at(-1)!.args).toContain("cd".repeat(32));
  });
});
