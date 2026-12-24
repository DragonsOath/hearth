import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  VAULT_COLORS,
  VAULT_DELETE_CHUNK,
  VAULT_NAME_MAX,
  VAULT_OPS,
  vaultCleanName,
  type StepParams,
  type VaultColor,
  type VaultOp,
} from "@dragon-control/core";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import type { PlannedStep, StepOutcome } from "../jobs/operations";
import { IMMICH_ASSET, immichCall } from "../apps/immich";
import { revokeAllKeys } from "./join";
import { AppUnreachableError, type Fetch } from "../apps/http";

/**
 * Shared Vault's changes in Immich, planned and approved like every other Immich change
 * (app-immich-control). A folder is an Immich album shared with its members as editors (they add
 * and remove their own photos); Hearth records the folder once Immich has made it. People's
 * accounts are Immich users: their space (quota) and removing them are changes here too.
 *
 * Every run reads Immich back and reports only what it saw.
 */

export interface VaultCtx {
  fetchImpl: Fetch;
  base: string;
  key: string;
  service: { id: string; name: string };
}

export interface RawAlbumUser {
  user?: { id?: string; name?: string; email?: string };
  role?: string;
}
export interface RawAlbum {
  id: string;
  albumName: string;
  assetCount?: number;
  albumThumbnailAssetId?: string | null;
  albumUsers?: RawAlbumUser[];
  ownerId?: string;
  owner?: { id?: string; name?: string };
  createdAt?: string;
  updatedAt?: string;
  lastModifiedAssetTimestamp?: string | null;
}
export interface RawUser {
  id: string;
  name?: string;
  email?: string;
  quotaSizeInBytes?: number | null;
  quotaUsageInBytes?: number | null;
  deletedAt?: string | null;
}

export const isVaultOp = (op: string): op is VaultOp =>
  (VAULT_OPS as readonly string[]).includes(op);

const GB = 1024 ** 3;
const cleanName = (v: unknown) => vaultCleanName(v);
const checkName = (name: string, what: string) => {
  if (!name || name.length > VAULT_NAME_MAX)
    throw new Error(`${what} is 1 to ${VAULT_NAME_MAX} characters.`);
};
const ids = (v: unknown) => [
  ...new Set(
    String(v ?? "")
      .split(/[\s,]+/)
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
  ),
];

function call<T>(
  c: VaultCtx,
  method: "GET" | "PUT" | "POST" | "DELETE",
  path: string,
  body?: unknown,
) {
  return immichCall<T>(c.fetchImpl, c.base, c.key, method, path, body);
}
/** PATCH is not in immichCall's list; Immich answers it the same way. */
function patch<T>(c: VaultCtx, path: string, body: unknown) {
  return immichCall<T>(c.fetchImpl, c.base, c.key, "PATCH" as "PUT", path, body);
}

export async function vaultAlbum(c: VaultCtx, albumId: string): Promise<RawAlbum | undefined> {
  if (!IMMICH_ASSET.test(albumId)) return undefined;
  const r = await call<RawAlbum>(c, "GET", `/albums/${albumId}?withoutAssets=true`);
  if (r.status === 404 || r.status === 400) return undefined;
  if (!r.ok) throw new AppUnreachableError(`Immich answered ${r.status} for an album.`);
  return r.data;
}

export async function vaultUsers(c: VaultCtx): Promise<RawUser[]> {
  const r = await call<RawUser[]>(c, "GET", "/admin/users");
  if (!r.ok) throw new AppUnreachableError(`Immich answered ${r.status} for its people.`);
  return (r.data ?? []).filter((u) => u.id && !u.deletedAt);
}

export async function vaultMe(c: VaultCtx): Promise<{ id: string; name?: string }> {
  const r = await call<{ id: string; name?: string }>(c, "GET", "/users/me");
  if (!r.ok || !r.data?.id)
    throw new AppUnreachableError(`Immich answered ${r.status} for /users/me.`);
  return r.data;
}

export const memberIds = (a: RawAlbum) =>
  new Set((a.albumUsers ?? []).map((u) => u.user?.id).filter((x): x is string => Boolean(x)));

/**
 * A new Immich shared album with these people as editors (they add and remove their own photos),
 * read back. Shared by the owner's plans and by Hearth Camera's + (vault/service.ts).
 */
