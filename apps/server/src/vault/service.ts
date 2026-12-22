import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import {
  sortVaultFolders,
  VAULT_APP_FOLDERS_PER_DAY,
  VAULT_COLORS,
  VAULT_RESUMABLE_LEVEL,
  VAULT_DEFAULT_QUOTA_GB,
  VAULT_INVITE_DAYS,
  VAULT_IPHONE_ALBUM,
  VAULT_ITEM_NAME_MAX,
  vaultCleanName,
  vaultEvents,
  vaultLength,
  vaultReadableName,
  vaultWhatItIs,
  VAULT_NAME_MAX,
  vaultInviteMessage,
  type SharedVaultView,
  type VaultActivity,
  type VaultAppFolder,
  type VaultAppPeople,
  type VaultAppPerson,
  type VaultColor,
  type VaultCopy,
  type VaultEventView,
  type VaultMoment,
  type VaultFolder,
  type VaultInvite,
  type VaultInviteMade,
  type VaultItem,
  type VaultItemPage,
  type VaultIphoneJoined,
  type VaultJoined,
  type VaultJoinInfo,
  type VaultPerson,
  type VaultSpace,
} from "@dragon-control/core";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import { recordAudit } from "../store/audit";
import { ConflictError, InvalidRequestError, NotFoundError } from "../store/errors";
import { IMMICH_ASSET, immichCall } from "../apps/immich";
import type { Fetch } from "../apps/http";
import { joinInImmich } from "./join";
import { downloadOriginal, syncCopy, type DownloadOriginal } from "./copies";
import {
  makeVaultAlbum,
  memberIds,
  setVaultAlbumPeople,
  vaultAlbum,
  vaultAssets,
  vaultMe,
  vaultUsers,
  type RawAlbum,
  type RawUser,
  type VaultCtx,
} from "./ops";

/**
 * Shared Vault's reads and Hearth's own records. Everything that changes Immich is a plan
 * (vault/ops.ts); what only Hearth keeps (a folder finished or not, its colour, invites) changes
 * here, for the owner only, and is written to the audit log.
 */

type ImmichWith = <T>(
  serviceId: string,
  purpose: string,
  fn: (fetchImpl: Fetch, base: string, key: string) => Promise<T>,
  access?: "read" | "change",
) => Promise<T>;

export interface SharedVaultDeps {
  handle: DbHandle;
  /** The Immich apps Hearth watches. */
  immichServices: () => Promise<{ id: string; name: string }[]>;
  immichWith: ImmichWith;
  /** The address invite links open (the invite page), once outside access is set up. */
  inviteBase: () => Promise<string | undefined>;
  /** The owner's name, for the invite message. */
  ownerName: () => Promise<string>;
  /** Immich's outside address (through the tunnel), which joined phones upload to. */
  photosBase: () => Promise<string | undefined>;
  /** Drives Hearth can write to (Storage & Files' roots), for copies for Studio and the TV. */
  files?: { absolute: (rootId: string, relative?: string) => Promise<string> };
  /** Writes one original from Immich to a file (vault/copies.ts; a stand-in in tests). */
  download?: DownloadOriginal;
  /** Jellyfin, Emby and Plex on this Hearth, with their containers' folders, for Show on TV. */
  mediaServers?: () => Promise<
    {
      id: string;
      name: string;
      app: "jellyfin" | "emby" | "plex";
      mounts: { source: string; destination: string }[];
    }[]
  >;
  /**
   * Hearth's secret store, for the key it keeps for each person who joined on an iPhone (to add
   * their photos to the folder). Absent: iPhones can't join.
   */
  secrets?: {
    keep: (name: string, value: string) => Promise<string>;
    use: (id: string, purpose: string) => Promise<string>;
    drop: (id: string) => Promise<void>;
  };
  now?: () => Date;
}

interface RawAsset {
  id: string;
  type?: string;
  ownerId?: string;
  originalFileName?: string;
  fileCreatedAt?: string;
  localDateTime?: string;
  createdAt?: string;
  isTrashed?: boolean;
  duration?: string;
  people?: { name?: string }[];
  exifInfo?: { city?: string | null; state?: string | null } | null;
}

/** How many of a folder's newest items the activity line looks at. */
const RECENT = 100;
/** Items added within this long of the newest one count as the same batch. */
const BATCH_MS = 6 * 3_600_000;
const PAGE = 60;
type Actor = "you" | "dragon-control" | "agent";

/** A refusal the invite page and the app may show as written (nothing internal in it). */
export class VaultJoinRefused extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 401 | 403 | 404 | 409 | 429,
  ) {
    super(message);
    this.name = "VaultJoinRefused";
  }
}

/** What Hearth calls the owner when they have not given their name. */
export const OWNER_FALLBACK = "Your host";

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** The activity line: the newest batch one person added (they arrive in one go from a phone). */
export function latestActivity(
  assets: RawAsset[],
  names: Map<string, string>,
): VaultActivity | undefined {
  const added = assets
    .filter((a) => a.createdAt && !a.isTrashed)
    .sort((a, b) => Date.parse(b.createdAt!) - Date.parse(a.createdAt!));
  const newest = added[0];
  if (!newest) return undefined;
  const from = Date.parse(newest.createdAt!) - BATCH_MS;
  const batch = added.filter(
    (a) => a.ownerId === newest.ownerId && Date.parse(a.createdAt!) >= from,
  );
  const who = newest.ownerId ? names.get(newest.ownerId) : undefined;
  return {
    ...(who ? { who } : {}),
    photos: batch.filter((a) => a.type !== "VIDEO").length,
    videos: batch.filter((a) => a.type === "VIDEO").length,
    at: newest.createdAt!,
  };
}

export class SharedVault {
  constructor(private readonly deps: SharedVaultDeps) {}

  private now() {
    return this.deps.now?.() ?? new Date();
  }

  private async immich() {
    return (await this.deps.immichServices())[0];
  }

  private async withImmich<T>(
    purpose: string,
    fn: (c: VaultCtx) => Promise<T>,
    access: "read" | "change" = "read",
  ) {
    const svc = await this.immich();
    if (!svc)
      throw new ConflictError("Shared Vault keeps photos in Immich. Add Immich to Hearth first.");
    return this.deps.immichWith(
      svc.id,
      purpose,
      (fetchImpl, base, key) => fn({ fetchImpl, base, key, service: svc }),
      access,
    );
  }

  private async search(c: VaultCtx, body: Record<string, unknown>) {
    const r = await immichCall<{ assets?: { items?: RawAsset[]; nextPage?: string | null } }>(
      c.fetchImpl,
      c.base,
      c.key,
      "POST",
      "/search/metadata",
      { withDeleted: false, ...body },
    );
    if (!r.ok) throw new InvalidRequestError(`Immich answered ${r.status} for a folder's photos.`);
    return r.data?.assets ?? {};
  }

  /**
   * How many photos and videos a folder holds now. From search, which leaves out Immich's trash:
   * an album's own assetCount still counts what was deleted until the trash empties (12-21: the
   * panel said 2 photos after the phone had removed both).
   */
  private async counts(
    c: VaultCtx,
    albumId: string,
    fallback: number,
  ): Promise<{ total: number; videos: number }> {
    const ask = (type?: string) =>
      immichCall<{ total?: number }>(c.fetchImpl, c.base, c.key, "POST", "/search/statistics", {
        albumIds: [albumId],
        ...(type ? { type } : {}),
      });
    const [all, videos] = await Promise.all([ask(), ask("VIDEO")]);
    return {
      total: all.ok ? Number(all.data?.total ?? 0) : fallback,
      videos: videos.ok ? Number(videos.data?.total ?? 0) : 0,
    };
  }

