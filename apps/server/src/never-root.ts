/**
 * Security checklist F2: Hearth never runs as root. Root would hand everything Hearth does, and
 * the AI's shell that runs as Hearth's account, the whole machine. Administrator work goes through
 * the elevated executor, one approved step at a time, never by running Hearth itself as root.
 */
export function rootRefusal(
  uid: number | undefined = process.getuid?.(),
  gid: number | undefined = process.getgid?.(),
): string | undefined {
  if (uid === 0)
    return [
      "Hearth won't run as root (the administrator account): everything Hearth and its AI do would then reach the whole computer.",
      "Run it as an ordinary account instead. In Docker, set PUID and PGID to that account's ids (for example 1000 and 1000, or 99 and 100 on Unraid).",
      "Administrator changes still work: Hearth asks for them one approved step at a time through its elevated executor (docs/ELEVATED_EXECUTOR.md).",
    ].join(" ");
  if (gid === 0)
    return [
      "Hearth won't run in the root group: it could read files only root should.",
      "Run it with an ordinary group instead. In Docker, set PGID to that group's id (for example 1000, or 100 on Unraid).",
    ].join(" ");
  return undefined;
}
