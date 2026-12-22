import { randomBytes } from "node:crypto";
import { VAULT_APP_PERMISSIONS, VAULT_IPHONE_PERMISSIONS } from "@dragon-control/core";
import { immichCall } from "../apps/immich";
import { AppUnreachableError, joinUrl } from "../apps/http";
import { vaultAlbum, type VaultCtx } from "./ops";

/**
 * Accepting an invite, in Immich: the person's own account (made once, with their space limit),
 * them added to the folder's album as an editor, and a key for their app limited to
 * VAULT_APP_PERMISSIONS. Hearth signs in as them only to make that key, then signs out; their
 * password is random and never stored. On an iPhone it is shown to them once, on the invite page,
 * because they sign in to the Immich app themselves; Hearth keeps its own limited key instead.
 *
 * The owner approved all of this when they made the invite (the invite is owner-only and says
 * what accepting does), so it runs without another plan. It is written to the audit log.
 */

const GB = 1024 ** 3;

/** The names Hearth gives the keys it makes for a person (only these are ever revoked). */
const KEY_NAMES = { android: "Hearth Camera", iphone: "Hearth (iPhone sharing)" } as const;

/** Deletes a person's Hearth-made keys (those named in `names`), signed in as them. */
async function revokeKeys(c: VaultCtx, token: string, names: readonly string[]) {
  const list = await asPerson<{ id?: string; name?: string }[]>(c, token, "GET", "/api-keys");
  if (!list.ok) throw fail("list their keys", list.status, list.data);
  for (const k of Array.isArray(list.data) ? list.data : [])
    if (k.id && k.name && names.includes(k.name)) {
      const r = await asPerson(c, token, "DELETE", `/api-keys/${encodeURIComponent(k.id)}`);
      if (!r.ok) throw fail("cancel an old key", r.status, r.data);
    }
}

/**
 * Before a person is removed: every key Hearth made for them stops working (a new random password
 * first, so Hearth can sign in as them once). Immich keeps a removed account for a while; its keys
 * must not.
 */
export async function revokeAllKeys(c: VaultCtx, userId: string): Promise<void> {
  const users = await immichCall<{ id: string; email?: string }[]>(
    c.fetchImpl,
    c.base,
    c.key,
    "GET",
    "/admin/users",
  );
  const email = (Array.isArray(users.data) ? users.data : []).find((u) => u.id === userId)?.email;
  if (!email) return;
  const password = randomBytes(24).toString("base64url");
  const r = await immichCall(c.fetchImpl, c.base, c.key, "PUT", `/admin/users/${userId}`, {
    password,
    shouldChangePassword: false,
  });
  if (!r.ok) throw fail("lock their account", r.status, r.data);
  const login = await asPerson<{ accessToken?: string }>(c, undefined, "POST", "/auth/login", {
    email,
    password,
  });
  const token = login.data?.accessToken;
  if (!login.ok || !token) throw fail("sign them in", login.status, null);
  try {
    await revokeKeys(c, token, Object.values(KEY_NAMES));
  } finally {
    await asPerson(c, token, "POST", "/auth/logout", {}).catch(() => undefined);
  }
}

/** A sign-in address Immich accepts that can never reach anyone (.invalid is reserved). */
export function vaultEmail(name: string, personId: string): string {
  const slug =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "person";
  return `${slug}-${personId.replace(/-/g, "").slice(0, 8)}@hearth.invalid`;
}

const fail = (what: string, status: number, data: unknown) => {
  const message = (data as { message?: unknown } | null)?.message;
  return new AppUnreachableError(
    `Immich could not ${what} (${status}${typeof message === "string" ? `: ${message}` : ""}).`,
  );
};

/** One call as the person (their sign-in token), not with the owner's key. */
async function asPerson<T>(
  c: VaultCtx,
  token: string | undefined,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await c.fetchImpl(joinUrl(c.base, `/api${path}`), {
    method,
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => null)) as T;
  return { ok: res.ok, status: res.status, data };
}