export async function makeVaultAlbum(
  c: VaultCtx,
  name: string,
  members: string[],
): Promise<{ ok: true; album: RawAlbum } | { ok: false; result: string }> {
  const made = await call<{ id?: string }>(c, "POST", "/albums", {
    albumName: name,
    description: "A Shared Vault folder, made by Hearth.",
    albumUsers: members.map((id) => ({ userId: id, role: "editor" })),
  });
  if (!made.ok || !made.data?.id)
    return { ok: false, result: `${c.service.name} did not make the folder (${made.status}).` };
  const back = await vaultAlbum(c, made.data.id);
  const missing = members.filter((id) => !back || !memberIds(back).has(id));
  if (!back || missing.length)
    return {
      ok: false,
      result: `Immich made "${name}", but it does not read back with everyone in it.`,
    };
  return { ok: true, album: back };
}

/** Adds and removes a folder's people in Immich, then reads who is in it back. */
export async function setVaultAlbumPeople(
  c: VaultCtx,
  albumId: string,
  add: string[],
  remove: string[],
): Promise<Set<string> | undefined> {
  if (add.length)
    await call<unknown>(c, "PUT", `/albums/${albumId}/users`, {
      albumUsers: add.map((userId) => ({ userId, role: "editor" })),
    });
  for (const userId of remove)
    await call<unknown>(c, "DELETE", `/albums/${albumId}/user/${userId}`);
  const back = await vaultAlbum(c, albumId);
  return back ? memberIds(back) : undefined;
}

export interface VaultAsset {
  id: string;
  type?: string;
  ownerId?: string;
  originalFileName?: string;
  fileCreatedAt?: string;
  createdAt?: string;
  checksum?: string;
  isTrashed?: boolean;
  exifInfo?: {
    fileSizeInByte?: number | null;
    make?: string | null;
    model?: string | null;
    city?: string | null;
  } | null;
  /** The Shared Vault folder it is in (Hearth's id). */
  folderId: string;
}

/** Most files Hearth reads from the vault at once (Free up space, and checking a delete). */
export const VAULT_READ_MAX = 5000;

/**
 * Every photo and video in the vault's folders on this Immich, with its size and checksum. Only
 * these can be deleted from Shared Vault: nothing else in the owner's library.
 */
export async function vaultAssets(
  c: VaultCtx,
  handle: DbHandle,
): Promise<{ assets: Map<string, VaultAsset>; partial: boolean }> {
  const folders = await handle.db
    .select()
    .from(t.vaultFolders)
    .where(eq(t.vaultFolders.serviceId, c.service.id))
    .all();
  const assets = new Map<string, VaultAsset>();
  let partial = false;
  for (const f of folders) {
    for (let page = 1; page <= 50; page++) {
      if (assets.size >= VAULT_READ_MAX) {
        partial = true;
        break;
      }
      const r = await call<{
        assets?: { items?: Omit<VaultAsset, "folderId">[]; nextPage?: string | null };
      }>(c, "POST", "/search/metadata", {
        albumIds: [f.albumId],
        withExif: true,
        withDeleted: false,
        order: "desc",
        size: 250,
        page,
      });
      if (!r.ok)
        throw new AppUnreachableError(`Immich answered ${r.status} for a folder's photos.`);
      for (const a of r.data?.assets?.items ?? [])
        if (a.id && IMMICH_ASSET.test(a.id) && !a.isTrashed && !assets.has(a.id))
          assets.set(a.id, { ...a, folderId: f.id });
      if (!r.data?.assets?.nextPage) break;
    }
  }
  return { assets, partial };
}

/**
 * The folder Hearth recorded for this album on this Immich. Only these are Shared Vault's: the
 * owner's other albums are never renamed, emptied of people or deleted from here.
 */
export async function recordedFolder(c: VaultCtx, handle: DbHandle, albumId: string) {
  if (!IMMICH_ASSET.test(albumId)) return undefined;
  return handle.db
    .select()
    .from(t.vaultFolders)
    .where(and(eq(t.vaultFolders.serviceId, c.service.id), eq(t.vaultFolders.albumId, albumId)))
    .get();
}

/**
 * Someone who joined Shared Vault and is still in it. Only their accounts are Hearth's to change
 * (space, removal): never another account on the same Immich.
 */
export async function vaultPersonOf(handle: DbHandle, userId: string) {
  if (!IMMICH_ASSET.test(userId)) return undefined;
  const rows = await handle.db
    .select()
    .from(t.vaultPeople)
    .where(eq(t.vaultPeople.userId, userId))
    .all();
  return rows.find((r) => r.status !== "removed");
}