  /** Everything the panel shows. Immich being unreachable is a line on the panel, not an error. */
  async view(): Promise<SharedVaultView> {
    const db = this.deps.handle.db;
    const svc = await this.immich();
    const inviteBase = await this.deps.inviteBase();
    const rows = svc
      ? await db.select().from(t.vaultFolders).where(eq(t.vaultFolders.serviceId, svc.id)).all()
      : [];
    const peopleRows = await db.select().from(t.vaultPeople).all();
    const inviteRows = await db.select().from(t.vaultInvites).all();
    const base: SharedVaultView = {
      ...(svc ? { immich: { serviceId: svc.id, name: svc.name } } : {}),
      ...(inviteBase ? { inviteBase } : {}),
      folders: [],
      people: [],
      invites: inviteRows.map((i) => this.inviteOf(i, rows)),
    };
    let users: RawUser[] = [];
    let me: { id: string; name?: string } | undefined;
    const folders: VaultFolder[] = [];
    if (svc) {
      try {
        await this.withImmich("read Shared Vault", async (c) => {
          users = await vaultUsers(c);
          me = await vaultMe(c);
          // How full the photos' drive is (a warning on the panel that links to Free up space).
          const disk = await immichCall<{ diskUsagePercentage?: number; diskAvailable?: string }>(
            c.fetchImpl,
            c.base,
            c.key,
            "GET",
            "/server/storage",
          ).catch(() => undefined);
          const pct = Number(disk?.data?.diskUsagePercentage);
          if (disk?.ok && Number.isFinite(pct))
            base.disk = {
              usedPercent: Math.round(pct),
              ...(disk.data?.diskAvailable ? { available: disk.data.diskAvailable } : {}),
            };
          // Long videos come in from outside in pieces, which needs Immich 4.0 (feature level 5).
          const version = await immichCall<{
            major?: number;
            minor?: number;
            patch?: number;
            featureLevel?: number;
          }>(c.fetchImpl, c.base, c.key, "GET", "/server/version").catch(() => undefined);
          if (version?.ok && Number(version.data?.featureLevel ?? 0) < VAULT_RESUMABLE_LEVEL)
            base.immichOld = {
              version: [version.data?.major, version.data?.minor, version.data?.patch]
                .map((n) => Number(n ?? 0))
                .join("."),
            };
          const names = new Map(users.map((u) => [u.id, u.name ?? "Someone"]));
          const personOf = new Map(
            peopleRows.filter((p) => p.userId).map((p) => [p.userId!, p.id]),
          );
          for (const row of rows) {
            const album = await vaultAlbum(c, row.albumId);
            if (!album) continue; // deleted in Immich itself: no card for it
            const recent = await this.search(c, {
              albumIds: [row.albumId],
              order: "desc",
              size: RECENT,
              page: 1,
            });
            const counts = await this.counts(c, row.albumId, album.assetCount ?? 0);
            folders.push(
              this.folderOf(row, album, me!, names, personOf, recent.items ?? [], counts),
            );
          }
        });
      } catch (e) {
        base.problem = e instanceof Error ? e.message : String(e);
      }
    }
    for (const f of folders) {
      const copy = await this.copyOf(f.id).catch(() => undefined);
      if (copy) f.copy = copy;
    }
    base.folders = sortVaultFolders(folders);
    const iphones = new Map(
      (await db.select().from(t.vaultIphones).all()).map((r) => [r.personId, r]),
    );
    base.people = peopleRows.map((p) => {
      const person = this.personOf(p, users, folders, inviteRows);
      const phone = iphones.get(p.id);
      return phone
        ? {
            ...person,
            iphone: {
              ...(phone.lastSyncAt ? { lastSyncAt: phone.lastSyncAt } : {}),
              ...(phone.problem ? { problem: phone.problem } : {}),
            },
          }
        : person;
    });
    return base;
  }

  private folderOf(
    row: typeof t.vaultFolders.$inferSelect,
    album: RawAlbum,
    me: { id: string; name?: string },
    names: Map<string, string>,
    personOf: Map<string, string>,
    recent: RawAsset[],
    counts: { total: number; videos: number },
  ): VaultFolder {
    const latest = latestActivity(recent, names);
    const ownerId = album.ownerId ?? album.owner?.id ?? me.id;
    const members = [
      { userId: ownerId, name: names.get(ownerId) ?? album.owner?.name ?? "You", owner: true },
      ...(album.albumUsers ?? [])
        .filter((u) => u.user?.id && u.user.id !== ownerId)
        .map((u) => ({
          userId: u.user!.id!,
          name: u.user!.name ?? names.get(u.user!.id!) ?? "Someone",
          ...(personOf.get(u.user!.id!) ? { personId: personOf.get(u.user!.id!)! } : {}),
        })),
    ];
    const { total, videos } = counts;
    return {
      id: row.id,
      albumId: row.albumId,
      name: album.albumName || row.name,
      color: (VAULT_COLORS as readonly string[]).includes(row.color)
        ? (row.color as VaultColor)
        : "plain",
      status: row.status,
      ...(row.isDefault ? { isDefault: true } : {}),
      ...(album.albumThumbnailAssetId ? { coverId: album.albumThumbnailAssetId } : {}),
      photos: Math.max(0, total - videos),
      videos,
      members,
      ...(latest ? { latest } : {}),
      createdAt: row.createdAt,
      ...(row.createdBy
        ? {
            madeBy:
              members.find((m) => m.userId === row.createdBy)?.name ??
              names.get(row.createdBy) ??
              "Someone",
          }
        : {}),
      ...(row.doneAt ? { doneAt: row.doneAt } : {}),
      ...(latest?.at || album.lastModifiedAssetTimestamp
        ? { lastAddedAt: latest?.at ?? album.lastModifiedAssetTimestamp! }
        : {}),
    };
  }

  private personOf(
    p: typeof t.vaultPeople.$inferSelect,
    users: RawUser[],
    folders: VaultFolder[],
    invites: (typeof t.vaultInvites.$inferSelect)[],
  ): VaultPerson {
    const user = p.userId ? users.find((u) => u.id === p.userId) : undefined;
    const inFolders = p.userId
      ? folders.filter((f) => f.members.some((m) => m.userId === p.userId)).map((f) => f.id)
      : [];
    const pending = invites
      .filter((i) => i.personId === p.id && !i.usedAt && !i.cancelledAt)
      .map((i) => i.folderId);
    const last = folders
      .filter(
        (f) => f.latest && f.latest.who === (user?.name ?? p.name) && inFolders.includes(f.id),
      )
      .map((f) => f.latest!.at)
      .sort()
      .at(-1);
    return {
      id: p.id,
      name: p.name,
      status: p.status,
      ...(p.userId ? { userId: p.userId } : {}),
      quotaGB: user?.quotaSizeInBytes ? Math.round(user.quotaSizeInBytes / 1024 ** 3) : p.quotaGb,
      ...(user?.quotaUsageInBytes != null ? { usedBytes: user.quotaUsageInBytes } : {}),
      folderIds: [...new Set([...inFolders, ...pending])],
      ...(last ? { lastActiveAt: last } : {}),
      createdAt: p.createdAt,
    };
  }

  private inviteOf(
    i: typeof t.vaultInvites.$inferSelect,
    folders: (typeof t.vaultFolders.$inferSelect)[],
  ): VaultInvite {
    const status: VaultInvite["status"] = i.usedAt
      ? "used"
      : i.cancelledAt
        ? "cancelled"
        : Date.parse(i.expiresAt) <= this.now().getTime()
          ? "expired"
          : "pending";
    return {
      id: i.id,
      personId: i.personId,
      folderId: i.folderId,
      folderName: folders.find((f) => f.id === i.folderId)?.name ?? "a folder",
      createdAt: i.createdAt,
      expiresAt: i.expiresAt,
      status,
    };
  }

