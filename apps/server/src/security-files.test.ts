import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fileKeyGuard } from "./auth/keyguard";
import { backupKey } from "./backup/crypto";
import { openDatabase } from "./db/client";

// Security checklist, section 7: the vault and its keys are readable only by Hearth's account.
// Linux and macOS only: Windows keeps the vault key with DPAPI and ignores these modes.
describe.skipIf(process.platform === "win32")("Hearth's own files", () => {
  it("security checklist: the database, its journal, the vault key and the backup key are owner-only", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "hearth-modes-"));
    const dataDir = path.join(root, "data");
    const keyDir = path.join(root, "keys");
    const db = path.join(dataDir, "hearth.db");
    const handle = openDatabase(db);
    handle.sqlite.exec("CREATE TABLE t (x); INSERT INTO t VALUES (1);");
    await fileKeyGuard(keyDir).seal(Buffer.alloc(32, 1));
    backupKey(keyDir);
    const mode = (p: string) => statSync(p).mode & 0o777;
    try {
      expect(mode(dataDir)).toBe(0o700);
      expect(mode(db)).toBe(0o600);
      expect(mode(`${db}-wal`)).toBe(0o600);
      expect(mode(keyDir)).toBe(0o700);
      expect(mode(path.join(keyDir, "vault.key"))).toBe(0o600);
      expect(mode(path.join(keyDir, "backup.key"))).toBe(0o600);
    } finally {
      handle.sqlite.close();
    }
  });
});
