import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations, type DbHandle } from "../db/client";
import * as t from "../db/schema";
import { memoryKeyGuard } from "./keyguard";
import { Auth, REMEMBER_DAYS, setSignInRules } from "./service";

// Settings > Security's sign-in rows: "Wrong passwords" and "Stay signed in" (SECURITY_PAGE.md).

const handles: DbHandle[] = [];
afterEach(() => {
  for (const h of handles.splice(0)) h.close();
  setSignInRules({ rememberDays: REMEMBER_DAYS, lockout: "standard" });
});

async function install() {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  handles.push(handle);
  const auth = new Auth(handle, { keyGuard: memoryKeyGuard(), kdfCost: { N: 1 << 14, p: 1 } });
  await auth.setup({ code: (await auth.setupCode())!, password: "correct horse battery staple" });
  return { handle, auth };
}

const wrongTries = async (auth: Auth, n: number) => {
  for (let i = 0; i < n; i++) await auth.checkPassword("wrong").catch(() => undefined);
};

describe("Settings > Security, sign-in rows", () => {
  it("Standard pauses after 5 wrong passwords; Strong after 3", async () => {
    const a = (await install()).auth;
    await wrongTries(a, 4);
    await expect(a.checkPassword("wrong")).rejects.toThrow(/not right/);
    await expect(a.checkPassword("wrong")).rejects.toThrow(/Too many attempts/);

    setSignInRules({ rememberDays: REMEMBER_DAYS, lockout: "strong" });
    const b = (await install()).auth;
    await wrongTries(b, 3);
    await expect(b.checkPassword("correct horse battery staple")).rejects.toThrow(
      /Too many attempts. Try again in 60 seconds/,
    );
  });

  it("a shorter Stay signed in also applies to devices already signed in", async () => {
    const handle = openDatabase(":memory:");
    await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
    handles.push(handle);
    const auth = new Auth(handle, { keyGuard: memoryKeyGuard(), kdfCost: { N: 1 << 14, p: 1 } });
    const { token } = await auth.setup({
      code: (await auth.setupCode())!,
      password: "correct horse battery staple",
    });
    const all = await handle.db.select().from(t.sessions).all();
    const id = all[all.length - 1]!.id;
    // A remembered device last used 10 days ago, with 80 days left under the usual 90.
    await handle.db
      .update(t.sessions)
      .set({
        persistent: true,
        lastSeenAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
        expiresAt: new Date(Date.now() + 80 * 86_400_000).toISOString(),
      })
      .where(eq(t.sessions.id, id));
    const ends = async () =>
      Date.parse(
        (await handle.db.select().from(t.sessions).where(eq(t.sessions.id, id)).get())!.expiresAt,
      );
    // 30 days: still signed in (used 10 days ago), and using it now gives it 30 days from now,
    // not the 80 it had.
    setSignInRules({ rememberDays: 30, lockout: "standard" });
    expect(await auth.session(token)).not.toBeNull();
    const left = (await ends()) - Date.now();
    expect(left).toBeLessThanOrEqual(30 * 86_400_000);
    expect(left).toBeGreaterThan(29 * 86_400_000);
    // Not used for 10 days again, under 7 days: signed out.
    await handle.db
      .update(t.sessions)
      .set({ lastSeenAt: new Date(Date.now() - 10 * 86_400_000).toISOString() })
      .where(eq(t.sessions.id, id));
    // 7 days: it hasn't been used for 10, so it is signed out.
    setSignInRules({ rememberDays: 7, lockout: "standard" });
    expect(await auth.session(token)).toBeNull();
  });

  it("passkey only: a new password sign-in is refused, the recovery key still gets you in, and the last passkey stays", async () => {
    const handle = openDatabase(":memory:");
    await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
    handles.push(handle);
    const auth = new Auth(handle, { keyGuard: memoryKeyGuard(), kdfCost: { N: 1 << 14, p: 1 } });
    const password = "correct horse battery staple";
    const { token, recoveryKey } = await auth.setup({ code: (await auth.setupCode())!, password });
    await handle.db.insert(t.passkeys).values({
      id: "only-passkey",
      name: "Phone",
      publicKey: "x",
      counter: 0,
      transports: [],
      rpId: "localhost",
      createdAt: new Date().toISOString(),
    });
    setSignInRules({ rememberDays: REMEMBER_DAYS, lockout: "standard", passkeyRequired: true });
    await expect(auth.withPassword(password, null)).rejects.toThrow(/Sign in with your passkey/);
    // Confirming it's you inside a session still takes the password.
    const session = (await auth.session(token))!;
    await expect(auth.withPassword(password, session)).resolves.toBeTruthy();
    await expect(auth.removePasskey(session, "only-passkey")).rejects.toThrow(/only passkey/);
    // A lost passkey: the recovery key.
    await expect(
      auth.recover({ recoveryKey, newPassword: "another long password here" }),
    ).resolves.toBeTruthy();
  });
});
