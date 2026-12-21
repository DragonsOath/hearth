import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Security checklist F3: programs start without any shell, on every system. On Windows, npm
 * installs Claude Code and Codex as `.cmd` launchers, which Node can only start through cmd.exe,
 * and cmd.exe treats `&`, `|` and `^` in any argument (a picture's file name, a folder, a persona)
 * as commands. A launcher only runs Node on a script, so Hearth starts that script itself, with
 * its arguments as a list: nothing in them is ever read as a command.
 */

export interface Launch {
  /** The program to start (never a shell). */
  command: string;
  /** Arguments that come before the caller's own (the launcher's script). */
  prefix: string[];
}

export class LaunchError extends Error {}

/** npm's launcher: `"%dp0%\node_modules\...\cli.js" %*` (older ones: `"%~dp0\...js"`). */
const SCRIPT = /"%~?dp0%?\\([^"%\r\n]+?\.[cm]?js)"\s+%\*/i;

export function launchFor(
  binary: string,
  opts: {
    platform?: NodeJS.Platform;
    node?: string;
    read?: (p: string) => string;
    exists?: (p: string) => boolean;
  } = {},
): Launch {
  const platform = opts.platform ?? process.platform;
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(binary)) return { command: binary, prefix: [] };
  let text: string;
  try {
    text = (opts.read ?? ((p) => readFileSync(p, "utf8")))(binary);
  } catch {
    throw new LaunchError(`Hearth can't read ${binary}, so it doesn't start it.`);
  }
  const m = SCRIPT.exec(text);
  if (!m)
    throw new LaunchError(
      `${path.basename(binary)} isn't a launcher Hearth can start safely (it would need the Windows command shell). Reinstall it with npm, or point Hearth at its .exe.`,
    );
  const dir = path.win32.dirname(binary);
  const script = path.win32.join(dir, m[1]!);
  // The launcher's own rule: the node.exe beside it when there is one, otherwise Node.
  const beside = path.win32.join(dir, "node.exe");
  const node = (opts.exists ?? existsSync)(beside) ? beside : (opts.node ?? process.execPath);
  return { command: node, prefix: [script] };
}
