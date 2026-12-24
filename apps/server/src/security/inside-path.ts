import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";

/**
 * File paths that have to stay inside one folder.
 *
 * A path built from anything that came from outside Hearth (a request, a file's name, an id) is
 * made here and nowhere else: the parts are resolved against the folder, and the result is refused
 * unless it is still inside that folder. The check is made on the finished path, at the place it is
 * built, so what the caller hands to `fs` is the very string that was checked. Cleaning a name
 * first (cleanDocumentPath, slugify) is still worth doing; this is the second lock, and it does not
 * depend on the first one being right.
 */

/** A path that would have left the folder it has to stay in. */
export class OutsideFolderError extends Error {
  constructor() {
    super("That path is outside the folder it has to stay in.");
    this.name = "OutsideFolderError";
  }
}

/** A folder's path as the start every path inside it has: the folder and one separator. */
const prefixOf = (folder: string) => (folder.endsWith(path.sep) ? folder : folder + path.sep);

/**
 * The full path of `parts` under `root`, or OutsideFolderError when it would not be inside `root`.
 *
 * Inside means below: `root` itself is refused too, as is anything reached by "..", an absolute
 * path, another drive ("D:\\x", "D:x") or a network share. The check is on the text of the path;
 * insideRealPath also refuses a link that leads out.
 */
export function insidePath(root: string, ...parts: string[]): string {
  const base = path.resolve(root);
  const full = path.resolve(base, ...parts);
  // No file name holds a zero byte, and what comes after one is not always what is opened.
  if (full.includes("\0")) throw new OutsideFolderError();
  if (!full.startsWith(prefixOf(base))) throw new OutsideFolderError();
  return full;
}

/** Whether there is a link at exactly this path (also one that points at nothing). */
function isLink(at: string): boolean {
  try {
    return lstatSync(at).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * insidePath, and the place it really is must be inside `root` too: a link (or a Windows junction)
 * on the way that leads out of `root` is refused, even one that points at nothing yet. Use it
 * before a write or a delete. `parts` may be a full path that insidePath already made.
 *
 * The part of the path that does not exist yet cannot be a link, so only what is there is looked
 * at. This is a check before the act, not a lock: someone who can put links in Hearth's own
 * folders while it runs could still win a race, and they already have everything in it.
 */
export function insideRealPath(root: string, ...parts: string[]): string {
  const base = path.resolve(root);
  const full = insidePath(base, ...parts);
  let realBase: string;
  try {
    realBase = realpathSync(base);
  } catch {
    // The folder is not there yet, so nothing is in it: no link to follow.
    return full;
  }
  const realPrefix = prefixOf(realBase);
  for (let at = full; at !== base && at !== path.dirname(at); at = path.dirname(at)) {
    let real: string;
    try {
      real = realpathSync(at);
    } catch {
      // Not there (the next folder up is tried), unless it is a link to nowhere or to itself:
      // a write would follow that one.
      if (isLink(at)) throw new OutsideFolderError();
      continue;
    }
    if (!real.startsWith(realPrefix)) throw new OutsideFolderError();
    return full;
  }
  return full;
}
