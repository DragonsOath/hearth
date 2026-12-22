import { extensionOf, previewPath } from "@dragon-control/core";
import type { Fetch } from "./http";
import { placeholderArt } from "./fake-jellyfin";

/**
 * A stand-in Immich v3 (port 2283) for tests and safe previews (DC_FAKE_APPS=1, never in a real
 * install): photos and videos, storage, two people, queues with one busy and one with failures,
 * and the calls the panel's controls make.
 */

export interface FakeImmich {
  fetch: Fetch;
  reset(): void;
  /** Which Immich it acts as ("4.0.1": resumable uploads for long videos). */
  setVersion(v: string): void;
  /** Adds albums named Album 1 to Album n, two photos each, the last one newest. */
  seedAlbums(n: number): void;
  /**
   * Shared Vault's sample: a shared album "Beach weekend" (Sam added 12 photos and 2 videos two
   * hours ago), with Sam and Jordan in it. Returns the album's id.
   */
  seedVault(now?: Date, name?: string): string;
  /** A key a joined person's app got: whose it is and what it may do (undefined: none). */
  appKey(
    secret: string,
  ): { userId: string; permissions: string[]; id: string; name?: string } | undefined;
  /** Who is in an album, by Immich user id. */
  albumMembers(albumId: string): string[];
  /** The photos in an album. */
  albumIds(albumId: string): string[];
  /** Sign-ins still open (Hearth ends its own after making a key). */
  openSessions(): number;
}

/** The stand-in's other people (Shared Vault): Sam and Jordan, as Immich users. */
export const FAKE_SAM = "11111111-0000-4000-8000-000000000002";
export const FAKE_JORDAN = "11111111-0000-4000-8000-000000000003";

const QUEUES = () => [
  {
    name: "thumbnailGeneration",
    isPaused: false,
    statistics: { active: 2, completed: 0, failed: 0, delayed: 0, waiting: 120, paused: 0 },
  },
  {
    name: "faceDetection",
    isPaused: false,
    statistics: { active: 0, completed: 0, failed: 7, delayed: 0, waiting: 0, paused: 0 },
  },
  {
    name: "smartSearch",
    isPaused: false,
    statistics: { active: 0, completed: 0, failed: 0, delayed: 0, waiting: 0, paused: 0 },
  },
  {
    name: "storageTemplateMigration",
    isPaused: false,
    statistics: { active: 0, completed: 0, failed: 0, delayed: 0, waiting: 0, paused: 0 },
  },
];

/** The stand-in's one person (an administrator) and Immich's default storage template (off). */
const OWNER = "11111111-0000-4000-8000-000000000001";
const STORAGE = () => ({
  enabled: false,
  hashVerificationEnabled: true,
  template: "{{y}}/{{y}}-{{MM}}-{{dd}}/{{filename}}",
});
/** Where Immich keeps a fresh upload: upload/<user>/<two folders>/<asset id>.<ext>. */
const uploadPath = (a: { id: string; originalFileName: string }) =>
  `/data/upload/${OWNER}/${a.id.slice(0, 2)}/${a.id.slice(2, 4)}/${a.id}.${extensionOf(a.originalFileName)}`;

/** Its photos: 90 on the timeline, newest first, plus one archived and one locked (never shown). */
const TINTS: [number, number, number][] = [
  [220, 120, 40],
  [60, 140, 230],
  [70, 200, 120],
  [200, 80, 160],
  [230, 200, 60],
  [120, 90, 230],
];
export const FAKE_PHOTOS = Array.from({ length: 90 }, (_, i) => ({
  id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  originalFileName: `IMG_${String(4100 - i).padStart(4, "0")}.${i < 10 ? "jpg" : ["jpg", "heic", "png", "jpg", "jpeg"][i % 5]}`,
  fileCreatedAt: new Date(Date.UTC(2026, 9, 30, 18) - i * 5 * 3_600_000).toISOString(),
  isFavorite: i === 2,
  visibility: "timeline",
}));
const HIDDEN = [
  {
    id: "00000000-0000-4000-8000-0000000000aa",
    originalFileName: "archived.jpg",
    visibility: "archive",
  },
  {
    id: "00000000-0000-4000-8000-0000000000bb",
    originalFileName: "locked.jpg",
    visibility: "locked",
  },
];
const thumbs = new Map<string, Buffer>();
/**
 * A photo's stand-in picture: a glow placed off center, so a flip or a turn visibly moves it (as
 * Immich's edited thumbnail would show the edit).
 */