  /** A folder's photos and videos, newest first: by one person, or videos only. */
  async items(
    folderId: string,
    opts: { page?: number; userId?: string; videos?: boolean } = {},
  ): Promise<VaultItemPage> {
    const row = await this.folderRow(folderId);
    const page = Math.max(1, Math.min(1000, Math.trunc(opts.page ?? 1)));
    return this.withImmich("show a Shared Vault folder", async (c) => {
      const names = new Map((await vaultUsers(c)).map((u) => [u.id, u.name ?? "Someone"]));
      const given = new Map(
        (await this.deps.handle.db.select().from(t.vaultNames).all()).map((n) => [
          n.assetId,
          n.name,
        ]),
      );
      const items: VaultItem[] = [];
      let next: number | undefined = page;
      // A person filter reads on until a page is full (at most 10 of Immich's pages per answer).
      for (let tries = 0; next && items.length < PAGE && tries < 10; tries++) {
        const r = await this.search(c, {
          albumIds: [row.albumId],
          order: "desc",
          size: PAGE,
          page: next,
          withPeople: true,
          withExif: true,
          ...(opts.videos ? { type: "VIDEO" } : {}),
        });
        for (const a of r.items ?? []) {
          if (!a.id || !IMMICH_ASSET.test(a.id) || a.isTrashed) continue;
          if (opts.userId && a.ownerId !== opts.userId) continue;
          const type = a.type === "VIDEO" ? "video" : "photo";
          const by = a.ownerId ? names.get(a.ownerId) : undefined;
          const length = type === "video" ? vaultLength(a.duration) : undefined;
          const mine = given.get(a.id);
          items.push({
            id: a.id,
            type,
            name: a.originalFileName ?? "Photo",
            title:
              mine ??
              vaultReadableName({
                ...(a.fileCreatedAt ? { takenAt: a.fileCreatedAt } : {}),
                ...(by ? { by } : {}),
                what: vaultWhatItIs({
                  people: (a.people ?? []).map((x) => x.name ?? ""),
                  ...(a.exifInfo?.city ? { place: a.exifInfo.city } : {}),
                  type,
                }),
                ...(a.originalFileName ? { file: a.originalFileName } : {}),
                ...(length ? { length } : {}),
              }),
            ...(mine ? { named: true } : {}),
            ...(a.fileCreatedAt ? { takenAt: a.fileCreatedAt } : {}),
            ...(a.createdAt ? { addedAt: a.createdAt } : {}),
            ...(a.ownerId ? { byUserId: a.ownerId, by: names.get(a.ownerId) ?? "Someone" } : {}),
          });
        }
        const n = Number(r.nextPage);
        next = Number.isInteger(n) && n > next ? n : undefined;
        if (!opts.userId) break;
      }
      return { items, ...(next ? { next } : {}) };
    });
  }

  /**
   * Free up space: everything in the vault's folders by size, who and which folder holds what,
   * and the duplicates Immich found among them. Read only; deleting is a vault-items-delete plan.
   */
  async space(): Promise<VaultSpace> {
    return this.withImmich("read Shared Vault's space", async (c) => {
      const { assets, partial } = await vaultAssets(c, this.deps.handle);
      const users = await vaultUsers(c);
      const names = new Map(users.map((u) => [u.id, u.name ?? "Someone"]));
      const rows = await this.deps.handle.db
        .select()
        .from(t.vaultFolders)
        .where(eq(t.vaultFolders.serviceId, c.service.id))
        .all();
      const folderName = new Map(rows.map((r) => [r.id, r.name]));
      const files = [...assets.values()]
        .map((a) => ({
          id: a.id,
          type: a.type === "VIDEO" ? ("video" as const) : ("photo" as const),
          name: a.originalFileName ?? "Photo",
          bytes: Number(a.exifInfo?.fileSizeInByte ?? 0),
          folderId: a.folderId,
          folderName: folderName.get(a.folderId) ?? "a folder",
          ...(a.ownerId ? { byUserId: a.ownerId, by: names.get(a.ownerId) ?? "Someone" } : {}),
          ...(a.fileCreatedAt ? { takenAt: a.fileCreatedAt } : {}),
          ...(a.createdAt ? { addedAt: a.createdAt } : {}),
        }))
        .sort((a, b) => b.bytes - a.bytes);
      const sum = (list: typeof files) => list.reduce((n, f) => n + f.bytes, 0);
      const people = [...new Set(files.map((f) => f.byUserId).filter((x): x is string => !!x))]
        .map((userId) => {
          const theirs = files.filter((f) => f.byUserId === userId);
          return {
            userId,
            name: names.get(userId) ?? "Someone",
            bytes: sum(theirs),
            files: theirs.length,
          };
        })
        .sort((a, b) => b.bytes - a.bytes);
      const folders = rows
        .map((r) => {
          const inIt = files.filter((f) => f.folderId === r.id);
          return { id: r.id, name: r.name, bytes: sum(inIt), files: inIt.length };
        })
        .sort((a, b) => b.bytes - a.bytes);
      // Immich's own duplicate detection, kept to the vault: the biggest copy first is kept.
      const dup = await immichCall<{ assets?: { id?: string }[] }[]>(
        c.fetchImpl,
        c.base,
        c.key,
        "GET",
        "/duplicates",
      );
      const bySize = new Map(files.map((f) => [f.id, f.bytes]));
      const duplicates = (dup.ok && Array.isArray(dup.data) ? dup.data : [])
        .map((g) =>
          (g.assets ?? [])
            .map((a) => a.id)
            .filter((id): id is string => Boolean(id && bySize.has(id)))
            .sort((a, b) => (bySize.get(b) ?? 0) - (bySize.get(a) ?? 0)),
        )
        .filter((g) => g.length > 1);
      const storage = await immichCall<{ diskSizeRaw?: number; diskUseRaw?: number }>(
        c.fetchImpl,
        c.base,
        c.key,
        "GET",
        "/server/storage",
      );
      return {
        ...(storage.ok && storage.data?.diskSizeRaw
          ? {
              disk: {
                used: Number(storage.data.diskUseRaw ?? 0),
                size: Number(storage.data.diskSizeRaw),
              },
            }
          : {}),
        totalBytes: sum(files),
        people,
        folders,
        files,
        duplicates,
        ...(partial ? { partial: true } : {}),
      };
    });
  }

  /** The asset must be in a Shared Vault folder before Hearth streams it (video, original). */
  async assertInFolder(folderId: string, assetId: string) {
    const row = await this.folderRow(folderId);
    if (!IMMICH_ASSET.test(assetId)) throw new NotFoundError("No such photo.");
    const svc = (await this.immich())!;
    return this.deps.immichWith(
      svc.id,
      "check a Shared Vault photo",
      async (fetchImpl, base, key) => {
        const r = await immichCall<{ albums?: { id?: string }[] }>(
          fetchImpl,
          base,
          key,
          "GET",
          `/albums?assetId=${assetId}`,
        );
        const albums = Array.isArray(r.data)
          ? (r.data as { id?: string }[])
          : (r.data?.albums ?? []);
        if (!albums.some((a) => a.id === row.albumId))
          throw new NotFoundError("No such photo here.");
        return { serviceId: svc.id };
      },
    );
  }

  private async folderRow(folderId: string) {
    const svc = await this.immich();
    const row = svc
      ? await this.deps.handle.db
          .select()
          .from(t.vaultFolders)
          .where(and(eq(t.vaultFolders.id, folderId), eq(t.vaultFolders.serviceId, svc.id)))
          .get()
      : undefined;
    if (!row) throw new NotFoundError("No such Shared Vault folder.");
    return row;
  }

