import fs from "node:fs/promises";
import path from "node:path";

/**
 * True when no part of `p` is a symbolic link (or, on Windows, a junction), so the path names
 * the file itself and not something a link points at.
 *
 * On Linux and macOS this compares the path with its real path. Windows can't: its real path
 * expands 8.3 short names (`C:\Users\RUNNER~1` becomes `C:\Users\runneradmin`) and may change
 * letter case, so the same file would look like it "points somewhere else". There each part of
 * the path is checked instead; Node reports junctions as symbolic links too.
 */
export async function resolvesToItself(
  p: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const full = path.resolve(p);
  if (platform !== "win32") return path.resolve(await fs.realpath(full)) === full;
  const parts: string[] = [];
  for (let cur = full; ; cur = path.dirname(cur)) {
    parts.unshift(cur);
    if (path.dirname(cur) === cur) break;
  }
  for (const part of parts) if ((await fs.lstat(part)).isSymbolicLink()) return false;
  return true;
}
