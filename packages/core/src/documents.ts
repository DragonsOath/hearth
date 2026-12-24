/**
 * Documents in a room (the Council and the War Room): files and whole folders the owner drops in
 * so every agent there can read them at any time. Hearth keeps its own copy in its data folder;
 * removing one deletes that copy and never the owner's original.
 *
 * Everything here is shared by the server (which stores and reads them) and the web app (which
 * checks a file before sending it), so both refuse the same things in the same words.
 */

/** The rooms that have a Documents section. */
export type RoomKind = "council" | "war-room";

export const ROOM_KINDS: readonly RoomKind[] = ["council", "war-room"];

export const isRoomKind = (v: unknown): v is RoomKind =>
  typeof v === "string" && (ROOM_KINDS as readonly string[]).includes(v);

/** One room: a Council (its id) or a War Room project (its slug). */
export interface RoomRef {
  kind: RoomKind;
  id: string;
}

/**
 * A room's id as it may appear in a folder name: a Council's id or a War Room project's slug.
 * Letters, digits and dashes only, so it can never name another folder.
 */
export const isRoomId = (v: unknown): v is string =>
  typeof v === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/i.test(v);

export interface RoomDocument {
  /** Where it sits in the room, folder names included: "letters/cover-letter.docx". */
  path: string;
  /** The file's own name: "cover-letter.docx". */
  name: string;
  size: number;
  /** When it was added (ISO). */
  addedAt: string;
  /** Whether an agent that only talks (no tools) can be given its text. */
  chatReadable: boolean;
  /** Plain words on why not, when it cannot. */
  chatNote?: string;
}

export const ROOM_DOCUMENT_LIMITS = {
  /** One file. */
  fileBytes: 25 * 1024 * 1024,
  /** Everything in one room. */
  totalBytes: 200 * 1024 * 1024,
  /** How many files one room holds. */
  files: 300,
  /** Folders deep, the file's own name included. */
  depth: 8,
  /** One file or folder name. */
  nameLength: 120,
  /** The whole path. */
  pathLength: 400,
} as const;

/** What the list route answers with. */
export interface RoomDocumentList {
  documents: RoomDocument[];
  totalBytes: number;
  limits: typeof ROOM_DOCUMENT_LIMITS;
}

/** "840 bytes", "12 KB", "3.4 MB". */
export function documentSize(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0 bytes";
  if (n < 1024) return `${Math.round(n)} bytes`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  const mb = n / (1024 * 1024);
  return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1).replace(/\.0$/, "")} MB`;
}

const MB = (n: number) => `${Math.round(n / (1024 * 1024))} MB`;

/** Why a document is refused, in the words the owner reads. The same on the server and in the page. */
export const DOCUMENT_PROBLEMS = {
  name: "That file's name cannot be used here. Rename it and add it again.",
  empty: (name: string) => `"${name}" is empty, so there is nothing to add.`,
  tooBig: (name: string) =>
    `"${name}" is larger than ${MB(ROOM_DOCUMENT_LIMITS.fileBytes)}, the most one document can be.`,
  roomFull: `This room's documents would pass ${MB(ROOM_DOCUMENT_LIMITS.totalBytes)} in all. Remove some to make room.`,
  tooMany: `A room holds at most ${ROOM_DOCUMENT_LIMITS.files} documents. Remove some to make room.`,
  missing: "That document is not in this room any more.",
  room: "That room could not be found.",
} as const;

// Names Windows keeps for itself, with or without an extension ("NUL", "com1.txt").
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
// Characters that are not allowed in a file name on Windows, plus control characters.
// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[<>:"|?*\u0000-\u001f\u007f]/;

/**
 * A document's place in a room, made safe: a folder-relative path with forward slashes, or null
 * when it cannot be used. This is the one rule both the page and the server apply, and the server
 * applies it again to whatever arrives.
 *
 * - Backslashes are slashes. Empty and "." parts are dropped.
 * - Anything that could leave the room is refused, never repaired: a ".." part, a path that starts
 *   at the root ("/etc/passwd", "\\\\server\\share"), a drive letter ("C:\\Users").
 * - Names that start with a dot (".git", ".env") are refused: they are settings, not documents,
 *   and a room's folder must never gain a hidden one.
 * - Names Windows cannot hold are refused (its reserved names and characters, a name ending in a
 *   dot or a space).
 */