  /** Finished events move to Finished (photos can still be added by hand); reopen brings it back. */
  async setDone(folderId: string, done: boolean, actor: Actor) {
    const row = await this.folderRow(folderId);
    await this.deps.handle.db
      .update(t.vaultFolders)
      .set({ status: done ? "done" : "active", doneAt: done ? this.now().toISOString() : null })
      .where(eq(t.vaultFolders.id, row.id))
      .run();
    await recordAudit(this.deps.handle.db, {
      actor,
      action: `Shared Vault: ${done ? "marked" : "reopened"} "${row.name}"${done ? " as done" : ""}`,
      target: `vault-folder:${row.id}`,
    });
    return { id: row.id, status: done ? "done" : "active" };
  }

  /* ---------- Copies on a drive, for Studio and the TV ---------- */

  /** Copies being brought in step now: another pass for the same folder waits for it. */
  private copying = new Map<string, Promise<{ added: number; removed: number }>>();

  private async copyRow(folderId: string) {
    return this.deps.handle.db
      .select()
      .from(t.vaultCopies)
      .where(eq(t.vaultCopies.folderId, folderId))
      .get();
  }

  /** What the panel shows for a folder's copy (undefined: not copied). */
  async copyOf(folderId: string): Promise<VaultCopy | undefined> {
    const row = await this.copyRow(folderId);
    if (!row || !this.deps.files) return undefined;
    const files = await this.deps.handle.db
      .select()
      .from(t.vaultCopyFiles)
      .where(eq(t.vaultCopyFiles.folderId, folderId))
      .all();
    const hostPath = await this.deps.files.absolute(row.rootId, row.path).catch(() => "");
    return {
      rootId: row.rootId,
      path: row.path,
      hostPath,
      files: files.length,
      bytes: files.reduce((n, f) => n + f.bytes, 0),
      ...(row.lastSyncAt ? { lastSyncAt: row.lastSyncAt } : {}),
      ...(row.problem ? { problem: row.problem } : {}),
    };
  }

  /**
   * Copy a folder to a drive (Shared Vault/<folder> on it) and keep it in step: what Studio and a
   * TV library read. Starts the first pass in the background.
   */
  async startCopy(folderId: string, rootId: string, actor: Actor): Promise<VaultCopy> {
    const files = this.deps.files;
    if (!files) throw new ConflictError("This Hearth can't write to its drives.");
    const folder = await this.folderRow(folderId);
    const rel = `Shared Vault/${PhoneFolder(folder.name)}`;
    // Refuses a drive Hearth can't use (a sample, or a hidden or protected place).
    await files.absolute(rootId, rel);
    const db = this.deps.handle.db;
    const before = await this.copyRow(folderId);
    if (before && (before.rootId !== rootId || before.path !== rel))
      throw new ConflictError("It is already copied to another drive. Stop that copy first.");
    if (!before)
      await db
        .insert(t.vaultCopies)
        .values({ folderId, rootId, path: rel, createdAt: this.now().toISOString() })
        .run();
    await recordAudit(db, {
      actor,
      action: `Shared Vault: copying "${folder.name}" to a drive for Studio and the TV`,
      target: `vault-folder:${folderId}`,
      detail: { rootId, path: rel },
    });
    void this.syncCopies(folderId).catch(() => undefined);
    return (await this.copyOf(folderId))!;
  }

  /** Stop keeping a copy in step. The files already there stay. */
  async stopCopy(folderId: string, actor: Actor) {
    const db = this.deps.handle.db;
    const row = await this.copyRow(folderId);
    if (!row) return { folderId, stopped: false };
    await db.delete(t.vaultCopies).where(eq(t.vaultCopies.folderId, folderId)).run();
    await db.delete(t.vaultCopyFiles).where(eq(t.vaultCopyFiles.folderId, folderId)).run();
    await recordAudit(db, {
      actor,
      action: "Shared Vault: stopped keeping a folder's copy in step (its files stay on the drive)",
      target: `vault-folder:${folderId}`,
      detail: { rootId: row.rootId, path: row.path },
    });
    return { folderId, stopped: true };
  }

  /** Brings every copy (or one) in step: new originals written, removed ones taken away. */
  async syncCopies(onlyFolderId?: string): Promise<{ added: number; removed: number }> {
    const files = this.deps.files;
    if (!files) return { added: 0, removed: 0 };
    const db = this.deps.handle.db;
    const rows = (await db.select().from(t.vaultCopies).all()).filter(
      (r) => !onlyFolderId || r.folderId === onlyFolderId,
    );
    let added = 0;
    let removed = 0;
    for (const row of rows) {
      const running = this.copying.get(row.folderId);
      const pass = running ?? this.copyOne(row);
      if (!running) this.copying.set(row.folderId, pass);
      try {
        const out = await pass;
        added += out.added;
        removed += out.removed;
      } finally {
        if (!running) this.copying.delete(row.folderId);
      }
    }
    return { added, removed };
  }

  private async copyOne(row: typeof t.vaultCopies.$inferSelect) {
    const files = this.deps.files!;
    const db = this.deps.handle.db;
    let added = 0;
    let removed = 0;
    {
      let problem: string | null = null;
      try {
        const folder = await db
          .select()
          .from(t.vaultFolders)
          .where(eq(t.vaultFolders.id, row.folderId))
          .get();
        if (!folder) {
          await this.stopCopy(row.folderId, "dragon-control");
          return { added, removed };
        }
        const items: { id: string; title: string }[] = [];
        for (let page: number | undefined = 1; page;) {
          const r = await this.items(row.folderId, { page });
          items.push(...r.items.map((i) => ({ id: i.id, title: i.title })));
          page = r.next;
        }
        const dir = await files.absolute(row.rootId, row.path);
        const download = this.deps.download ?? downloadOriginal;
        const out = await this.withImmich(`copy "${folder.name}" to a drive`, (c) =>
          syncCopy(this.deps.handle, row.folderId, dir, items, (id, to) =>
            download(c.base, c.key, id, to),
          ),
        );
        added += out.added;
        removed += out.removed;
      } catch (error) {
        problem =
          error instanceof Error && /ENOSPC/.test(error.message)
            ? "The drive is full."
            : "Hearth couldn't copy everything just now; it tries again soon.";
      }
      await db
        .update(t.vaultCopies)
        .set({ lastSyncAt: this.now().toISOString(), problem })
        .where(eq(t.vaultCopies.folderId, row.folderId))
        .run();
    }
    return { added, removed };
  }

  /**
   * Show on TV: for each media server, the copy's folder as that server sees it (through its
   * container's folders), or why it can't see it. Plex gets the folder for its own Add Library.
   */
  async tvTargets(folderId: string) {
    const copy = await this.copyOf(folderId);
    const servers = (await this.deps.mediaServers?.()) ?? [];
    return {
      ...(copy ? { hostPath: copy.hostPath } : {}),
      servers: servers.map((s) => {
        const seen = copy?.hostPath ? containerPathOf(copy.hostPath, s.mounts) : undefined;
        return {
          serviceId: s.id,
          name: s.name,
          app: s.app,
          ...(seen ? { path: seen } : {}),
          ...(s.mounts.length && !seen && copy
            ? { reason: `${s.name} can't see that drive. Copy to a drive it already reads.` }
            : {}),
        };
      }),
    };
  }

