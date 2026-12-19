/**
 * Hearth must be as fast as the same AI used directly (12-19, the owner: "Hearth may add at most
 * about 1 second", "add this as an automated test that fails if Hearth's overhead grows past it").
 *
 * A stand-in AI with a fixed start-up time and a fixed thinking time is asked the same message
 * directly and through the War Room. The War Room's first word may come at most about a second
 * after the direct one; a second message in the same conversation (the warm session) must not
 * pay the start-up again, so it comes sooner than the direct run.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ClaudeCode, type RunOptions, type Runner } from "./runners";
import { Engine } from "./service";

/** The pass mark: Hearth's added time before the first word. */
const MAX_OVERHEAD_MS = 1000;
const STARTUP_MS = 700;
const THINK_MS = 300;

const dir = mkdtempSync(path.join(tmpdir(), "hearth-speed-"));
const script = path.join(dir, "fake-ai.cjs");
writeFileSync(
  script,
  `// A stand-in Claude Code: starts in ${STARTUP_MS} ms, then answers each message after ${THINK_MS} ms.
const streaming = process.argv.includes("--input-format");
const say = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const answer = (text, done) => setTimeout(() => {
  say({ type: "system", subtype: "init", session_id: "speed-session", model: "stand-in" });
  say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "First words. " } } });
  setTimeout(() => {
    say({ type: "assistant", message: { content: [{ type: "text", text: "First words. Then the rest." }] } });
    say({ type: "result", subtype: "success", result: "First words. Then the rest.", session_id: "speed-session", num_turns: 1 });
    done();
  }, 50);
}, ${THINK_MS});
const begin = Date.now();
const ready = new Promise((r) => setTimeout(r, ${STARTUP_MS}));
if (streaming) {
  require("readline").createInterface({ input: process.stdin }).on("line", (l) => ready.then(() => answer(JSON.parse(l), () => {})));
} else {
  let input = "";
  process.stdin.on("data", (d) => (input += d));
  process.stdin.on("end", () => ready.then(() => answer(input, () => process.exit(0))));
}`,
);

/** Claude Code's runner, with the stand-in in place of the claude program. */
class StandIn extends ClaudeCode {
  constructor() {
    super(process.execPath);
  }
  protected override build(o: RunOptions): string[] {
    return [script, ...super.build(o)];
  }
}

/** The same stand-in, run directly: milliseconds to its first word. */
function direct(): Promise<number> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const c = spawn(process.execPath, [script, "-p"], { stdio: ["pipe", "pipe", "ignore"] });
    let buf = "";
    c.stdout.on("data", (d: Buffer) => {
      buf += d.toString();
      if (buf.includes('"text_delta"')) {
        resolve(performance.now() - t0);
        c.kill();
      }
    });
    c.stdin.end("hello");
  });
}

const SCHEMA = [
  ...readFileSync(path.join(__dirname, "../../drizzle/0054_engine.sql"), "utf8").split(
    "--> statement-breakpoint",
  ),
  ...readFileSync(path.join(__dirname, "../../drizzle/0062_project_color.sql"), "utf8")
    .split("--> statement-breakpoint")
    .filter((s) => s.includes("`engine_")),
].join("\n");

const engines: Engine[] = [];
afterEach(() => {
  while (engines.length) engines.pop()!.stop();
});

describe("Hearth adds at most about a second (War Room)", () => {
  it("gives the first word within a second of the AI run directly, and sooner when warm", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec(SCHEMA);
    const e = new Engine({
      db,
      dataDir: dir,
      workspaces: path.join(dir, "projects"),
      session: async () => ({}),
      cookieName: "dc_session",
      fakeRunner: true,
    });
    engines.push(e);
    const runners = (e.queue as unknown as { runners: Record<string, Runner> }).runners;
    runners["claude-code"] = new StandIn();
    const firstWord: number[] = [];
    let t0 = 0;
    const send = e["send"].bind(e);
    e["send"] = (ev: Record<string, unknown>) => {
      if (ev.type === "delta" && firstWord.length < turns) firstWord.push(performance.now() - t0);
      send(ev);
    };
    let turns = 0;
    const ask = async (text: string) => {
      turns += 1;
      t0 = performance.now();
      await e.request({ text, project: "sandbox", engine: "claude-code" });
      const end = Date.now() + 10_000;
      while (firstWord.length < turns && Date.now() < end)
        await new Promise((r) => setTimeout(r, 5));
      // Let the answer finish before the next message.
      while (e.queue.running.size && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    };
    e.start();
    const directMs = await direct();
    await ask("first message");
    await ask("second message");
    expect(firstWord).toHaveLength(2);
    const [cold, warm] = firstWord as [number, number];
    // A new conversation: Hearth's own work on top of the AI's start-up is at most a second.
    expect(cold - directMs).toBeLessThan(MAX_OVERHEAD_MS);
    // The next message reuses the running AI: no start-up, so it beats the direct run.
    expect(warm).toBeLessThan(directMs);
  }, 30_000);
});
