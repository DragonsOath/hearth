import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations, type DbHandle } from "../db/client";
import { scrubNeeded, scrubStored, scrubStoredOnce } from "./scrub-stored";
import { SecretMasker } from "./secret-mask";

// Made-up values in the real formats (none of them works anywhere). Put together from pieces,
// so a secret scanner reading this file finds nothing shaped like a key.
const GEEK = ["Zq7Lm2Xv", "9TbN4kRp", "8WcY3hJd", "6FsA1gUe"].join("");
const SCENE = ["4f9c2a7d", "1e8b3a6c", "5d0f9e2b", "7a4c1d8e"].join("");
const PROWLARR = ["b3f1c9e2", "7a5d4860", "912fe3c4", "7d8a6b05"].join("");

const handles: DbHandle[] = [];
afterEach(() => {
  for (const h of handles.splice(0)) h.close();
});

/** A database holding the conversation as it was kept on 12-25, before the mask existed. */
async function leaked() {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  handles.push(handle);
  const { sqlite } = handle;
  const at = "2026-12-25T15:00:00.000Z";
  sqlite
    .prepare(
      "INSERT INTO conversations (id, source, title, status, created_at, updated_at) VALUES (?,?,?,?,?,?)",
    )
    .run("c1", "app", "Prowlarr indexers failing", "idle", at, at);
  const say = sqlite.prepare(
    "INSERT INTO conversation_messages (conversation_id, role, text, at, evidence, meta) VALUES (?,?,?,?,?,?)",
  );
  say.run("c1", "you", "why are my prowlarr indexers failing?", at, null, null);
  say.run(
    "c1",
    "agent",
    `NZBgeek answers 429. The failing request was https://api.nzbgeek.info/api?t=search&apikey=${GEEK}&q=dune [C1]`,
    at,
    JSON.stringify([
      {
        id: "C1",
        label: "Prowlarr history",
        detail: `https://www.scenetime.com/download.php/18/x.torrent?passkey=${SCENE}`,
      },
    ]),
    JSON.stringify({ mode: "ai", model: "claude-opus", tokens: 5200 }),
  );
  // The same key again where nothing names it, and the vault's key bare.
  say.run(
    "c1",
    "agent",
    `The key ${GEEK} is rate limited; Prowlarr's own is ${PROWLARR}.`,
    at,
    null,
    null,
  );
  say.run(
    "c1",
    "agent",
    "Sonarr's queue has 3 items; torrent 3b1a7c0e9f2d4b6a8c0e1f3a5b7c9d1e3f5a7b9c is stalled.",
    at,
    null,
    null,
  );
  sqlite
    .prepare(
      "INSERT INTO conversation_activity (conversation_id, message_id, kind, label, status, detail, at) VALUES (?,?,?,?,?,?,?)",
    )
    .run("c1", 1, "tool", "Read Prowlarr's history", "done", `X-Api-Key: ${PROWLARR}`, at);
  sqlite
    .prepare("INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?,?,?,?,?)")
    .run(
      at,
      "agent",
      "ember-command",
      "Ember (Lair)",
      JSON.stringify({
        command: `curl -s "http://prowlarr:9696/api/v1/history?apikey=${PROWLARR}"`,
        kind: "read",
        outcome: "ran",
      }),
    );
  sqlite
    .prepare("INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?,?,?,?,?)")
    .run(at, "you", "Signed in", "session", JSON.stringify({ method: "passkey" }));
  return handle;
}

const everything = (handle: DbHandle) =>
  JSON.stringify(
    ["conversations", "conversation_messages", "conversation_activity", "audit_log"].map((t) =>
      handle.sqlite.prepare(`SELECT * FROM ${t}`).all(),
    ),
  );

const mask = async () => {
  const m = new SecretMasker();
  m.configure(async () => [{ value: PROWLARR, label: "Prowlarr key" }]);
  await m.fresh();
  return m;
};