const NOT_A_FOLDER = "That is not a Shared Vault folder, so Hearth leaves it alone.";
const NOT_A_PERSON = "That account is not someone in Shared Vault, so Hearth leaves it alone.";
const ALBUM_OPS: readonly VaultOp[] = [
  "vault-folder-rename",
  "vault-folder-cover",
  "vault-folder-delete",
  "vault-member-add",
  "vault-member-remove",
];
const PERSON_OPS: readonly VaultOp[] = [
  "vault-member-add",
  "vault-member-remove",
  "vault-quota",
  "vault-person-remove",
];

const sizeOf = (a: VaultAsset) => Number(a.exifInfo?.fileSizeInByte ?? 0);
const gbText = (b: number) =>
  b >= 1024 ** 3
    ? `${(b / 1024 ** 3).toFixed(1)} GB`
    : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`;

/* ---------- Planning ---------- */

export async function planVault(
  c: VaultCtx,
  handle: DbHandle,
  op: VaultOp,
  params: StepParams | undefined,
  base: PlannedStep,
): Promise<PlannedStep> {
  const p = params ?? {};
  const step = (
    label: string,
    out: StepParams,
    settings: { name: string; before: string; after: string }[],
  ) => ({
    ...base,
    label,
    serviceName: c.service.name,
    params: { op, ...out },
    change: { summary: label, settings },
  });
  const userName = (users: RawUser[], id: string) =>
    users.find((u) => u.id === id)?.name ?? "someone";

  if (op === "vault-items-delete") {
    const want = ids(p.body);
    if (!want.length) throw new Error("Choose at least one photo or video.");
    if (want.length > VAULT_DELETE_CHUNK)
      throw new Error(`One step holds at most ${VAULT_DELETE_CHUNK}; split them over more steps.`);
    const { assets } = await vaultAssets(c, handle);
    const found = want.map((id) => assets.get(id)).filter((a): a is VaultAsset => Boolean(a));
    if (found.length !== want.length)
      throw new Error(
        "Some of those are not in a Shared Vault folder, so Hearth leaves them alone.",
      );
    const users = await vaultUsers(c);
    const bytes = found.reduce((n, a) => n + sizeOf(a), 0);
    const people = [...new Set(found.map((a) => userName(users, a.ownerId ?? "")))];
    const videos = found.filter((a) => a.type === "VIDEO").length;
    const what = [
      found.length - videos
        ? `${found.length - videos} photo${found.length - videos === 1 ? "" : "s"}`
        : "",
      videos ? `${videos} video${videos === 1 ? "" : "s"}` : "",
    ]
      .filter(Boolean)
      .join(" and ");
    return step(
      `Delete ${what} from Shared Vault (${gbText(bytes)})`,
      { body: want.join(","), bytes },
      [
        {
          name: "In the vault",
          before: `${what}, shared by ${people.join(", ")}`,
          after: `in ${c.service.name}'s trash, then gone when it empties (about ${gbText(bytes)} back)`,
        },
        {
          name: "On their phones",
          before: "their own copies",
          after: "untouched, and never sent again; they get a short note",
        },
      ],
    );
  }

  if (op === "vault-folder-create") {
    const name = cleanName(p.name);
    checkName(name, "A folder name");
    const color = (VAULT_COLORS as readonly string[]).includes(String(p.color ?? "plain"))
      ? (String(p.color ?? "plain") as VaultColor)
      : "plain";
    const users = await vaultUsers(c);
    const me = await vaultMe(c);
    const members = ids(p.body).filter((id) => id !== me.id);
    const unknown = members.filter((id) => !users.some((u) => u.id === id));
    if (unknown.length) throw new Error("Some of those people have no account in Immich.");
    const taken = await handle.db
      .select()
      .from(t.vaultFolders)
      .where(eq(t.vaultFolders.serviceId, c.service.id))
      .all();
    if (taken.some((f) => f.name.toLowerCase() === name.toLowerCase()))
      throw new Error(`There is already a Shared Vault folder called "${name}".`);
    const who = members.map((id) => userName(users, id));
    return step(
      `Make the Shared Vault folder "${name}" in ${c.service.name}${who.length ? `, shared with ${who.join(", ")}` : ""}`,
      { name, color, body: members.join(","), ...(p.isDefault ? { isDefault: true } : {}) },
      [
        { name: `Folder "${name}"`, before: "not there", after: "a shared album in Immich" },
        {
          name: "Who can add photos",
          before: "nobody",
          after: who.length ? `you, ${who.join(", ")}` : "you (invite people next)",
        },
      ],
    );
  }

  const albumId = String(p.albumId ?? "").toLowerCase();
  if (ALBUM_OPS.includes(op) && !(await recordedFolder(c, handle, albumId)))
    throw new Error(NOT_A_FOLDER);
  if (op !== "vault-person-remove" && op !== "vault-quota") {
    const album = await vaultAlbum(c, albumId);
    if (!album) throw new Error(`${c.service.name} has no such folder.`);
    const name = album.albumName;

    if (op === "vault-folder-rename") {
      const to = cleanName(p.name);
      checkName(to, "A folder name");
      if (to === name) throw new Error(`It is already called "${name}".`);
      return step(`Rename the folder "${name}" to "${to}"`, { albumId, name: to, before: name }, [
        { name: "Folder name", before: name, after: to },
      ]);
    }
    if (op === "vault-folder-cover") {
      const assetId = String(p.assetId ?? "").toLowerCase();
      if (!IMMICH_ASSET.test(assetId)) throw new Error("Say which photo to use (its Immich id).");
      return step(
        `Use a new cover photo for "${name}"`,
        { albumId, assetId, name, before: album.albumThumbnailAssetId ?? "" },
        [{ name: `Cover of "${name}"`, before: "the current photo", after: "the photo you chose" }],
      );
    }
    if (op === "vault-folder-delete") {
      const n = album.assetCount ?? 0;
      return step(`Delete the folder "${name}"`, { albumId, name }, [
        {
          name: `Folder "${name}"`,
          before: `${n} photo${n === 1 ? "" : "s"} and videos, shared with ${memberIds(album).size} people`,
          after:
            "gone: the people it was shared with can't see it any more. No photo or video is deleted: each person keeps the ones they added in their own Immich library",
        },
      ]);
    }
    const users = await vaultUsers(c);
    const userId = String(p.userId ?? "").toLowerCase();
    if (!users.some((u) => u.id === userId))
      throw new Error("That person has no account in Immich.");
    if (!(await vaultPersonOf(handle, userId))) throw new Error(NOT_A_PERSON);
    const who = userName(users, userId);
    if (op === "vault-member-add") {
      if (memberIds(album).has(userId)) throw new Error(`${who} is already in "${name}".`);
      return step(`Add ${who} to the folder "${name}"`, { albumId, userId, name, who }, [
        { name: `${who} in "${name}"`, before: "not in it", after: "can see it and add photos" },
      ]);
    }
    // vault-member-remove
    if (!memberIds(album).has(userId)) throw new Error(`${who} is not in "${name}".`);
    return step(`Take ${who} out of the folder "${name}"`, { albumId, userId, name, who }, [
      {
        name: `${who} in "${name}"`,
        before: "can see it and add photos",
        after: "no longer in it (what they shared stays in their own Immich library)",
      },
    ]);
  }

  const users = await vaultUsers(c);
  const me = await vaultMe(c);
  const userId = String(p.userId ?? "").toLowerCase();
  const user = users.find((u) => u.id === userId);
  if (!user) throw new Error("That person has no account in Immich.");
  if (user.id === me.id)
    throw new Error("That is your own Immich account; Hearth never removes it.");
  if (!(await vaultPersonOf(handle, userId))) throw new Error(NOT_A_PERSON);
  const who = user.name ?? "them";
  if (op === "vault-quota") {
    const gb = Number(p.quotaGB);
    if (!Number.isInteger(gb) || gb < 1 || gb > 10_000) throw new Error("Space is 1 to 10000 GB.");
    const before = user.quotaSizeInBytes
      ? `${Math.round(user.quotaSizeInBytes / GB)} GB`
      : "no limit";
    return step(
      `Give ${who} ${gb} GB of space in ${c.service.name}`,
      { userId, quotaGB: gb, who },
      [{ name: `${who}'s space`, before, after: `${gb} GB` }],
    );
  }
  // vault-person-remove
  return step(`Remove ${who} from Shared Vault and ${c.service.name}`, { userId, who }, [
    {
      name: `${who}'s account in ${c.service.name}`,
      before: "can sign in and share",
      after: `removed; ${c.service.name} deletes what they uploaded after its own waiting period`,
    },
  ]);
}