  /**
   * A folder's photos grouped into events by time and place (shown in Hearth; nothing changes in
   * Immich). An event with photos from the same time in another folder says which one it looks like.
   */
  async events(folderId: string): Promise<{ events: VaultEventView[]; partial: boolean }> {
    const row = await this.folderRow(folderId);
    return this.withImmich("group a Shared Vault folder into events", async (c) => {
      const { assets, partial } = await vaultAssets(c, this.deps.handle);
      const mine = [...assets.values()].filter((a) => a.folderId === row.id && a.fileCreatedAt);
      const moments: VaultMoment[] = mine.map((a) => ({
        id: a.id,
        takenAt: a.fileCreatedAt!,
        camera: Boolean(a.exifInfo?.make || a.exifInfo?.model),
        ...(a.exifInfo?.city ? { place: a.exifInfo.city } : {}),
      }));
      const names = new Map(
        (await this.deps.handle.db.select().from(t.vaultEventNames).all()).map((n) => [
          n.eventId,
          n.name,
        ]),
      );
      const folders = await this.deps.handle.db.select().from(t.vaultFolders).all();
      const others = [...assets.values()].filter((a) => a.folderId !== row.id && a.fileCreatedAt);
      const HOUR = 3_600_000;
      const events = vaultEvents(moments).map((e): VaultEventView => {
        const from = Date.parse(e.start) - HOUR;
        const to = Date.parse(e.end) + HOUR;
        const hit =
          e.kind === "event"
            ? others.find((a) => {
                const at = Date.parse(a.fileCreatedAt!);
                return at >= from && at <= to;
              })
            : undefined;
        const other = hit ? folders.find((f) => f.id === hit.folderId) : undefined;
        const given = names.get(e.id);
        return {
          ...e,
          ...(given ? { name: given, named: true } : {}),
          count: e.ids.length,
          coverId: e.ids[0]!,
          ...(other ? { looksLike: { folderId: other.id, name: other.name } } : {}),
        };
      });
      return { events, partial };
    });
  }

  /** The owner's name for an event (Hearth only); null brings the automatic one back. */
  async setEventName(eventId: string, name: string | null, actor: Actor) {
    if (!/^ev-(saved|[0-9a-f-]{36})$/.test(eventId)) throw new NotFoundError("No such event.");
    const db = this.deps.handle.db;
    const clean = vaultCleanName(name);
    if (clean.length > VAULT_NAME_MAX)
      throw new InvalidRequestError(`A name is at most ${VAULT_NAME_MAX} characters.`);
    if (!clean)
      await db.delete(t.vaultEventNames).where(eq(t.vaultEventNames.eventId, eventId)).run();
    else
      await db
        .insert(t.vaultEventNames)
        .values({ eventId, name: clean, at: this.now().toISOString() })
        .onConflictDoUpdate({
          target: t.vaultEventNames.eventId,
          set: { name: clean, at: this.now().toISOString() },
        })
        .run();
    await recordAudit(db, {
      actor,
      action: clean
        ? `Shared Vault: named an event "${clean}"`
        : "Shared Vault: an event has its own name again",
      target: `vault-event:${eventId}`,
    });
    return { id: eventId, ...(clean ? { name: clean } : {}) };
  }

  /** The owner's own name for a photo or video (Hearth only; the file keeps its name). */
  async setItemName(folderId: string, assetId: string, name: string | null, actor: Actor) {
    await this.assertInFolder(folderId, assetId);
    const db = this.deps.handle.db;
    const clean = name?.trim().replace(/\s+/g, " ") ?? "";
    if (clean.length > VAULT_ITEM_NAME_MAX)
      throw new InvalidRequestError(`A name is at most ${VAULT_ITEM_NAME_MAX} characters.`);
    if (!clean) await db.delete(t.vaultNames).where(eq(t.vaultNames.assetId, assetId)).run();
    else
      await db
        .insert(t.vaultNames)
        .values({ assetId, name: clean, at: this.now().toISOString() })
        .onConflictDoUpdate({
          target: t.vaultNames.assetId,
          set: { name: clean, at: this.now().toISOString() },
        })
        .run();
    await recordAudit(db, {
      actor,
      action: clean
        ? `Shared Vault: named a photo "${clean}"`
        : "Shared Vault: a photo has its readable name again",
      target: `vault-asset:${assetId}`,
    });
    return { id: assetId, ...(clean ? { name: clean } : {}) };
  }

  async setColor(folderId: string, color: string, actor: Actor) {
    if (!(VAULT_COLORS as readonly string[]).includes(color))
      throw new InvalidRequestError("Not one of Shared Vault's colours.");
    const row = await this.folderRow(folderId);
    await this.deps.handle.db
      .update(t.vaultFolders)
      .set({ color })
      .where(eq(t.vaultFolders.id, row.id))
      .run();
    await recordAudit(this.deps.handle.db, {
      actor,
      action: `Shared Vault: coloured "${row.name}" ${color}`,
      target: `vault-folder:${row.id}`,
    });
    return { id: row.id, color };
  }

