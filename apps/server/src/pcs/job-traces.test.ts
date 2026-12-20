import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { Auth } from "../auth/service";
import { openDatabase, runMigrations, type DbHandle } from "../db/client";
import * as t from "../db/schema";
import { Pcs } from "./hub";

/**
 * After a setup job (Professional Installer, 12-19): your Hearth lists what it kept from the job
 * (chats, the job's messages in older chats, memories, saved sessions), ticks what mentions the
 * PC, and deletes for good only what the owner picks. Removing an offline setup-job PC offers the
 * same list.
 */

const migrations = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "drizzle");
const open: DbHandle[] = [];
afterEach(() => {
  for (const h of open.splice(0)) h.close();
});

async function hub() {
  const handle = openDatabase(":memory:");
  open.push(handle);
  await runMigrations(handle, migrations);
  const db = handle.db;
  const before = new Date(Date.now() - 86_400_000).toISOString();
  const joined = new Date(Date.now() - 3_600_000).toISOString();
  const now = new Date().toISOString();
  await db.insert(t.pcs).values({
    id: "pc-9",
    name: "Customer-PC",
    tokenHash: "x",
    joinedAt: joined,
    setupJob: true,
  });
  await db.insert(t.conversations).values([
    {
      id: "job",
      source: "app",
      title: "Plex for Customer-PC",
      status: "idle",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "mine",
      source: "app",
      title: "My backups",
      status: "idle",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "lair",
      source: "app",
      title: "Ember",
      status: "idle",
      createdAt: before,
      updatedAt: now,
    },
    {
      id: "busy",
      source: "app",
      title: "Still answering",
      status: "working",
      createdAt: now,
      updatedAt: now,
    },
  ]);
  await db.insert(t.conversationMessages).values([
    { conversationId: "lair", role: "you", text: "Last week", at: before },
    { conversationId: "lair", role: "you", text: "Install Jellyfin on Customer-PC", at: now },
    {
      conversationId: "job",
      role: "agent",
      text: "Done",
      at: now,
      meta: { steps: ["/api/on/pc-9/apps"] },
    },
  ]);
  await db.insert(t.memoryEntries).values([
    {
      id: "m1",
      kind: "journal",
      title: "Plex set up",
      body: "",
      happenedAt: now,
      source: "ai",
      machine: "Customer-PC",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "m2",
      kind: "note",
      title: "My own note",
      body: "",
      happenedAt: now,
      source: "you",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "m3",
      kind: "note",
      title: "Old and unrelated",
      body: "",
      happenedAt: before,
      source: "you",
      createdAt: before,
      updatedAt: before,
    },
  ]);
  await db.insert(t.memoryTranscripts).values([
    {
      id: "s1",
      client: "claude-code",
      title: "Customer job",
      machine: "Customer-PC",
      startedAt: now,
      createdAt: now,
    },
  ]);
  return {
    handle,
    pcs: new Pcs(handle, {} as Auth, mkdtempSync(path.join(tmpdir(), "pc-icons-"))),
  };
}

describe("what your Hearth keeps from a setup job", () => {
  it("removing an offline setup-job PC lists it, ticking what mentions the PC", async () => {
    const { pcs } = await hub();
    const traces = (await pcs.remove("pc-9"))!;
    expect(traces).not.toBeNull();
    const about = (rows: { id?: string; conversationId?: string; about: boolean }[]) =>
      Object.fromEntries(rows.map((r) => [r.id ?? r.conversationId, r.about]));
    expect(about(traces.conversations)).toEqual({ job: true, mine: false, busy: false });
    expect(traces.messages).toMatchObject([{ conversationId: "lair", about: true }]);
    expect(about(traces.memories)).toEqual({ m1: true, m2: false });
    expect(about(traces.sessions)).toEqual({ s1: true });
    expect(await pcs.list()).toEqual([]);
  });

  it("deletes what was picked for good, and skips a chat Ember is still answering in", async () => {
    const { handle, pcs } = await hub();
    const traces = (await pcs.remove("pc-9"))!;
    const r = await pcs.deleteJobTraces({
      conversations: ["job", "busy"],
      messages: traces.messages.flatMap((m) => m.ids),
      memories: ["m1"],
      sessions: ["s1"],
    });
    expect(r).toEqual({ deleted: 4, skipped: ["Still answering"] });
    const db = handle.db;
    expect((await db.select().from(t.conversations)).map((c) => c.id).sort()).toEqual([
      "busy",
      "lair",
      "mine",
    ]);
    expect((await db.select().from(t.conversationMessages)).map((m) => m.text)).toEqual([
      "Last week",
    ]);
    expect((await db.select().from(t.memoryEntries)).map((m) => m.id).sort()).toEqual(["m2", "m3"]);
    expect(await db.select().from(t.memoryRevisions)).toEqual([]);
    expect(await db.select().from(t.memoryTranscripts)).toEqual([]);
  });

  it("one of your own PCs offers nothing to delete", async () => {
    const { handle, pcs } = await hub();
    await handle.db.update(t.pcs).set({ setupJob: false });
    expect(await pcs.remove("pc-9")).toBeNull();
  });
});