export function cleanDocumentPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let text: string;
  try {
    text = raw.normalize("NFC");
  } catch {
    return null;
  }
  if (!text || text.length > ROOM_DOCUMENT_LIMITS.pathLength * 2) return null;
  const slashed = text.replace(/\\/g, "/");
  // Starts at a root, or names a drive: not a place inside a room.
  if (slashed.startsWith("/") || /^[a-z]:/i.test(slashed)) return null;
  const parts: string[] = [];
  for (const piece of slashed.split("/")) {
    if (piece === "" || piece === ".") continue;
    if (piece === "..") return null;
    // A name of only dots and spaces ("...", ". .") is another way of writing "up".
    if (/^[.\s]+$/.test(piece)) return null;
    if (piece.startsWith(".")) return null;
    if (BAD_CHARS.test(piece)) return null;
    if (/[.\s]$/.test(piece) || /^\s/.test(piece)) return null;
    if (RESERVED.test(piece)) return null;
    if (piece.length > ROOM_DOCUMENT_LIMITS.nameLength) return null;
    parts.push(piece);
  }
  if (!parts.length || parts.length > ROOM_DOCUMENT_LIMITS.depth) return null;
  const path = parts.join("/");
  return path.length > ROOM_DOCUMENT_LIMITS.pathLength ? null : path;
}

/** "cover-letter.docx" from "letters/cover-letter.docx". */
export const documentName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** "letters/" from "letters/cover-letter.docx"; "" for a file at the top. */
export const documentFolder = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);

/** ".docx" from "Cover Letter.DOCX"; "" when there is none. */
export function documentExtension(name: string): string {
  const base = documentName(name);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

/** Files that are text already. */
const TEXT_EXTENSIONS = new Set(
  (
    ".txt .text .md .markdown .csv .tsv .json .jsonl .yaml .yml .xml .html .htm .log .ini .cfg " +
    ".conf .toml .rtf .tex .srt .vtt .sql .sh .ps1 .bat .py .js .mjs .cjs .ts .jsx .tsx .css " +
    ".java .c .h .cpp .cs .go .rs .rb .php .lua .kt .swift"
  ).split(" "),
);
/** Files Hearth can take the words out of. */
const EXTRACTED_EXTENSIONS = new Set([".pdf", ".docx", ".odt"]);

const UNREADABLE: [string[], string][] = [
  [
    ".png .jpg .jpeg .gif .webp .bmp .ico .svg .heic .heif .tif .tiff .avif".split(" "),
    "An agent that only talks cannot see pictures.",
  ],
  [
    ".mp3 .wav .ogg .m4a .flac .aac .opus".split(" "),
    "An agent that only talks cannot listen to sound.",
  ],
  [".mp4 .mov .webm .mkv .avi .m4v".split(" "), "An agent that only talks cannot watch video."],
  [
    ".zip .7z .rar .tar .gz .tgz .bz2 .xz".split(" "),
    "An agent that only talks cannot open an archive. Add the files inside it.",
  ],
  [
    ".xlsx .xls .ods .numbers".split(" "),
    "An agent that only talks cannot read a spreadsheet. Save it as CSV and add that.",
  ],
  [
    ".pptx .ppt .odp .key".split(" "),
    "An agent that only talks cannot read slides. Save them as PDF and add that.",
  ],
  [
    ".doc .pages".split(" "),
    "An agent that only talks cannot read this kind of document. Save it as .docx or PDF and add that.",
  ],
];

/** The line for a file whose kind Hearth does not know. */
export const UNKNOWN_DOCUMENT_NOTE = "An agent that only talks cannot read this kind of file.";

/**
 * Whether an agent that only talks could be given this file's text, going by its name. The server
 * has the last word once it has read the file (a PDF that is only a scan holds no text).
 */
export function documentReadability(name: string): { chatReadable: boolean; chatNote?: string } {
  const ext = documentExtension(name);
  if (TEXT_EXTENSIONS.has(ext) || EXTRACTED_EXTENSIONS.has(ext)) return { chatReadable: true };
  const why = UNREADABLE.find(([list]) => list.includes(ext))?.[1];
  return { chatReadable: false, chatNote: why ?? UNKNOWN_DOCUMENT_NOTE };
}

/** Whether a file of this name is text as it stands (no words to take out of a container). */
export const isPlainTextDocument = (name: string): boolean =>
  TEXT_EXTENSIONS.has(documentExtension(name));

/**
 * Whether one more document fits a room, in the owner's words when it does not (null when it
 * does). `replaces` is the size of the document already at that path, when there is one.
 */
export function documentProblem(
  file: { path: string; size: number },
  room: { files: number; totalBytes: number; replaces?: number | undefined },
): string | null {
  const name = documentName(file.path) || "This file";
  if (file.size <= 0) return DOCUMENT_PROBLEMS.empty(name);
  if (file.size > ROOM_DOCUMENT_LIMITS.fileBytes) return DOCUMENT_PROBLEMS.tooBig(name);
  const replacing = room.replaces !== undefined;
  if (!replacing && room.files >= ROOM_DOCUMENT_LIMITS.files) return DOCUMENT_PROBLEMS.tooMany;
  if (room.totalBytes - (room.replaces ?? 0) + file.size > ROOM_DOCUMENT_LIMITS.totalBytes)
    return DOCUMENT_PROBLEMS.roomFull;
  return null;
}
