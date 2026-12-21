import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations, type DbHandle } from "../db/client";
import * as t from "../db/schema";
import { DEFAULT_KDF, hashCost, hashSecret, verifySecret, weaker } from "./crypto";
import { memoryKeyGuard } from "./keyguard";
import { Auth } from "./service";

/**
 * Security checklist F6: passwords stored at the old scrypt cost are stored again at OWASP's
 * minimum on the next sign-in, and the vault key re-wrapped with it. Nobody is locked out.
 */

const handles: DbHandle[] = [];
afterEach(() => {
  for (const h of handles.splice(0)) h.close();
});

const PASSWORD = "correct horse battery staple";
/** Stronger than the old cost (2^15, p=1) but quick enough for a test. */
const NOW = { N: 1 << 14, p: 3 };

/** An install made before costs were kept: old hash format, no costs beside the wraps. */
async function oldInstall() {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  handles.push(handle);
  const keyGuard = memoryKeyGuard();
  const old = new Auth(handle, { keyGuard, kdfCost: { N: 1 << 15, p: 1 } });
  const { recoveryKey } = await old.setup({ code: (await old.setupCode())!, password: PASSWORD });
  const owner = (await handle.db.select().from(t.owner).get())!;
  // "scrypt$32768$1$salt$hash" as earlier versions wrote it: "scrypt$32768$salt$hash".
  const legacy = (h: string) => h.replace(/^scrypt\$32768\$1\$/, "scrypt$32768$");
  await handle.db
    .update(t.owner)
    .set({ passwordHash: legacy(owner.passwordHash), recoveryHash: legacy(owner.recoveryHash) })
    .where(eq(t.owner.id, 1));
  await handle.db.update(t.vaultKeys).set({ passwordKdf: null, recoveryKdf: null });
  const session = await old.withPassword(PASSWORD, null);
  const before = old.privateKeyFor({ id: session.session } as never)!;
  return { handle, keyGuard, recoveryKey, before };
}

describe("security checklist (F6): stronger password storage, nobody locked out", () => {
  it("uses OWASP's minimum for scrypt, and reads both stored formats", async () => {
    expect(DEFAULT_KDF.N * DEFAULT_KDF.p).toBeGreaterThanOrEqual((1 << 15) * 3);
    const now = await hashSecret("pw", { N: 1 << 10, p: 3 });
    expect(hashCost(now)).toEqual({ N: 1024, p: 3 });
    const old = now.replace(/^scrypt\$1024\$3\$/, "scrypt$1024$");
    expect(hashCost(old)).toEqual({ N: 1024, p: 1 });
    expect(await verifySecret("pw", now)).toBe(true);
    expect(await verifySecret("wrong", now)).toBe(false);
    expect(hashCost("scrypt$1000$3$a$b")).toBeUndefined();
    expect(weaker({ N: 1 << 15, p: 1 }, DEFAULT_KDF)).toBe(true);
    expect(weaker(DEFAULT_KDF, DEFAULT_KDF)).toBe(false);
  });

  it("re-hashes the password and re-wraps the vault key at the next sign-in", async () => {
    const { handle, keyGuard, before } = await oldInstall();
    const auth = new Auth(handle, { keyGuard, kdfCost: NOW });
    const first = await auth.withPassword(PASSWORD, null);
    // Signed in, with the same vault key as before.
    expect(auth.privateKeyFor({ id: first.session } as never)).toEqual(before);
    const owner = (await handle.db.select().from(t.owner).get())!;
    const keys = (await handle.db.select().from(t.vaultKeys).get())!;
    expect(hashCost(owner.passwordHash)).toEqual(NOW);
    expect(keys.passwordKdf).toBe("16384:3");
    // And again: the upgraded copy works, the old password still the only one that does.
    const again = await auth.withPassword(PASSWORD, null);
    expect(auth.privateKeyFor({ id: again.session } as never)).toEqual(before);
    await expect(auth.withPassword("not the password", null)).rejects.toThrow(/not right/);
    const audit = await handle.db.select().from(t.auditLog);
    expect(audit.some((a) => /stronger cost/.test(a.action))).toBe(true);
  });

  it("the recovery key is upgraded when it is used, and still opens the vault", async () => {
    const { handle, keyGuard, recoveryKey, before } = await oldInstall();
    const auth = new Auth(handle, { keyGuard, kdfCost: NOW });
    await auth.recover({ recoveryKey, newPassword: "a brand new long password" });
    const keys = (await handle.db.select().from(t.vaultKeys).get())!;
    const owner = (await handle.db.select().from(t.owner).get())!;
    expect(keys.recoveryKdf).toBe("16384:3");
    expect(hashCost(owner.recoveryHash)).toEqual(NOW);
    const s = await auth.withPassword("a brand new long password", null);
    expect(auth.privateKeyFor({ id: s.session } as never)).toEqual(before);
    // The same recovery key still works after its upgrade.
    await auth.recover({ recoveryKey, newPassword: "another long new password" });
  });
});
