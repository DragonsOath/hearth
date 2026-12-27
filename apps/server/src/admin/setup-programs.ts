import path from "node:path";
import { SERVER_ROOT } from "../config";
import { readInstallInfo } from "../pcs/install";

/**
 * The programs the owner's computer password ends up running as root when they turn on Admin
 * rights for Ember: the setup scripts and the built admin helper. They live in Hearth's own
 * folder, which belongs to Hearth's account, and Ember's shell runs as that account. So on an
 * installed Hearth they are off limits to Ember the same way Hearth's data and keys are: not read,
 * not changed, and no shell command that names them runs.
 *
 * This is one of two guards. The other is in admin/admin-rights.ts: root is given the script and
 * the helper's fingerprint from this server's memory, as they were when Hearth started, so a file
 * changed while Hearth runs is never what root runs.
 *
 * A Hearth run from its source folder (development) is left alone: there these are the files
 * being worked on, and the switch refuses a service started that way anyway.
 */
const appRoot = () => path.resolve(SERVER_ROOT, "../..");

const installed = () => {
  const kind = readInstallInfo(appRoot())?.kind;
  return kind === "linux-user-service";
};

/** Folders Ember's tools may neither read nor edit (Claude Code's deny rules, the command gate). */
export function setupProgramDirs(): string[] {
  if (!installed()) return [];
  return [path.join(appRoot(), "deploy"), path.join(appRoot(), "apps", "server", "dist-elevated")];
}

/** Names that mark a shell command as touching them, however it spells the path. */
export function setupProgramNames(): string[] {
  return installed() ? ["install-elevation", "dist-elevated"] : [];
}
