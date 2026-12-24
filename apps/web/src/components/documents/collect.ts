import {
  DOCUMENT_PROBLEMS,
  ROOM_DOCUMENT_LIMITS,
  cleanDocumentPath,
  documentName,
  documentProblem,
  type RoomDocument,
} from "@dragon-control/core";

/**
 * Gathering what the owner picked or dropped into a room's Documents section: single files and
 * whole folders, each with its place inside the folder it came with ("Riverbend/menus/spring.pdf").
 * Nothing here touches the screen or the network, so the rules can be tested on their own. The
 * server applies the same rules again to whatever arrives.
 */

/** One file on its way into a room. */
export interface PickedDocument {
  /** Where it will sit in the room, folder names included (not yet checked). */
  path: string;
  file: Blob;
}

/** A file that was left out, and why, in the owner's words. */
export interface RefusedDocument {
  name: string;
  why: string;
}

export interface Gathered {
  picked: PickedDocument[];
  /** Files left out without a word each: hidden files and the clutter systems leave in folders. */
  hidden: number;
  /** The folder held more than a room can take, so the reading stopped. */
  tooMany: boolean;
}

/* ---------- what the browser hands over, as little of it as is used (so tests can stand in) ---------- */

export interface FileLike extends Blob {
  readonly name: string;
  readonly webkitRelativePath?: string;
}

export interface EntryLike {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly name: string;
  /** A file entry: its File. */
  file?(ok: (file: FileLike) => void, fail?: (e: unknown) => void): void;
  /** A folder entry: something that reads its children, a batch at a time. */
  createReader?(): {
    readEntries(ok: (entries: EntryLike[]) => void, fail?: (e: unknown) => void): void;
  };
}

export interface DropItemLike {
  readonly kind: string;
  webkitGetAsEntry?(): EntryLike | null;
  getAsFile?(): FileLike | null;
}

export interface DropLike {
  readonly items?: ArrayLike<DropItemLike> | null;
  readonly files?: ArrayLike<FileLike> | null;
}

// What systems leave in folders: not the owner's documents.
const CLUTTER = new Set(["thumbs.db", "desktop.ini", "ehthumbs.db", "icon\r"]);

/** Hidden files and system clutter inside a picked folder: left out without a line each. */
const isClutter = (path: string): boolean =>
  path.split("/").some((part) => part.startsWith(".") || CLUTTER.has(part.toLowerCase()));

/** Reading stops here: a folder with far more files than a room holds is refused as a whole. */
const GATHER_MAX = ROOM_DOCUMENT_LIMITS.files * 2;

/**
 * Files chosen with a file picker. A folder picker gives each file its path from the folder's
 * own name down (`webkitRelativePath`); a plain file picker gives the name alone.
 */
export function fromPicker(files: ArrayLike<FileLike> | null | undefined): Gathered {
  const out: Gathered = { picked: [], hidden: 0, tooMany: false };
  for (const file of Array.from(files ?? [])) {
    const path = (file.webkitRelativePath || file.name || "").replace(/\\/g, "/");
    const inFolder = path.includes("/");
    if (inFolder && isClutter(path)) {
      out.hidden++;
      continue;
    }
    if (out.picked.length >= GATHER_MAX) {
      out.tooMany = true;
      break;
    }
    out.picked.push({ path, file });
  }
  return out;
}

const fileOf = (entry: EntryLike) =>
  new Promise<FileLike | null>((resolve) => {
    if (!entry.file) return resolve(null);
    entry.file(resolve, () => resolve(null));
  });

/** Every child of a folder. A browser hands them over in batches, until a batch comes back empty. */
async function childrenOf(entry: EntryLike): Promise<EntryLike[]> {
  const reader = entry.createReader?.();
  if (!reader) return [];
  const all: EntryLike[] = [];
  for (;;) {
    const batch = await new Promise<EntryLike[]>((resolve) =>
      reader.readEntries(resolve, () => resolve([])),
    );
    if (!batch.length) return all;
    all.push(...batch);
    if (all.length > GATHER_MAX * 4) return all;
  }
}

/**
 * What was dropped: files, and whole folders walked to the bottom, each file keeping its path
 * from the dropped folder's own name down.
 *
 * A browser only answers for the dropped items while the drop is being handled, so every item is
 * asked for its entry at once, before anything is awaited.
 */
