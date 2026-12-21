import { createWriteStream } from "node:fs";
import { access, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { and, eq } from "drizzle-orm";
import { vaultCleanName } from "@dragon-control/core";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import { joinUrl } from "../apps/http";
import { IMMICH_ASSET } from "../apps/immich";
import { inside } from "../storage/files";

/**
 * Copies of Shared Vault folders on a drive the owner picked, for Studio (which works on folders
 * on disk) and the TV (a library in Jellyfin or Emby reads a folder). Each copy is kept in step:
 * new photos and videos are written, and a file Hearth wrote is removed again when its photo
 * leaves the folder. Nothing else in the folder on disk is ever touched.
 */

/** Writes one original from Immich to a file (streamed: videos can be big). */
export type DownloadOriginal = (
  base: string,
  key: string,
  assetId: string,
  to: string,
) => Promise<void>;

export const downloadOriginal: DownloadOriginal = async (base, key, assetId, to) => {
  const res = await fetch(joinUrl(base, `/api/assets/${assetId}/original`), {
    headers: { "x-api-key": key },
    signal: AbortSignal.timeout(30 * 60_000),
  });
  if (!res.ok || !res.body) throw new Error(`Immich answered ${res.status} for an original.`);
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(to, { flags: "wx" }));
};

/** A file name that works on every drive (Windows included), unique in its folder. */
export function copyFileName(wanted: string, taken: ReadonlySet<string>): string {
  const clean =
    vaultCleanName(wanted)
      .replace(/[\\/:*?"<>|]/g, " ")
      .replace(/\s+/g, " ")
      .replace(/^[. ]+|[. ]+$/g, "")
      .slice(0, 150) || "Photo";
  const ext = path.extname(clean);
  const stem = ext ? clean.slice(0, -ext.length) : clean;
  let name = clean;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem} (${n})${ext}`;
  return name;
}

export interface CopyItem {
  id: string;
  /** The readable name it gets on disk. */
  title: string;
}

/**
 * One pass for one folder: writes what is new, removes what left. `dir` is the copy's folder on
 * this machine. Returns what changed.
 */
export async function syncCopy(
  handle: DbHandle,
  folderId: string,
  dir: string,
  items: readonly CopyItem[],
  write: (assetId: string, to: string) => Promise<void>,
): Promise<{ added: number; removed: number }> {
  const db = handle.db;
  await mkdir(dir, { recursive: true });
  const had = await db
    .select()
    .from(t.vaultCopyFiles)
    .where(eq(t.vaultCopyFiles.folderId, folderId))
    .all();
  const want = new Map(items.filter((i) => IMMICH_ASSET.test(i.id)).map((i) => [i.id, i]));
  let removed = 0;
  for (const f of had) {
    if (want.has(f.assetId)) continue;
    const file = path.join(dir, f.file);
    // Only a file Hearth wrote, inside the copy's folder.
    if (inside(file, dir) && path.dirname(file) === dir) await rm(file, { force: true });
    await db
      .delete(t.vaultCopyFiles)
      .where(and(eq(t.vaultCopyFiles.folderId, folderId), eq(t.vaultCopyFiles.assetId, f.assetId)))
      .run();
    removed++;
  }
  const done = new Set(had.map((f) => f.assetId));
  // Every name already there is taken, Hearth's or not: a file is never replaced (after a stop and
  // a restart, or something the owner saved or edited in Studio with the same name).
  const taken = new Set([
    ...had.filter((f) => want.has(f.assetId)).map((f) => f.file.toLowerCase()),
    ...(await readdir(dir)).map((n) => n.toLowerCase()),
  ]);
  const there = (file: string) =>
    access(file).then(
      () => true,
      () => false,
    );
  let added = 0;
  for (const item of want.values()) {
    if (done.has(item.id)) continue;
    let name = copyFileName(item.title, taken);
    const part = path.join(dir, `${name}.part`);
    await rm(part, { force: true });
    let to = path.join(dir, name);
    try {
      await write(item.id, part);
      // Something may have appeared under that name while it downloaded.
      while (await there(to)) {
        taken.add(name.toLowerCase());
        name = copyFileName(item.title, taken);
        to = path.join(dir, name);
      }
      await rename(part, to);
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    }
    const bytes = (await stat(to).catch(() => undefined))?.size ?? 0;
    taken.add(name.toLowerCase());
    await db
      .insert(t.vaultCopyFiles)
      .values({ folderId, assetId: item.id, file: name, bytes })
      .run();
    added++;
  }
  return { added, removed };
}