  /**
   * A personal, single-use invite to one folder, working for VAULT_INVITE_DAYS. The token is in
   * the link only: Hearth keeps its hash. A new person is made for a new name; an existing one
   * gets a fresh invite (their older pending ones stop working). Only once outside access is set
   * up: the token is never kept, so an invite made earlier could never show its link.
   */
  async invite(
    input: { name?: string; personId?: string; folderId: string },
    actor: Actor,
  ): Promise<VaultInviteMade> {
    const db = this.deps.handle.db;
    const folder = await this.folderRow(input.folderId);
    if (folder.status === "done")
      throw new ConflictError(`"${folder.name}" is finished. Reopen it before inviting anyone.`);
    const base = await this.deps.inviteBase();
    if (!base)
      throw new ConflictError(
        "Set up outside access first (on the Folders tab), so the invite has a link they can open.",
      );
    const now = this.now();
    let person: typeof t.vaultPeople.$inferSelect | undefined;
    if (input.personId) {
      person = await db
        .select()
        .from(t.vaultPeople)
        .where(eq(t.vaultPeople.id, input.personId))
        .get();
      if (!person || person.status === "removed") throw new NotFoundError("No such person.");
    } else {
      const name = String(input.name ?? "")
        .trim()
        .replace(/\s+/g, " ");
      if (!name || name.length > VAULT_NAME_MAX)
        throw new InvalidRequestError(`A name is 1 to ${VAULT_NAME_MAX} characters.`);
      person = {
        id: randomUUID(),
        name,
        status: "invited",
        userId: null,
        quotaGb: VAULT_DEFAULT_QUOTA_GB,
        createdAt: now.toISOString(),
        removedAt: null,
      };
      await db.insert(t.vaultPeople).values(person).run();
    }
    // One working invite per person: older pending ones stop.
    await db
      .update(t.vaultInvites)
      .set({ cancelledAt: now.toISOString() })
      .where(
        and(
          eq(t.vaultInvites.personId, person.id),
          isNull(t.vaultInvites.usedAt),
          isNull(t.vaultInvites.cancelledAt),
        ),
      )
      .run();
    const token = randomBytes(32).toString("base64url");
    const row = {
      id: randomUUID(),
      personId: person.id,
      folderId: folder.id,
      tokenHash: hashToken(token),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + VAULT_INVITE_DAYS * 86_400_000).toISOString(),
      usedAt: null,
      cancelledAt: null,
    };
    await db.insert(t.vaultInvites).values(row).run();
    await recordAudit(db, {
      actor,
      action: `Shared Vault: invited ${person.name} to "${folder.name}"`,
      target: `vault-person:${person.id}`,
      detail: { inviteId: row.id, expiresAt: row.expiresAt },
    });
    const link = `${base.replace(/\/+$/, "")}/join/${token}`;
    return {
      invite: this.inviteOf(row, [folder]),
      person: this.personOf(person, [], [], [row]),
      link,
      message: vaultInviteMessage(await this.deps.ownerName(), folder.name, link),
    };
  }

  async cancelInvite(inviteId: string, actor: Actor) {
    const db = this.deps.handle.db;
    const row = await db.select().from(t.vaultInvites).where(eq(t.vaultInvites.id, inviteId)).get();
    if (!row) throw new NotFoundError("No such invite.");
    if (row.usedAt) throw new ConflictError("That invite was already used.");
    if (!row.cancelledAt)
      await db
        .update(t.vaultInvites)
        .set({ cancelledAt: this.now().toISOString() })
        .where(eq(t.vaultInvites.id, inviteId))
        .run();
    // A person who never joined and has no other invite goes with it.
    const person = await db
      .select()
      .from(t.vaultPeople)
      .where(eq(t.vaultPeople.id, row.personId))
      .get();
    if (person?.status === "invited") {
      const left = (
        await db.select().from(t.vaultInvites).where(eq(t.vaultInvites.personId, person.id)).all()
      ).filter((i) => !i.usedAt && !i.cancelledAt);
      if (!left.length)
        await db
          .update(t.vaultPeople)
          .set({ status: "removed", removedAt: this.now().toISOString() })
          .where(eq(t.vaultPeople.id, person.id))
          .run();
    }
    await recordAudit(db, {
      actor,
      action: `Shared Vault: cancelled ${person?.name ?? "someone"}'s invite`,
      target: `vault-person:${row.personId}`,
    });
    return { id: inviteId, status: "cancelled" as const };
  }

  /* ---------- Accepting an invite (the invite page and the app, from outside) ---------- */

  /** Invites being accepted right now: a second tap while the first is still going waits its turn. */
  private joining = new Set<string>();

  private async inviteByToken(token: string) {
    // Tokens are 32 random bytes (43 characters); anything else is not one, and is not looked up.
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
    const db = this.deps.handle.db;
    const row = await db
      .select()
      .from(t.vaultInvites)
      .where(eq(t.vaultInvites.tokenHash, hashToken(token)))
      .get();
    if (!row) return undefined;
    const person = await db
      .select()
      .from(t.vaultPeople)
      .where(eq(t.vaultPeople.id, row.personId))
      .get();
    const folder = await db
      .select()
      .from(t.vaultFolders)
      .where(eq(t.vaultFolders.id, row.folderId))
      .get();
    if (!person || !folder) return undefined;
    const status: VaultJoinInfo["status"] = row.usedAt
      ? "used"
      : row.cancelledAt || person.status === "removed"
        ? "cancelled"
        : Date.parse(row.expiresAt) <= this.now().getTime()
          ? "expired"
          : "ready";
    return { row, person, folder, status };
  }

  /** What the invite page shows for a link; undefined for a link that was never an invite. */
  async joinInfo(token: string): Promise<VaultJoinInfo | undefined> {
    const found = await this.inviteByToken(token);
    if (!found) return undefined;
    // Their first name ("Alex invited you"); Hearth's own words when the owner gave no name.
    const full = (await this.deps.ownerName()).trim();
    const owner = full === OWNER_FALLBACK ? full : full.split(/\s+/)[0] || OWNER_FALLBACK;
    return {
      status: found.status,
      owner,
      person: found.person.name,
      folder: found.folder.name,
    };
  }

  /**
   * Accept an invite, once: the person's Immich account and their app's key (vault/join.ts). The
   * link stops working when this succeeds; when it fails part way, it still works, and a second
   * try picks up the account already made.
   */
  async redeem(token: string): Promise<VaultJoined> {
    const r = await this.accept(token, "android");
    return {
      server: r.server,
      apiKey: r.out.apiKey,
      appKey: r.appKey!,
      userId: r.out.userId,
      name: r.person.name,
      folder: { albumId: r.folder.albumId, name: r.folder.name },
    };
  }

  /**
   * Accept an invite on an iPhone: their Immich account, and the sign-in the invite page shows
   * them once for the Immich app. Hearth keeps its own limited key to add their photos to the
   * folder (syncIphones); the password is never kept.
   */
  async redeemIphone(token: string): Promise<VaultIphoneJoined> {
    if (!this.deps.secrets)
      throw new VaultJoinRefused("This Hearth can't set up iPhones yet.", 409);
    const r = await this.accept(token, "iphone");
    return {
      server: r.server,
      email: r.out.email,
      password: r.out.password!,
      name: r.person.name,
      folder: { albumId: r.folder.albumId, name: r.folder.name },
    };
  }

  private async accept(token: string, device: "android" | "iphone") {
    const found = await this.inviteByToken(token);
    if (!found) throw new VaultJoinRefused("That invite link isn't one Hearth made.", 404);
    const { row, person, folder, status } = found;
    if (status !== "ready")
      throw new VaultJoinRefused(
        status === "used"
          ? "This invite was already used. Ask for a new one."
          : status === "expired"
            ? "This invite has expired. Ask for a new one."
            : "This invite was cancelled.",
        409,
      );
    const server = (await this.deps.photosBase())?.replace(/\/+$/, "");
    if (!server)
      throw new VaultJoinRefused(
        "Outside access to the photos isn't set up yet. Try again later.",
        409,
      );
    if (this.joining.has(row.id))
      throw new VaultJoinRefused("Already joining. Wait a moment.", 409);
    this.joining.add(row.id);
    try {
      // Read again now that this join holds the invite: one that finished meanwhile is used.
      if ((await this.inviteByToken(token))?.status !== "ready")
        throw new VaultJoinRefused("This invite was already used. Ask for a new one.", 409);
      const db = this.deps.handle.db;
      const svc = await this.immich();
      if (!svc) throw new ConflictError("This Hearth's photo library isn't ready.");
      const out = await this.deps.immichWith(
        svc.id,
        `let ${person.name} join "${folder.name}" (an invite the owner made)`,
        (fetchImpl, base, key) =>
          joinInImmich(
            { fetchImpl, base, key, service: svc },
            {
              ...(person.userId ? { userId: person.userId } : {}),
              name: person.name,
              personId: person.id,
              quotaGb: person.quotaGb,
              albumId: folder.albumId,
              device,
            },
          ),
        "change",
      );
      const now = this.now().toISOString();
      await db
        .update(t.vaultPeople)
        .set({ userId: out.userId, status: "active" })
        .where(eq(t.vaultPeople.id, person.id))
        .run();
      let appKey: string | undefined;
      if (device === "android") {
        // The app's own key for the invite page's folder routes; only its hash is kept.
        appKey = randomBytes(32).toString("base64url");
        // A rejoin (a new or lost phone): the older app key stops working, as its Immich key did.
        await db.delete(t.vaultAppKeys).where(eq(t.vaultAppKeys.personId, person.id)).run();
        await db
          .insert(t.vaultAppKeys)
          .values({ keyHash: hashToken(appKey), personId: person.id, createdAt: now })
          .run();
      } else {
        // Hearth's key for their iPhone photos, in the secret store; a second iPhone join
        // replaces the first (the newest folder is where their photos go).
        const secretId = await this.deps.secrets!.keep(
          `Shared Vault: ${person.name}'s iPhone sharing`,
          out.apiKey,
        );
        const before = await db
          .select()
          .from(t.vaultIphones)
          .where(eq(t.vaultIphones.personId, person.id))
          .get();
        if (before) await this.deps.secrets!.drop(before.secretId).catch(() => undefined);
        await db
          .insert(t.vaultIphones)
          .values({
            personId: person.id,
            userId: out.userId,
            secretId,
            albumId: folder.albumId,
            createdAt: now,
          })
          .onConflictDoUpdate({
            target: t.vaultIphones.personId,
            set: { userId: out.userId, secretId, albumId: folder.albumId, problem: null },
          })
          .run();
      }
      await db
        .update(t.vaultInvites)
        .set({ usedAt: now })
        .where(eq(t.vaultInvites.id, row.id))
        .run();
      await recordAudit(db, {
        actor: "you",
        action: `Shared Vault: ${person.name} joined "${folder.name}"${device === "iphone" ? " on an iPhone" : ""}${out.created ? " (Immich account made)" : ""}`,
        target: `vault-person:${person.id}`,
        detail: { inviteId: row.id, userId: out.userId },
      });
      return { server, out, appKey, person, folder };
    } catch (error) {
      // A half-made account is kept, so the next try reuses it instead of making another.
      const made = (error as { userId?: string }).userId;
      if (made && !person.userId)
        await this.deps.handle.db
          .update(t.vaultPeople)
          .set({ userId: made })
          .where(eq(t.vaultPeople.id, person.id))
          .run();
      throw error;
    } finally {
      this.joining.delete(row.id);
    }
  }

  /* ---------- iPhones: their Hearth Shared album, into their folder ---------- */

  /**
   * For each person who joined on an iPhone: what the Immich app copied from the phone's Hearth
   * Shared album (album sync) is added to their folder, once each. Only that album is read, so a
   * camera roll backed up by mistake is never shared. Removing a photo on the phone doesn't reach
   * the server (Immich's album sync doesn't carry deletions); they delete it in the Immich app.
   */
  async syncIphones(): Promise<{ sent: number }> {
    const secrets = this.deps.secrets;
    if (!secrets) return { sent: 0 };
    const db = this.deps.handle.db;
    const rows = await db.select().from(t.vaultIphones).all();
    if (!rows.length) return { sent: 0 };
    let sent = 0;
    for (const row of rows) {
      const person = await db
        .select()
        .from(t.vaultPeople)
        .where(eq(t.vaultPeople.id, row.personId))
        .get();
      // Removed by the owner: Hearth's key for them goes too.
      if (!person || person.status === "removed") {
        await secrets.drop(row.secretId).catch(() => undefined);
        await db.delete(t.vaultIphones).where(eq(t.vaultIphones.personId, row.personId)).run();
        continue;
      }
      let problem: string | null = null;
      try {
        const key = await secrets.use(
          row.secretId,
          `add ${person.name}'s iPhone photos to their folder`,
        );
        sent += await this.withImmich(
          `add ${person.name}'s iPhone photos to their folder`,
          (c) => this.sendIphone({ ...c, key }, row),
          "change",
        );
      } catch (error) {
        problem =
          error instanceof VaultJoinRefused
            ? error.message
            : "Hearth couldn't reach their photos just now.";
      }
      await db
        .update(t.vaultIphones)
        .set({ lastSyncAt: this.now().toISOString(), problem })
        .where(eq(t.vaultIphones.personId, row.personId))
        .run();
    }
    return { sent };
  }

  /** One iPhone, with Hearth's key for that person (c.key): returns how many were added. */
  private async sendIphone(c: VaultCtx, row: typeof t.vaultIphones.$inferSelect) {
    const db = this.deps.handle.db;
    const albums = await immichCall<{ id: string; albumName?: string; ownerId?: string }[]>(
      c.fetchImpl,
      c.base,
      c.key,
      "GET",
      "/albums",
    );
    if (!albums.ok) throw new Error(`Immich answered ${albums.status} for their albums.`);
    const phone = (albums.data ?? []).find(
      (a) =>
        a.ownerId === row.userId &&
        a.albumName?.trim().toLowerCase() === VAULT_IPHONE_ALBUM.toLowerCase(),
    );
    if (!phone)
      throw new VaultJoinRefused(
        `Nothing from their iPhone yet: Immich has no ${VAULT_IPHONE_ALBUM} album of theirs (Sync albums may be off).`,
        404,
      );
    const ids: string[] = [];
    for (let page = 1; page <= 20; page++) {
      const r = await immichCall<{
        assets?: {
          items?: { id: string; ownerId?: string; isTrashed?: boolean }[];
          nextPage?: string | null;
        };
      }>(c.fetchImpl, c.base, c.key, "POST", "/search/metadata", {
        albumIds: [phone.id],
        size: 250,
        page,
      });
      if (!r.ok) throw new Error(`Immich answered ${r.status} for their photos.`);
      for (const a of r.data?.assets?.items ?? [])
        if (a.ownerId === row.userId && !a.isTrashed && IMMICH_ASSET.test(a.id)) ids.push(a.id);
      if (!r.data?.assets?.nextPage) break;
    }
    const done = new Set(
      (
        await db
          .select()
          .from(t.vaultIphoneSent)
          .where(eq(t.vaultIphoneSent.personId, row.personId))
          .all()
      ).map((x) => x.assetId),
    );
    // Never one the owner removed (Free up space): that stays one way, as on Android.
    const removed = new Set(
      (
        await db.select().from(t.vaultRemoved).where(eq(t.vaultRemoved.ownerId, row.userId)).all()
      ).map((x) => x.assetId),
    );
    const fresh = ids.filter((id) => !done.has(id) && !removed.has(id));
    if (!fresh.length) return 0;
    const add = await immichCall<{ id: string; success?: boolean; error?: string }[]>(
      c.fetchImpl,
      c.base,
      c.key,
      "PUT",
      `/albums/${row.albumId}/assets`,
      { ids: fresh },
    );
    if (!add.ok) throw new Error(`Immich answered ${add.status} adding to the folder.`);
    const now = this.now().toISOString();
    const ok = (add.data ?? [])
      .filter((x) => x.success || x.error === "duplicate")
      .map((x) => x.id);
    for (const assetId of ok)
      await db
        .insert(t.vaultIphoneSent)
        .values({ assetId, personId: row.personId, albumId: row.albumId, sentAt: now })
        .onConflictDoNothing()
        .run();
    return ok.length;
  }

  /* ---------- Hearth Camera's folder routes (the invite page, with the app's key) ---------- */

  /** The person an app key belongs to, while they are still in the vault. */
  async appPerson(appKey: string | undefined) {
    if (!appKey || !/^[A-Za-z0-9_-]{43}$/.test(appKey)) return undefined;
    const db = this.deps.handle.db;
    const key = await db
      .select()
      .from(t.vaultAppKeys)
      .where(eq(t.vaultAppKeys.keyHash, hashToken(appKey)))
      .get();
    if (!key) return undefined;
    const person = await db
      .select()
      .from(t.vaultPeople)
      .where(eq(t.vaultPeople.id, key.personId))
      .get();
    return person?.status === "active" && person.userId
      ? { id: person.id, name: person.name, userId: person.userId }
      : undefined;
  }

  private async vaultFolderRows(serviceId: string) {
    return this.deps.handle.db
      .select()
      .from(t.vaultFolders)
      .where(eq(t.vaultFolders.serviceId, serviceId))
      .all();
  }

  /** The folders a person is in, as their app shows them. */
  async appFolders(person: AppPerson): Promise<VaultAppFolder[]> {
    return this.withImmich(`list ${person.name}'s folders for Hearth Camera`, async (c) => {
      const out: VaultAppFolder[] = [];
      for (const f of await this.vaultFolderRows(c.service.id)) {
        const album = await vaultAlbum(c, f.albumId);
        if (!album || !memberIds(album).has(person.userId)) continue;
        out.push(appFolder(f, person));
      }
      return out;
    });
  }

  /**
   * Hearth Camera's +: a new folder, shared with the same people as the folder the person was in
   * (they change that with "Who can see this"). Asking again for a name they already have gives
   * that folder back. The owner allowed this by inviting the person (the spec: anyone in the vault
   * may start an event folder); it is capped per day and written to the audit log.
   */
  async appMakeFolder(person: AppPerson, rawName: unknown, from: unknown): Promise<VaultAppFolder> {
    const name = vaultCleanName(rawName);
    if (!name || name.length > VAULT_NAME_MAX)
      throw new VaultJoinRefused(`A folder name is 1 to ${VAULT_NAME_MAX} characters.`, 400);
    const fromId = String(from ?? "").toLowerCase();
    // One at a time per person, so two quick taps can't pass the day's cap or make a name twice.
    if (this.making.has(person.userId))
      throw new VaultJoinRefused("Still making the last folder. Try again in a moment.", 429);
    this.making.add(person.userId);
    try {
      return await this.makeFolder(person, name, fromId);
    } finally {
      this.making.delete(person.userId);
    }
  }

  private making = new Set<string>();

  private async makeFolder(person: AppPerson, name: string, fromId: string) {
    return this.withImmich(
      `make the folder "${name}" from ${person.name}'s Hearth Camera`,
      async (c) => {
        const db = this.deps.handle.db;
        const rows = await this.vaultFolderRows(c.service.id);
        const same = rows.find((f) => f.name.toLowerCase() === name.toLowerCase());
        if (same) {
          const album = await vaultAlbum(c, same.albumId);
          if (album && memberIds(album).has(person.userId)) return appFolder(same, person);
          throw new VaultJoinRefused(
            `There is already a folder called "${name}". Choose another name.`,
            409,
          );
        }
        const source = rows.find((f) => f.albumId === fromId);
        const sourceAlbum = source ? await vaultAlbum(c, source.albumId) : undefined;
        if (!sourceAlbum || !memberIds(sourceAlbum).has(person.userId))
          throw new VaultJoinRefused("Start from a folder you're in.", 403);
        const since = this.now().getTime() - 24 * 3_600_000;
        const today = rows.filter(
          (f) => f.createdBy === person.userId && Date.parse(f.createdAt) > since,
        ).length;
        if (today >= VAULT_APP_FOLDERS_PER_DAY)
          throw new VaultJoinRefused(
            `That's ${VAULT_APP_FOLDERS_PER_DAY} new folders today. Try again tomorrow.`,
            429,
          );
        const members = [...memberIds(sourceAlbum)];
        const made = await makeVaultAlbum(c, name, members);
        if (!made.ok) throw new Error(made.result);
        // Event folders are coloured: the next colour round the wheel.
        const colors = VAULT_COLORS.filter((x) => x !== "plain");
        const row = {
          id: randomUUID(),
          serviceId: c.service.id,
          albumId: made.album.id,
          name,
          color: colors[rows.length % colors.length]!,
          status: "active" as const,
          isDefault: false,
          createdAt: this.now().toISOString(),
          createdBy: person.userId,
        };
        await db.insert(t.vaultFolders).values(row).run();
        await recordAudit(db, {
          actor: "you",
          action: `Shared Vault: ${person.name} made the folder "${name}" from Hearth Camera, shared with ${members.length} ${members.length === 1 ? "person" : "people"}`,
          target: `vault-folder:${row.id}`,
          detail: { albumId: row.albumId, from: source!.albumId },
        });
        return appFolder({ ...row, doneAt: null }, person);
      },
      "change",
    );
  }

  /** A folder the person made, and the people they could add: those who share a folder with them. */
  private async ownFolder(c: VaultCtx, person: AppPerson, albumId: string) {
    const rows = await this.vaultFolderRows(c.service.id);
    const folder = rows.find((f) => f.albumId === albumId.toLowerCase());
    if (!folder || folder.createdBy !== person.userId)
      throw new VaultJoinRefused("Only the person who made a folder chooses who sees it.", 403);
    const album = await vaultAlbum(c, folder.albumId);
    if (!album) throw new VaultJoinRefused("That folder is gone.", 404);
    const known = new Set<string>();
    for (const f of rows) {
      const a = f.albumId === album.id ? album : await vaultAlbum(c, f.albumId);
      if (a && memberIds(a).has(person.userId)) for (const id of memberIds(a)) known.add(id);
    }
    const people = (await this.deps.handle.db.select().from(t.vaultPeople).all()).filter(
      (p) => p.status === "active" && p.userId,
    );
    const named = (id: string): VaultAppPerson | undefined => {
      const p = people.find((x) => x.userId === id);
      return p ? { userId: id, name: p.name } : undefined;
    };
    // Someone in it who isn't in Shared Vault (the owner added them in Immich): never the camera's
    // to take out.
    const fixed = [...memberIds(album)].filter((id) => id !== person.userId && !named(id));
    return { folder, album, known, named, fixed };
  }

  async appPeople(person: AppPerson, albumId: string): Promise<VaultAppPeople> {
    return this.withImmich(`show who sees one of ${person.name}'s folders`, async (c) => {
      const { album, known, named, fixed } = await this.ownFolder(c, person, albumId);
      const inIt = memberIds(album);
      const byName = (a: VaultAppPerson, b: VaultAppPerson) => a.name.localeCompare(b.name);
      const list = (ids: Iterable<string>) =>
        [...ids]
          .filter((id) => id !== person.userId)
          .map(named)
          .filter((x): x is VaultAppPerson => Boolean(x))
          .sort(byName);
      return {
        members: list(inIt),
        others: list([...known].filter((id) => !inIt.has(id))),
        fixed: fixed
          .map((id) => ({
            userId: id,
            name: album.albumUsers?.find((u) => u.user?.id === id)?.user?.name || "Someone",
          }))
          .sort(byName),
      };
    });
  }

  /** "Who can see this": the person always stays in; others only from people they share with. */
  async appSetPeople(person: AppPerson, albumId: string, want: unknown): Promise<VaultAppPeople> {
    const asked = Array.isArray(want) ? want.map((x) => String(x).toLowerCase()) : [];
    const result = await this.withImmich(
      `change who sees one of ${person.name}'s folders`,
      async (c) => {
        const { folder, album, known, named, fixed } = await this.ownFolder(c, person, albumId);
        // Only people in Shared Vault are chosen here; anyone else in it stays as they are.
        const choosing = asked.filter((id) => !fixed.includes(id));
        if (choosing.some((id) => !known.has(id) || !named(id)))
          throw new VaultJoinRefused("Some of those people aren't in your folders.", 400);
        const target = new Set([...choosing, person.userId, ...fixed]);
        const now = memberIds(album);
        const add = [...target].filter((id) => !now.has(id));
        const remove = [...now].filter((id) => !target.has(id));
        const back = await setVaultAlbumPeople(c, album.id, add, remove);
        const ok =
          back && [...target].every((id) => back.has(id)) && remove.every((id) => !back.has(id));
        if (!ok)
          throw new Error("Immich answered, but the folder's people do not read back that way.");
        await recordAudit(this.deps.handle.db, {
          actor: "you",
          action: `Shared Vault: ${person.name} changed who sees "${folder.name}" from Hearth Camera`,
          target: `vault-folder:${folder.id}`,
          detail: { added: add, removed: remove },
        });
        return folder.albumId;
      },
      "change",
    );
    return this.appPeople(person, result);
  }
}