describe("cleaning keys out of what Hearth stored", () => {
  it("hides them in messages, evidence, steps and the audit log; deletes nothing", async () => {
    const handle = await leaked();
    const m = await mask();
    const count = (t: string) =>
      (handle.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    const before = {
      messages: count("conversation_messages"),
      steps: count("conversation_activity"),
      audit: count("audit_log"),
    };
    expect(scrubNeeded(handle.sqlite, m).rows).toBe(4);
    // Counting changed nothing.
    expect(everything(handle)).toContain(GEEK);

    const result = scrubStored(handle.sqlite, m);
    const after = everything(handle);
    for (const key of [GEEK, SCENE, PROWLARR]) expect(after).not.toContain(key);
    expect(result.tables).toEqual({
      conversation_messages: 2,
      conversation_activity: 1,
      audit_log: 1,
    });
    expect(result.hidden).toBeGreaterThanOrEqual(6);
    // Every row is still there, and the ones with nothing in them are untouched.
    expect({
      messages: count("conversation_messages"),
      steps: count("conversation_activity"),
      audit: count("audit_log"),
    }).toEqual(before);
    const texts = handle.sqlite
      .prepare("SELECT text, evidence, meta FROM conversation_messages ORDER BY id")
      .all() as {
      text: string;
      evidence: string | null;
      meta: string | null;
    }[];
    expect(texts[0]!.text).toBe("why are my prowlarr indexers failing?");
    expect(texts[1]!.text).toBe(
      "NZBgeek answers 429. The failing request was https://api.nzbgeek.info/api?t=search&apikey=[hidden]&q=dune [C1]",
    );
    expect(JSON.parse(texts[1]!.evidence!)).toEqual([
      {
        id: "C1",
        label: "Prowlarr history",
        detail: "https://www.scenetime.com/download.php/18/x.torrent?passkey=[hidden]",
      },
    ]);
    // Nothing was hidden in it, so it is byte for byte what it was.
    expect(texts[1]!.meta).toBe(JSON.stringify({ mode: "ai", model: "claude-opus", tokens: 5200 }));
    // The key named in one message is hidden where another has it bare; the vault's by its name.
    expect(texts[2]!.text).toBe(
      "The key [hidden] is rate limited; Prowlarr's own is [hidden: Prowlarr key].",
    );
    expect(texts[3]!.text).toContain("3b1a7c0e9f2d4b6a8c0e1f3a5b7c9d1e3f5a7b9c");
    const audit = handle.sqlite.prepare("SELECT detail FROM audit_log ORDER BY id").all() as {
      detail: string;
    }[];
    expect(JSON.parse(audit[0]!.detail)).toMatchObject({
      command: 'curl -s "http://prowlarr:9696/api/v1/history?apikey=[hidden: Prowlarr key]"',
      outcome: "ran",
    });
    expect(audit[1]!.detail).toBe(JSON.stringify({ method: "passkey" }));
    // A second run finds nothing left.
    expect(scrubStored(handle.sqlite, m).rows).toBe(0);
  });

  it("runs once: a backup first, then the clean-up, then a line in the audit log", async () => {
    const handle = await leaked();
    const m = await mask();
    const order: string[] = [];
    const backup = async () => {
      // The backup is taken while the text is still as it was.
      order.push(everything(handle).includes(GEEK) ? "backup of the old text" : "backup too late");
      return { ok: true, detail: "Backed up.", file: "hearth-2026-12-25.db" };
    };
    const result = await scrubStoredOnce(handle, { backup, mask: m });
    expect(order).toEqual(["backup of the old text"]);
    expect(result?.rows).toBeGreaterThan(0);
    expect(everything(handle)).not.toContain(GEEK);
    const said = handle.sqlite
      .prepare("SELECT action, detail FROM audit_log WHERE target='secret-mask'")
      .all() as { action: string; detail: string }[];
    expect(said).toHaveLength(1);
    expect(said[0]!.action).toMatch(
      /^Hid \d+ keys or passwords in \d+ stored messages and records$/,
    );
    expect(said[0]!.detail).toContain("hearth-2026-12-25.db");
    expect(said[0]!.detail).not.toContain(GEEK);
    // Marked done: the next start does nothing, and makes no backup.
    expect(await scrubStoredOnce(handle, { backup, mask: m })).toBeUndefined();
    expect(order).toHaveLength(1);
  });

  it("touches nothing when the backup fails, and tries again at the next start", async () => {
    const handle = await leaked();
    const m = await mask();
    const was = everything(handle);
    const said: string[] = [];
    const failed = await scrubStoredOnce(handle, {
      backup: async () => ({ ok: false, detail: "The disk is full." }),
      mask: m,
      log: (line) => said.push(line),
    });
    expect(failed).toBeUndefined();
    expect(everything(handle)).toBe(was);
    expect(said[0]).toContain("The disk is full.");
    const again = await scrubStoredOnce(handle, {
      backup: async () => ({ ok: true, detail: "Backed up." }),
      mask: m,
    });
    expect(again?.rows).toBeGreaterThan(0);
  });

  it("makes no backup when there is nothing to hide", async () => {
    const handle = openDatabase(":memory:");
    await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
    handles.push(handle);
    let backups = 0;
    const r = await scrubStoredOnce(handle, {
      backup: async () => {
        backups++;
        return { ok: true, detail: "" };
      },
      mask: await mask(),
    });
    expect(r?.rows).toBe(0);
    expect(backups).toBe(0);
  });
});