export async function fromDrop(data: DropLike | null | undefined): Promise<Gathered> {
  const out: Gathered = { picked: [], hidden: 0, tooMany: false };
  if (!data) return out;
  const items = Array.from(data.items ?? []).filter((i) => i.kind === "file");
  // Asked now, all of them: after the first await the browser has let go of the drop.
  const roots = items.map((item) => ({
    entry: item.webkitGetAsEntry?.() ?? null,
    file: item.getAsFile?.() ?? null,
  }));
  if (!roots.length) return fromPicker(data.files);

  const walk = async (entry: EntryLike, prefix: string): Promise<void> => {
    if (out.tooMany) return;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (prefix && isClutter(path)) {
      // A hidden folder (".git") is left out whole, counted once.
      out.hidden++;
      return;
    }
    if (entry.isDirectory) {
      const children = await childrenOf(entry);
      children.sort((a, b) => a.name.localeCompare(b.name));
      for (const child of children) await walk(child, path);
      return;
    }
    if (!entry.isFile) return;
    if (out.picked.length >= GATHER_MAX) {
      out.tooMany = true;
      return;
    }
    const file = await fileOf(entry);
    if (file) out.picked.push({ path, file });
  };

  for (const root of roots) {
    if (root.entry) await walk(root.entry, "");
    // A browser without folder reading still gives plain files.
    else if (root.file) out.picked.push({ path: root.file.name, file: root.file });
  }
  return out;
}

/** Whether a drag carries files (and not, say, selected text). */
export const carriesFiles = (types: ArrayLike<string> | null | undefined): boolean =>
  Array.from(types ?? []).includes("Files");

/**
 * Which of the gathered files can go into the room, and which cannot and why: the same checks the
 * server makes (a name that cannot be used, an empty or oversized file, a full room), made first
 * here so nothing is sent only to be refused. A file picked twice counts once (the later one).
 */
export function sortPicked(
  gathered: Gathered,
  room: readonly Pick<RoomDocument, "path" | "size">[],
): {
  ready: PickedDocument[];
  refused: RefusedDocument[];
  /** Something went wrong that is not about one file (the folder was too big to read). */
  warnings: string[];
  /** Worth saying, but nothing went wrong (hidden files were left out). */
  notes: string[];
} {
  const refused: RefusedDocument[] = [];
  const warnings: string[] = [];
  const notes: string[] = [];
  const have = new Map(room.map((d) => [d.path.toLowerCase(), d.size]));
  let files = room.length;
  let totalBytes = room.reduce((n, d) => n + d.size, 0);
  const chosen = new Map<string, PickedDocument>();
  for (const doc of gathered.picked) {
    const path = cleanDocumentPath(doc.path);
    const name = documentName(doc.path.replace(/\\/g, "/")) || "A file";
    if (!path) {
      refused.push({ name, why: DOCUMENT_PROBLEMS.name });
      continue;
    }
    chosen.set(path.toLowerCase(), { path, file: doc.file });
  }
  const ready: PickedDocument[] = [];
  for (const doc of chosen.values()) {
    const key = doc.path.toLowerCase();
    const replaces = have.get(key);
    const why = documentProblem(
      { path: doc.path, size: doc.file.size },
      { files, totalBytes, replaces },
    );
    if (why) {
      refused.push({ name: documentName(doc.path), why });
      continue;
    }
    if (replaces === undefined) files++;
    totalBytes += doc.file.size - (replaces ?? 0);
    have.set(key, doc.file.size);
    ready.push(doc);
  }
  if (gathered.tooMany)
    warnings.push(
      `That folder holds more files than a room can take (${ROOM_DOCUMENT_LIMITS.files} at most), so only some were read. Add a smaller folder.`,
    );
  if (gathered.hidden)
    notes.push(
      gathered.hidden === 1
        ? "1 hidden or system file was left out."
        : `${gathered.hidden} hidden or system files were left out.`,
    );
  return { ready, refused, warnings, notes };
}

/** The refusals as lines to show: the same reason said once, with the files it goes for. */
export function refusalLines(refused: readonly RefusedDocument[]): string[] {
  const byWhy = new Map<string, string[]>();
  for (const r of refused) {
    // A reason that already names its file stands alone.
    const generic = !r.why.includes(`"${r.name}"`);
    const key = generic ? r.why : `\u0000${r.name}\u0000${r.why}`;
    byWhy.set(key, [...(byWhy.get(key) ?? []), r.name]);
  }
  const lines: string[] = [];
  for (const [key, names] of byWhy) {
    if (key.startsWith("\u0000")) {
      lines.push(key.split("\u0000")[2]!);
      continue;
    }
    const shown = names.slice(0, 5).map((n) => `"${n}"`);
    const more = names.length - shown.length;
    lines.push(`${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}: ${key}`);
  }
  return lines;
}

/** "3 documents" (or "None yet") for the section's heading line. */
export function countLine(documents: readonly Pick<RoomDocument, "size">[]): string {
  const n = documents.length;
  return n === 0 ? "None yet" : `${n} document${n === 1 ? "" : "s"}`;
}