type AppPerson = { id: string; name: string; userId: string };

function appFolder(f: typeof t.vaultFolders.$inferSelect, person: AppPerson): VaultAppFolder {
  return {
    albumId: f.albumId,
    name: f.name,
    color: (VAULT_COLORS as readonly string[]).includes(f.color)
      ? (f.color as VaultColor)
      : "plain",
    done: f.status === "done",
    isDefault: f.isDefault,
    mine: f.createdBy === person.userId,
  };
}

/** The folder name on disk (the same rule as the phone's folder: safe on every drive). */
function PhoneFolder(name: string): string {
  return (
    vaultCleanName(name)
      .replace(/[\\/:*?"<>|]/g, " ")
      .replace(/\s+/g, " ")
      .replace(/^[. ]+|[. ]+$/g, "")
      .slice(0, 60) || "Shared"
  );
}

/** A path on this machine as a container sees it, through its folders (longest match). */
export function containerPathOf(
  hostPath: string,
  mounts: readonly { source: string; destination: string }[],
): string | undefined {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const h = norm(hostPath);
  const m = mounts
    .filter((x) => {
      const src = norm(x.source);
      return h === src || h.startsWith(`${src}/`);
    })
    .sort((a, b) => norm(b.source).length - norm(a.source).length)[0];
  if (!m) return undefined;
  const rest = h.slice(norm(m.source).length);
  return `${norm(m.destination)}${rest}` || "/";
}
