import { desc } from "drizzle-orm";
import type { AuditRecord } from "@dragon-control/core";
import type { Database } from "../db/client";
import { auditLog } from "../db/schema";
import { secretMask } from "../security/secret-mask";

export async function recordAudit(
  db: Database,
  entry: Omit<AuditRecord, "id" | "at">,
): Promise<void> {
  // The mask (security/secret-mask.ts): a command Ember typed, or an app's words in a detail,
  // is recorded without the keys in it.
  await db.insert(auditLog).values({
    ...entry,
    action: secretMask.text(entry.action),
    detail: entry.detail ? secretMask.deep(entry.detail) : null,
  });
}

export async function listAudit(db: Database, limit = 20): Promise<AuditRecord[]> {
  const rows = await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(limit);
  return rows.map((r) => ({ ...r, detail: r.detail ?? undefined }));
}