/* ---------- Running ---------- */

export async function runVault(c: VaultCtx, handle: DbHandle, p: StepParams): Promise<StepOutcome> {
  const op = String(p.op) as VaultOp;
  const albumId = String(p.albumId ?? "");
  const userId = String(p.userId ?? "");
  const now = new Date().toISOString();

  if (op === "vault-items-delete") {
    const want = ids(p.body);
    // Checked again now: only what is still in a Shared Vault folder is deleted.
    const { assets } = await vaultAssets(c, handle);
    const still = want.map((id) => assets.get(id)).filter((a): a is VaultAsset => Boolean(a));
    if (!still.length)
      return { ok: true, stale: true, result: "They were already gone from the vault." };
    const r = await call<unknown>(c, "DELETE", "/assets", {
      ids: still.map((a) => a.id),
      force: false,
    });
    if (!r.ok) return { ok: false, result: `Immich refused it (${r.status}).` };
    const left = await vaultAssets(c, handle);
    const gone = still.filter((a) => !left.assets.has(a.id));
    for (const a of gone)
      await handle.db
        .insert(t.vaultRemoved)
        .values({
          assetId: a.id,
          checksum: a.checksum ?? null,
          ownerId: a.ownerId ?? null,
          bytes: sizeOf(a) || null,
          removedAt: now,
        })
        .onConflictDoNothing()
        .run();
    const freed = gone.reduce((n, a) => n + sizeOf(a), 0);
    return gone.length === still.length
      ? {
          ok: true,
          verified: true,
          freedBytes: freed,
          result: `Deleted ${gone.length} from Shared Vault (${gbText(freed)}). Immich confirms it; they wait in its trash until it empties.`,
        }
      : {
          ok: false,
          result: `Immich deleted ${gone.length} of ${still.length}; the rest are still in the vault.`,
        };
  }

  if (op === "vault-folder-create") {
    const name = String(p.name);
    const members = ids(p.body);
    // Two plans made before either ran (a second press of Make it): only the first makes it.
    const already = (
      await handle.db
        .select()
        .from(t.vaultFolders)
        .where(eq(t.vaultFolders.serviceId, c.service.id))
        .all()
    ).some((f) => f.name.toLowerCase() === name.toLowerCase());
    if (already)
      return {
        ok: false,
        result: `There is already a Shared Vault folder called "${name}", so nothing was made.`,
      };
    const made = await makeVaultAlbum(c, name, members);
    if (!made.ok) return made;
    const back = made.album;
    if (p.isDefault)
      await handle.db
        .update(t.vaultFolders)
        .set({ isDefault: false })
        .where(eq(t.vaultFolders.serviceId, c.service.id))
        .run();
    await handle.db
      .insert(t.vaultFolders)
      .values({
        id: randomUUID(),
        serviceId: c.service.id,
        albumId: back.id,
        name,
        color: String(p.color ?? "plain"),
        status: "active",
        isDefault: Boolean(p.isDefault),
        createdAt: now,
      })
      .run();
    return {
      ok: true,
      verified: true,
      result: `Made the folder "${name}"${members.length ? ` with ${members.length} ${members.length === 1 ? "person" : "people"} in it` : ""}. Immich confirms it.`,
    };
  }

  // Checked again now: the folder and the person may have left Shared Vault since the plan.
  if (ALBUM_OPS.includes(op) && !(await recordedFolder(c, handle, albumId)))
    return { ok: false, result: `${NOT_A_FOLDER} Nothing was changed.` };
  if (PERSON_OPS.includes(op) && !(await vaultPersonOf(handle, userId)))
    return { ok: false, result: `${NOT_A_PERSON} Nothing was changed.` };

  if (op === "vault-folder-rename" || op === "vault-folder-cover") {
    const body =
      op === "vault-folder-rename"
        ? { albumName: String(p.name) }
        : { albumThumbnailAssetId: String(p.assetId) };
    const r = await patch<unknown>(c, `/albums/${albumId}`, body);
    if (!r.ok) return { ok: false, result: `Immich refused it (${r.status}).` };
    const back = await vaultAlbum(c, albumId);
    const ok =
      op === "vault-folder-rename"
        ? back?.albumName === String(p.name)
        : back?.albumThumbnailAssetId === String(p.assetId);
    if (ok && op === "vault-folder-rename")
      await handle.db
        .update(t.vaultFolders)
        .set({ name: String(p.name) })
        .where(and(eq(t.vaultFolders.serviceId, c.service.id), eq(t.vaultFolders.albumId, albumId)))
        .run();
    return ok
      ? {
          ok: true,
          verified: true,
          result:
            op === "vault-folder-rename"
              ? `The folder is called "${p.name}" now. Immich confirms it.`
              : `"${p.name}" has its new cover. Immich confirms it.`,
        }
      : { ok: false, result: "Immich answered, but the change does not read back." };
  }

  if (op === "vault-folder-delete") {
    const r = await call<unknown>(c, "DELETE", `/albums/${albumId}`);
    if (!r.ok && r.status !== 404) return { ok: false, result: `Immich refused it (${r.status}).` };
    const gone = !(await vaultAlbum(c, albumId));
    if (gone)
      await handle.db
        .delete(t.vaultFolders)
        .where(and(eq(t.vaultFolders.serviceId, c.service.id), eq(t.vaultFolders.albumId, albumId)))
        .run();
    return gone
      ? {
          ok: true,
          verified: true,
          result: `The folder "${p.name}" is deleted. Immich confirms it.`,
        }
      : { ok: false, result: "Immich answered, but the folder is still there." };
  }

  if (op === "vault-member-add" || op === "vault-member-remove") {
    const r =
      op === "vault-member-add"
        ? await call<unknown>(c, "PUT", `/albums/${albumId}/users`, {
            albumUsers: [{ userId, role: "editor" }],
          })
        : await call<unknown>(c, "DELETE", `/albums/${albumId}/user/${userId}`);
    if (!r.ok) return { ok: false, result: `Immich refused it (${r.status}).` };
    const back = await vaultAlbum(c, albumId);
    const inIt = Boolean(back && memberIds(back).has(userId));
    const ok = op === "vault-member-add" ? inIt : !inIt;
    return ok
      ? {
          ok: true,
          verified: true,
          result:
            op === "vault-member-add"
              ? `${p.who} is in "${p.name}" now. Immich confirms it.`
              : `${p.who} is out of "${p.name}". Immich confirms it.`,
        }
      : {
          ok: false,
          result: "Immich answered, but the folder's people do not read back that way.",
        };
  }

  if (op === "vault-quota") {
    const bytes = Number(p.quotaGB) * GB;
    const r = await call<unknown>(c, "PUT", `/admin/users/${userId}`, { quotaSizeInBytes: bytes });
    if (!r.ok) return { ok: false, result: `Immich refused it (${r.status}).` };
    const back = (await vaultUsers(c)).find((u) => u.id === userId);
    const ok = back?.quotaSizeInBytes === bytes;
    if (ok)
      await handle.db
        .update(t.vaultPeople)
        .set({ quotaGb: Number(p.quotaGB) })
        .where(eq(t.vaultPeople.userId, userId))
        .run();
    return ok
      ? {
          ok: true,
          verified: true,
          result: `${p.who} has ${p.quotaGB} GB now. Immich confirms it.`,
        }
      : { ok: false, result: "Immich answered, but the new space does not read back." };
  }

  // vault-person-remove: their keys stop working first (Immich keeps the account a while).
  try {
    await revokeAllKeys(c, userId);
  } catch (error) {
    return {
      ok: false,
      result: `Hearth couldn't cancel ${p.who}'s keys first, so nothing was removed (${error instanceof Error ? error.message : String(error)}).`,
    };
  }
  const r = await call<unknown>(c, "DELETE", `/admin/users/${userId}`, { force: false });
  if (!r.ok && r.status !== 404) return { ok: false, result: `Immich refused it (${r.status}).` };
  const still = (await vaultUsers(c)).some((u) => u.id === userId);
  if (!still) {
    const gone = await handle.db
      .select()
      .from(t.vaultPeople)
      .where(eq(t.vaultPeople.userId, userId))
      .all();
    await handle.db
      .update(t.vaultPeople)
      .set({ status: "removed", removedAt: now })
      .where(eq(t.vaultPeople.userId, userId))
      .run();
    // Their app's key for the invite page goes with them.
    for (const person of gone)
      await handle.db.delete(t.vaultAppKeys).where(eq(t.vaultAppKeys.personId, person.id)).run();
  }
  return still
    ? { ok: false, result: "Immich answered, but the account is still there." }
    : { ok: true, verified: true, result: `${p.who} is removed. Immich confirms it.` };
}
