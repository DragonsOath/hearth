import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WarmPool } from "./warm";

/** A stand-in Claude Code: answers each stream-json message, saying which process answered. */
const fake = path.join(mkdtempSync(path.join(tmpdir(), "warm-")), "fake-claude.cjs");
writeFileSync(
  fake,
  `const rl = require("readline").createInterface({ input: process.stdin });
let n = 0;
const sid = process.argv.includes("--resume") ? process.argv[process.argv.indexOf("--resume") + 1] : "s-" + process.pid;
rl.on("line", (l) => {
  const m = JSON.parse(l);
  n++;
  const say = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
  say({ type: "system", subtype: "init", session_id: sid });
  say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "hi" } } });
  say({ type: "result", subtype: "success", result: process.pid + ":" + n + ":" + m.message.content[0].text, session_id: sid });
});`,
);

const start = () => ({
  binary: process.execPath,
  args: [fake],
  cwd: tmpdir(),
  env: process.env,
});
const pools: WarmPool[] = [];
afterEach(() => pools.splice(0).forEach((p) => p.stopAll()));

async function ask(pool: WarmPool, key: string, resume: string | null, text: string) {
  const events: Record<string, unknown>[] = [];
  const t = pool.ask(key, resume, start, text, {
    onEvent: (ev) => events.push(ev),
    onRaw: () => undefined,
  });
  const r = await t.done;
  const result = events.find((e) => e.type === "result")!;
  const [pid, n] = String(result.result).split(":");
  return { ...r, pid, n: Number(n), session: String(result.session_id), events };
}

describe("warm AI sessions", () => {
  it("answers the next message of a conversation from the same running process", async () => {
    const pool = new WarmPool();
    pools.push(pool);
    const a = await ask(pool, "k", null, "first");
    expect(a.ended).toBe(false);
    expect(a.events.some((e) => e.type === "stream_event")).toBe(true);
    const b = await ask(pool, "k", a.session, "second");
    expect(b.pid).toBe(a.pid);
    expect(b.n).toBe(2);
    expect(pool.size).toBe(1);
  });

  it("starts a fresh process for other settings, another conversation, or one it missed", async () => {
    const pool = new WarmPool();
    pools.push(pool);
    const a = await ask(pool, "opus", null, "one");
    // Other settings (another model): its own process.
    const b = await ask(pool, "haiku", a.session, "two");
    expect(b.pid).not.toBe(a.pid);
    // Back on the first settings: that process missed "two", so a fresh one reads the saved talk.
    const c = await ask(pool, "opus", b.session, "three");
    expect(c.pid).not.toBe(a.pid);
    expect(c.n).toBe(1);
    // A different conversation on the same settings: fresh too.
    const d = await ask(pool, "opus", "someone-else", "four");
    expect(d.pid).not.toBe(c.pid);
  });

  it("stops by itself when idle, and keeps no more than its limit", async () => {
    const pool = new WarmPool({ idleMs: 50, max: 1 });
    pools.push(pool);
    await ask(pool, "a", null, "x");
    await ask(pool, "b", null, "y");
    expect(pool.size).toBe(1);
    await new Promise((r) => setTimeout(r, 400));
    expect(pool.size).toBe(0);
  });

  it("forgets a conversation continued elsewhere (Remote Control)", async () => {
    const pool = new WarmPool();
    pools.push(pool);
    const a = await ask(pool, "k", null, "one");
    pool.forget(a.session);
    const b = await ask(pool, "k", a.session, "two");
    expect(b.pid).not.toBe(a.pid);
  });
});