const thumbOf = (id: string, edits: unknown[] = []) => {
  const n = Number(id.slice(-4)) || 0;
  let cx = 0.3 + ((n * 37) % 40) / 100;
  let cy = 0.35 + ((n * 53) % 30) / 100;
  for (const e of edits as { action: string; parameters: { axis?: string; angle?: number } }[]) {
    if (e.action === "mirror" && e.parameters.axis === "horizontal") cx = 1 - cx;
    if (e.action === "mirror" && e.parameters.axis === "vertical") cy = 1 - cy;
    if (e.action === "rotate")
      for (let q = 0; q < (e.parameters.angle ?? 0) / 90; q++) [cx, cy] = [1 - cy, cx];
  }
  const k = `${id}:${cx.toFixed(3)}:${cy.toFixed(3)}`;
  let t = thumbs.get(k);
  if (!t) {
    t = placeholderArt(48, 48, cx, cy, TINTS[n % TINTS.length]);
    thumbs.set(k, t);
  }
  return t;
};

export function fakeImmich(): FakeImmich {
  let queues = QUEUES();
  const jobs: string[] = [];
  let links: { id: string; key: string; assets: { id: string }[] }[] = [];
  // Albums (photo ids in each) and Immich 2.5's edits (mirror and rotate), per photo.
  let albums: {
    id: string;
    albumName: string;
    ids: Set<string>;
    updatedAt: string;
    users?: Map<string, string>;
    thumb?: string;
  }[] = [];
  // Shared Vault: Immich's people, and who added which photo when (and which are videos).
  const PEOPLE = () => [
    {
      id: OWNER,
      name: "Alex",
      email: "alex@example.com",
      quotaSizeInBytes: null,
      quotaUsageInBytes: 700 * 1024 ** 3,
    },
    {
      id: FAKE_SAM,
      name: "Sam",
      email: "sam@example.com",
      quotaSizeInBytes: 50 * 1024 ** 3,
      quotaUsageInBytes: 3 * 1024 ** 3,
    },
    {
      id: FAKE_JORDAN,
      name: "Jordan",
      email: "jordan@example.com",
      quotaSizeInBytes: 50 * 1024 ** 3,
      quotaUsageInBytes: 1024 ** 3,
    },
  ];
  let people: {
    id: string;
    name: string;
    email: string;
    quotaSizeInBytes: number | null;
    quotaUsageInBytes: number;
  }[] = PEOPLE();
  let added = new Map<string, { ownerId: string; createdAt: string; video?: boolean }>();
  // People Hearth made accounts for: their passwords, sign-ins, and their apps' keys.
  const passwords = new Map<string, string>();
  const sessions = new Map<string, string>();
  const appKeys = new Map<
    string,
    { userId: string; permissions: string[]; id: string; name?: string }
  >();
  let sessionSeq = 0;
  let trashed = new Set<string>();
  /** Immich's version: 4.0 and later take long videos in pieces (resumable uploads). */
  let version: number[] = [3, 2, 4];
  /** A file's size: photos 2 to 6 MB, videos 80 to 300 MB, the same every time. */
  const sizeOf = (id: string) => {
    const n = Number(id.slice(-4)) || 1;
    return added.get(id)?.video
      ? (80 + ((n * 37) % 220)) * 1024 ** 2
      : (2 + ((n * 13) % 5)) * 1024 ** 2;
  };
  // Files and folders: the storage template, where each file is, and the job's remaining polls.
  let storage = STORAGE();
  let paths = new Map<string, string>();
  let migrating = 0;
  let edits = new Map<string, unknown[]>();
  let albumSeq = 0;
  let stamps = new Map<string, string>();
  const reply = (status: number, data: unknown) => ({
    ok: status < 400,
    status,
    json: async () => data,
  });
  const albumOf = (a: (typeof albums)[number]) => {
    const firstAdded = [...a.ids].sort(
      (x, y) =>
        Date.parse(added.get(y)?.createdAt ?? "") - Date.parse(added.get(x)?.createdAt ?? ""),
    )[0];
    return {
      id: a.id,
      albumName: a.albumName,
      assetCount: a.ids.size,
      updatedAt: a.updatedAt,
      ownerId: OWNER,
      owner: { id: OWNER, name: "Alex" },
      albumThumbnailAssetId: a.thumb ?? [...a.ids][0] ?? null,
      lastModifiedAssetTimestamp: firstAdded ? (added.get(firstAdded)?.createdAt ?? null) : null,
      albumUsers: [...(a.users ?? new Map<string, string>())].map(([id, role]) => ({
        role,
        user: people.find((x) => x.id === id) ?? { id, name: "Someone" },
      })),
    };
  };
  const fetchImpl: Fetch = async (url, init) => {
    const u = new URL(url);
    const p = u.pathname.replace(/^\/api/, "");
    const method = init.method ?? "GET";
    const headers = (init.headers ?? {}) as Record<string, string>;
    // Shared Vault's join: Hearth signs in as the new person once, makes their app's key, and
    // signs out. Those calls carry the person's sign-in token, not an API key.
    if (p === "/auth/login" && method === "POST") {
      const b = JSON.parse(String(init.body ?? "{}")) as { email?: string; password?: string };
      const user = people.find((x) => x.email === b.email);
      if (!user || passwords.get(user.id) !== b.password)
        return reply(401, { message: "Incorrect email or password" });
      const token = `session-${user.id}-${++sessionSeq}`;
      sessions.set(token, user.id);
      return reply(201, { accessToken: token, userId: user.id, name: user.name });
    }
    const bearer = /^Bearer (.+)$/.exec(headers.Authorization ?? "")?.[1];
    if (bearer) {
      const userId = sessions.get(bearer);
      if (!userId) return reply(401, { message: "Invalid user token" });
      if (p === "/auth/logout" && method === "POST") {
        sessions.delete(bearer);
        return reply(200, { successful: true });
      }
      if (p === "/api-keys" && method === "POST") {
        const b = JSON.parse(String(init.body ?? "{}")) as {
          name?: string;
          permissions?: string[];
        };
        const secret = `e2e-app-${userId}-${++sessionSeq}`;
        appKeys.set(secret, {
          userId,
          permissions: b.permissions ?? [],
          id: `key-${sessionSeq}`,
          ...(b.name ? { name: b.name } : {}),
        });
        return reply(201, {
          secret,
          apiKey: { id: `key-${sessionSeq}`, name: b.name, permissions: b.permissions },
        });
      }
      if (p === "/api-keys" && method === "GET")
        return reply(
          200,
          [...appKeys.values()]
            .filter((k) => k.userId === userId)
            .map((k) => ({ id: k.id, name: k.name, permissions: k.permissions })),
        );
      const keyOne = /^\/api-keys\/([^/]+)$/.exec(p);
      if (keyOne && method === "DELETE") {
        for (const [secret, k] of appKeys)
          if (k.id === keyOne[1] && k.userId === userId) {
            appKeys.delete(secret);
            return reply(204, null);
          }
        return reply(400, { message: "Not found" });
      }
      return reply(404, {});
    }
    const key = headers["x-api-key"] ?? "";
    if (!key.startsWith("e2e-")) return reply(401, { message: "Invalid API key" });
    const body = init.body
      ? (JSON.parse(String(init.body)) as { isPaused?: boolean; command?: string; name?: string })
      : {};
    if (p === "/server/about") return reply(200, { version: `v${version.join(".")}` });
    if (p === "/server/version")
      return reply(200, {
        major: version[0],
        minor: version[1],
        patch: version[2],
        ...(version[0]! >= 4 ? { featureLevel: 5 } : {}),
      });
    if (p === "/server/statistics")
      return reply(200, {
        photos: 48210,
        videos: 1904,
        usage: 812 * 1024 ** 3,
        usageByUser: [
          {
            userName: "Alex",
            photos: 40000,
            videos: 1500,
            usage: 700 * 1024 ** 3,
            quotaSizeInBytes: null,
          },
          {
            userName: "Sam",
            photos: 8210,
            videos: 404,
            usage: 112 * 1024 ** 3,
            quotaSizeInBytes: 200 * 1024 ** 3,
          },
        ],
      });
    if (p === "/server/storage")
      return reply(200, {
        diskSize: "3.6 TiB",
        diskUse: "1.9 TiB",
        diskAvailable: "1.7 TiB",
        diskUsagePercentage: 52.4,
        diskSizeRaw: 3.6 * 1024 ** 4,
        diskUseRaw: 1.9 * 1024 ** 4,
      });
    if (p === "/queues" && method === "GET") {
      // The storage template job shows as busy for a couple of reads, then done.
      const busy = migrating > 0;
      if (busy) migrating -= 1;
      return reply(
        200,
        queues.map((x) =>
          x.name === "storageTemplateMigration"
            ? { ...x, statistics: { ...x.statistics, active: busy ? 1 : 0 } }
            : x,
        ),
      );
    }
    const q = /^\/queues\/(\w+)$/.exec(p);
    if (q && method === "PUT") {
      queues = queues.map((x) =>
        x.name === q[1] ? { ...x, isPaused: Boolean(body.isPaused) } : x,
      );
      return reply(
        200,
        queues.find((x) => x.name === q[1]),
      );
    }
    const legacy = /^\/jobs\/(\w+)$/.exec(p);
    if (legacy && method === "PUT" && legacy[1] === "storageTemplateMigration") {
      // Immich moves and renames every file in the library to match (external ones stay).
      if (storage.enabled)
        for (const a of FAKE_PHOTOS) {
          const album = albums.find((x) => x.ids.has(a.id))?.albumName;
          paths.set(
            a.id,
            `/data/${previewPath(storage.template, {
              name: a.originalFileName,
              takenAt: a.fileCreatedAt,
              owner: "admin",
              ...(album ? { album } : {}),
            })}`,
          );
        }
      migrating = 2;
      return reply(200, { queueStatus: { isActive: true }, jobCounts: { active: 1 } });
    }
    if (legacy && method === "PUT") {
      if (body.command === "clear-failed")
        queues = queues.map((x) =>
          x.name === legacy[1] ? { ...x, statistics: { ...x.statistics, failed: 0 } } : x,
        );
      return reply(200, {});
    }
    if (p === "/search/metadata" && method === "POST") {
      const want = body as {
        size?: number;
        page?: number;
        visibility?: string;
        type?: string;
        albumIds?: string[];
      };
      const inAlbum = want.albumIds?.length
        ? albums.find((a) => a.id === want.albumIds![0])?.ids
        : undefined;
      const all = [...FAKE_PHOTOS, ...HIDDEN].filter(
        (a) =>
          (!want.visibility || a.visibility === want.visibility) &&
          (!want.albumIds?.length || Boolean(inAlbum?.has(a.id))) &&
          (!want.type || (want.type === "VIDEO") === Boolean(added.get(a.id)?.video)) &&
          !trashed.has(a.id),
      );
      const size = want.size ?? 250;
      const page = want.page ?? 1;
      // Immich changes a photo's updatedAt when it is edited (Hearth uses it to show the new look).
      const items = all.slice((page - 1) * size, page * size).map((a) => ({
        ...a,
        updatedAt: stamps.get(a.id) ?? "2026-01-01T00:00:00.000Z",
        ownerId: added.get(a.id)?.ownerId ?? OWNER,
        type: added.get(a.id)?.video ? "VIDEO" : "IMAGE",
        createdAt: added.get(a.id)?.createdAt ?? "2026-01-01T00:00:00.000Z",
        checksum: Buffer.from(`sum-${a.id}`).toString("base64"),
        ...((want as { withExif?: boolean }).withExif
          ? {
              exifInfo: {
                fileSizeInByte: sizeOf(a.id),
                // Camera photos have camera details (PNGs here stand in for screenshots).
                ...(/\.png$/i.test(a.originalFileName ?? "")
                  ? {}
                  : { make: "Google", model: "Pixel 9" }),
                ...(Number(a.id.slice(-2)) % 3 === 0 ? { city: "Lakeside" } : {}),
              },
            }
          : {}),
        isExternal: false,
        libraryId: null,
        originalPath: paths.get(a.id) ?? uploadPath(a),
      }));
      const more = page * size < all.length;
      return reply(200, {
        assets: {
          total: all.length,
          count: items.length,
          items,
          nextPage: more ? String(page + 1) : null,
        },
      });
    }
    if (p === "/search/statistics" && method === "POST") {
      const want = body as { type?: string; albumIds?: string[] };
      const inAlbum = albums.find((a) => a.id === want.albumIds?.[0])?.ids ?? new Set<string>();
      // Like Immich: search leaves out what is in the trash.
      const total = [...inAlbum].filter(
        (id) =>
          !trashed.has(id) &&
          (!want.type || (want.type === "VIDEO") === Boolean(added.get(id)?.video)),
      ).length;
      return reply(200, { total });
    }
    if (p === "/admin/users" && method === "GET") return reply(200, people);
    if (p === "/assets" && method === "DELETE") {
      for (const id of (body as { ids?: string[] }).ids ?? []) {
        // Like Immich: a trashed asset stays in its albums (their assetCount still counts it, 12-21)
        // until the trash is emptied; search and the album's own page leave it out.
        trashed.add(id);
      }
      return reply(204, null);
    }
    if (p === "/duplicates" && method === "GET") {
      // Sam's first two photos are the same picture (sent twice).
      const pair = [FAKE_PHOTOS[60]!.id, FAKE_PHOTOS[61]!.id].filter((id) => !trashed.has(id));
      return reply(
        200,
        pair.length > 1 ? [{ duplicateId: "dup-1", assets: pair.map((id) => ({ id })) }] : [],
      );
    }
    if (p === "/admin/users" && method === "POST") {
      const b = body as unknown as {
        email?: string;
        name?: string;
        password?: string;
        quotaSizeInBytes?: number;
      };
      if (!b.email || !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(b.email) || !b.name || !b.password)
        return reply(400, { message: "email, name and password are required" });
      if (people.some((x) => x.email === b.email)) return reply(400, { message: "User exists" });
      const user = {
        id: `22222222-0000-4000-8000-${String(people.length + 1).padStart(12, "0")}`,
        name: b.name,
        email: b.email,
        quotaSizeInBytes: b.quotaSizeInBytes ?? null,
        quotaUsageInBytes: 0,
      };
      people.push(user);
      passwords.set(user.id, b.password);
      return reply(201, user);
    }
    const adminUser = /^\/admin\/users\/([0-9a-f-]{36})$/.exec(p);
    if (adminUser && method === "PUT") {
      const user = people.find((x) => x.id === adminUser[1]);
      if (!user) return reply(404, {});
      const q = (body as { quotaSizeInBytes?: number }).quotaSizeInBytes;
      if (q !== undefined) user.quotaSizeInBytes = q;
      const pw = (body as { password?: string }).password;
      if (pw) passwords.set(user.id, pw);
      return reply(200, user);
    }
    if (adminUser && method === "DELETE") {
      if (adminUser[1] === OWNER) return reply(400, { message: "Cannot delete yourself" });
      const before = people.length;
      people = people.filter((x) => x.id !== adminUser[1]);
      for (const a of albums) a.users?.delete(adminUser[1]!);
      return reply(people.length < before ? 200 : 404, {});
    }
    const asset = /^\/assets\/([0-9a-f-]{36})$/.exec(p);
    if (asset && method === "GET") {
      const a = [...FAKE_PHOTOS, ...HIDDEN].find((x) => x.id === asset[1]);
      return a
        ? reply(200, {
            ...a,
            type: "IMAGE",
            isTrashed: false,
            livePhotoVideoId: null,
            libraryId: null,
            isExternal: false,
            ownerId: OWNER,
            originalPath: paths.get(a.id) ?? uploadPath(a),
            isEdited: edits.has(a.id),
          })
        : reply(404, {});
    }
    if (p === "/server/config") return reply(200, { externalDomain: "" });
    if (p === "/system-config" && method === "GET")
      return reply(200, { storageTemplate: storage, trash: { enabled: true, days: 30 } });
    if (p === "/system-config" && method === "PUT") {
      // A read-only key cannot change settings (Immich answers 403 for a missing permission).
      if (key === "e2e-im-readonly") return reply(403, { message: "Missing permission" });
      const next = (body as unknown as { storageTemplate?: typeof storage }).storageTemplate;
      if (!next?.template || !/\{\{filename\}\}|\{\{assetId/.test(next.template))
        return reply(400, { message: "Invalid storage template" });
      storage = { ...storage, ...next };
      return reply(200, { storageTemplate: storage });
    }
    if (p === "/users/me" && method === "GET")
      return reply(200, { id: OWNER, isAdmin: true, storageLabel: "admin", name: "Alex" });
    if (p === "/api-keys/me" && method === "GET")
      return reply(200, {
        name: "Hearth",
        permissions: key === "e2e-im-readonly" ? ["asset.read", "systemConfig.read"] : ["all"],
      });
    const known = (id: string) => FAKE_PHOTOS.some((a) => a.id === id);
    if (p === "/albums" && method === "GET") {
      const of = u.searchParams.get("assetId");
      return reply(
        200,
        albums.filter((a) => !of || a.ids.has(of)).map((a) => albumOf(a)),
      );
    }
    if (p === "/albums" && method === "POST") {
      const b = body as unknown as {
        albumName?: string;
        assetIds?: string[];
        albumUsers?: { userId: string; role: string }[];
      };
      const id = `22222222-0000-4000-8000-${String(++albumSeq).padStart(12, "0")}`;
      albums.push({
        id,
        albumName: String(b.albumName),
        users: new Map((b.albumUsers ?? []).map((x) => [x.userId, x.role])),
        ids: new Set((b.assetIds ?? []).filter(known)),
        // Each new album is newer than the last, as a real one made later would be.
        updatedAt: new Date(Date.UTC(2026, 10, 1) + albumSeq * 60_000).toISOString(),
      });
      return reply(201, { id, albumName: b.albumName });
    }
    const albumOne = /^\/albums\/([0-9a-f-]{36})$/.exec(p);
    if (albumOne && method === "GET") {
      const a = albums.find((x) => x.id === albumOne[1]);
      return a
        ? reply(200, albumOf(a))
        : reply(400, { message: "Not found or no album.read access" });
    }
    if (albumOne && method === "PATCH") {
      const a = albums.find((x) => x.id === albumOne[1]);
      if (!a) return reply(400, { message: "Not found" });
      const b = body as { albumName?: string; albumThumbnailAssetId?: string };
      if (b.albumName) a.albumName = b.albumName;
      if (b.albumThumbnailAssetId) {
        if (!a.ids.has(b.albumThumbnailAssetId)) return reply(400, { message: "Not in album" });
        a.thumb = b.albumThumbnailAssetId;
      }
      return reply(200, albumOf(a));
    }
    const albumUsers = /^\/albums\/([0-9a-f-]{36})\/users$/.exec(p);
    if (albumUsers && method === "PUT") {
      const a = albums.find((x) => x.id === albumUsers[1]);
      if (!a) return reply(400, { message: "Not found" });
      for (const u of (body as { albumUsers?: { userId: string; role: string }[] }).albumUsers ??
        []) {
        if (!people.some((x) => x.id === u.userId))
          return reply(400, { message: "User not found" });
        (a.users ??= new Map()).set(u.userId, u.role);
      }
      return reply(200, albumOf(a));
    }
    const albumUser = /^\/albums\/([0-9a-f-]{36})\/user\/([0-9a-f-]{36})$/.exec(p);
    if (albumUser && method === "DELETE") {
      const a = albums.find((x) => x.id === albumUser[1]);
      if (!a?.users?.delete(albumUser[2]!)) return reply(400, { message: "Not in album" });
      return reply(204, null);
    }
    if (albumOne && method === "DELETE") {
      const before = albums.length;
      albums = albums.filter((a) => a.id !== albumOne[1]);
      return reply(albums.length < before ? 204 : 400, null);
    }
    const albumAssets = /^\/albums\/([0-9a-f-]{36})\/assets$/.exec(p);
    if (albumAssets) {
      const album = albums.find((a) => a.id === albumAssets[1]);
      if (!album) return reply(400, { message: "Not found or no album.read access" });
      const ids = (body as unknown as { ids?: string[] }).ids ?? [];
      if (method === "PUT")
        return reply(
          200,
          ids.map((id) => {
            if (!known(id)) return { id, success: false, error: "not_found" };
            if (album.ids.has(id)) return { id, success: false, error: "duplicate" };
            album.ids.add(id);
            album.updatedAt = new Date(Date.parse(album.updatedAt) + 1000).toISOString();
            return { id, success: true };
          }),
        );
      if (method === "DELETE")
        return reply(
          200,
          ids.map((id) => ({ id, success: album.ids.delete(id) })),
        );
    }
    const assetEdits = /^\/assets\/([0-9a-f-]{36})\/edits$/.exec(p);
    if (assetEdits) {
      const id = assetEdits[1]!;
      if (!known(id)) return reply(400, { message: "Asset not found" });
      if (method === "GET") return reply(200, { assetId: id, edits: edits.get(id) ?? [] });
      if (method === "PUT") {
        const list = ((body as unknown as { edits?: unknown[] }).edits ?? []).map((e, i) => ({
          id: `33333333-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
          ...(e as object),
        }));
        edits.set(id, list);
        stamps.set(id, new Date().toISOString());
        return reply(200, { assetId: id, edits: list });
      }
      if (method === "DELETE") {
        edits.delete(id);
        stamps.set(id, new Date().toISOString());
        return reply(204, null);
      }
    }
    if (p === "/shared-links" && method === "POST") {
      const b = body as unknown as { assetIds?: string[] };
      const id = `11111111-0000-4000-8000-${String(links.length + 1).padStart(12, "0")}`;
      const link = {
        id,
        key: `share${links.length + 1}key`,
        assets: (b.assetIds ?? []).map((x) => ({ id: x })),
      };
      links.push(link);
      return reply(201, link);
    }
    const link = /^\/shared-links\/([0-9a-f-]{36})$/.exec(p);
    if (link && method === "GET") {
      const l = links.find((x) => x.id === link[1]);
      return l ? reply(200, l) : reply(404, {});
    }
    const thumb = /^\/assets\/([0-9a-f-]{36})\/thumbnail$/.exec(p);
    if (thumb && method === "GET") {
      if (![...FAKE_PHOTOS, ...HIDDEN].some((a) => a.id === thumb[1])) return reply(404, {});
      const img = thumbOf(
        thumb[1]!,
        u.searchParams.get("edited") === "true" ? edits.get(thumb[1]!) : undefined,
      );
      return {
        ok: true,
        status: 200,
        headers: { get: (h: string) => (h.toLowerCase() === "content-type" ? "image/png" : null) },
        json: async () => ({}),
        text: async () => "",
        arrayBuffer: async () => img.buffer.slice(img.byteOffset, img.byteOffset + img.length),
      } as unknown as Awaited<ReturnType<Fetch>>;
    }
    if (p === "/jobs" && method === "POST") {
      jobs.push(String(body.name));
      return reply(204, null);
    }
    return reply(404, {});
  };
  return {
    fetch: fetchImpl,
    /** Which Immich it acts as ("4.0.1": resumable uploads). */
    setVersion: (v: string) => {
      version = v.split(".").map(Number);
    },
    seedAlbums: (n: number) => {
      for (let k = 1; k <= n; k++) {
        albumSeq += 1;
        albums.push({
          id: `22222222-0000-4000-8000-${String(albumSeq).padStart(12, "0")}`,
          albumName: `Album ${k}`,
          ids: new Set([FAKE_PHOTOS[20 + k]!.id, FAKE_PHOTOS[40 + k]!.id]),
          updatedAt: new Date(Date.UTC(2026, 9, 1) + k * 60_000).toISOString(),
        });
      }
    },
    seedVault: (now = new Date(), name = "Beach weekend") => {
      // An album with that name already (made through Shared Vault): its photos arrive in it.
      const existing = albums.find((a) => a.albumName === name);
      if (!existing) albumSeq += 1;
      const id = existing?.id ?? `22222222-0000-4000-8000-${String(albumSeq).padStart(12, "0")}`;
      const sams = FAKE_PHOTOS.slice(60, 74);
      const jordans = FAKE_PHOTOS.slice(74, 77);
      sams.forEach((a, i) =>
        added.set(a.id, {
          ownerId: FAKE_SAM,
          createdAt: new Date(now.getTime() - 2 * 3_600_000 - i * 60_000).toISOString(),
          video: i >= 12,
        }),
      );
      jordans.forEach((a, i) =>
        added.set(a.id, {
          ownerId: FAKE_JORDAN,
          createdAt: new Date(now.getTime() - 3 * 86_400_000 - i * 60_000).toISOString(),
        }),
      );
      const ids = [...sams, ...jordans].map((a) => a.id);
      // Seeding again (the next test) brings back any of them a test deleted.
      for (const x of ids) trashed.delete(x);
      if (existing) {
        for (const x of ids) existing.ids.add(x);
        (existing.users ??= new Map()).set(FAKE_SAM, "editor").set(FAKE_JORDAN, "editor");
        return id;
      }
      albums.push({
        id,
        albumName: name,
        ids: new Set(ids),
        updatedAt: now.toISOString(),
        users: new Map([
          [FAKE_SAM, "editor"],
          [FAKE_JORDAN, "editor"],
        ]),
      });
      return id;
    },
    appKey: (secret) => appKeys.get(secret),
    albumMembers: (albumId) => [...(albums.find((a) => a.id === albumId)?.users?.keys() ?? [])],
    albumIds: (albumId) => [...(albums.find((a) => a.id === albumId)?.ids ?? [])],
    openSessions: () => sessions.size,
    reset: () => {
      passwords.clear();
      sessions.clear();
      appKeys.clear();
      queues = QUEUES();
      links = [];
      albums = [];
      people = PEOPLE();
      added = new Map();
      trashed = new Set();
      storage = STORAGE();
      paths = new Map();
      migrating = 0;
      edits = new Map();
      stamps = new Map();
    },
  };
}