export interface JoinInImmich {
  /** Their Immich account when an earlier invite (or a half-finished join) already made it. */
  userId?: string;
  name: string;
  personId: string;
  quotaGb: number;
  albumId: string;
  /**
   * iphone: they sign in to the Immich app themselves, so the password comes back (shown to them
   * once, never kept), and the key is Hearth's own (VAULT_IPHONE_PERMISSIONS), not an app's.
   */
  device?: "android" | "iphone";
}

export interface JoinedInImmich {
  userId: string;
  apiKey: string;
  created: boolean;
  email: string;
  /** Only for an iPhone: their Immich password, for the invite page to show once. */
  password?: string;
}

export async function joinInImmich(c: VaultCtx, p: JoinInImmich): Promise<JoinedInImmich> {
  const made: { userId?: string } = {};
  try {
    return await steps(c, p, made);
  } catch (error) {
    // The account made before the failure goes with the error, so the next try reuses it.
    if (made.userId && error instanceof Error) Object.assign(error, { userId: made.userId });
    throw error;
  }
}

async function steps(
  c: VaultCtx,
  p: JoinInImmich,
  made: { userId?: string },
): Promise<JoinedInImmich> {
  const email = vaultEmail(p.name, p.personId);
  const password = randomBytes(24).toString("base64url");
  let userId = p.userId;
  let created = false;
  if (!userId) {
    const r = await immichCall<{ id?: string }>(
      c.fetchImpl,
      c.base,
      c.key,
      "POST",
      "/admin/users",
      {
        email,
        name: p.name,
        password,
        quotaSizeInBytes: Math.round(p.quotaGb * GB),
        shouldChangePassword: false,
        notify: false,
      },
    );
    if (!r.ok || !r.data?.id) throw fail("make their account", r.status, r.data);
    userId = r.data.id;
    made.userId = userId;
    created = true;
  } else {
    // An account made before: a fresh random password, so Hearth can sign in once to make the key.
    const r = await immichCall(c.fetchImpl, c.base, c.key, "PUT", `/admin/users/${userId}`, {
      password,
      shouldChangePassword: false,
    });
    if (!r.ok) throw fail("get their account ready", r.status, r.data);
  }

  const album = await vaultAlbum(c, p.albumId);
  if (!album) throw new AppUnreachableError("The folder's album is gone from Immich.");
  const inAlbum = (album.albumUsers ?? []).some((u) => u.user?.id === userId);
  if (!inAlbum && album.ownerId !== userId) {
    const r = await immichCall(c.fetchImpl, c.base, c.key, "PUT", `/albums/${p.albumId}/users`, {
      albumUsers: [{ userId, role: "editor" }],
    });
    if (!r.ok) throw fail("add them to the folder", r.status, r.data);
  }

  const login = await asPerson<{ accessToken?: string }>(c, undefined, "POST", "/auth/login", {
    email,
    password,
  });
  const token = login.data?.accessToken;
  if (!login.ok || !token) throw fail("sign them in", login.status, null);
  try {
    const iphone = p.device === "iphone";
    // A rejoin (a new phone, a lost one): the older key of the same kind stops working.
    await revokeKeys(c, token, [iphone ? KEY_NAMES.iphone : KEY_NAMES.android]);
    const key = await asPerson<{ secret?: string }>(c, token, "POST", "/api-keys", {
      name: iphone ? KEY_NAMES.iphone : KEY_NAMES.android,
      permissions: [...(iphone ? VAULT_IPHONE_PERMISSIONS : VAULT_APP_PERMISSIONS)],
    });
    if (!key.ok || !key.data?.secret) throw fail("make their app's key", key.status, key.data);
    return {
      userId: userId!,
      apiKey: key.data.secret,
      created,
      email,
      ...(iphone ? { password } : {}),
    };
  } finally {
    // Hearth's sign-in as them ends here; only the limited key goes on.
    await asPerson(c, token, "POST", "/auth/logout", {}).catch(() => undefined);
  }
}
