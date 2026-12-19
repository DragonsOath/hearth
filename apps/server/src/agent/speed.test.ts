/**
 * The Lair shows and speaks an answer as it is written (12-19): the provider passes the first
 * words on within about a second of the AI writing them, not when the whole answer is done.
 * (The War Room's own check is engine/speed.test.ts.)
 */
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { claudeCodeProvider } from "./providers";

const MAX_OVERHEAD_MS = 1000;
const THINK_MS = 300;
const REST_MS = 2500;

describe("the Lair passes the answer on as it is written", () => {
  // The stand-in is a shell script: Windows would need a shell to start it (CI runs on Linux).
  it.skipIf(process.platform === "win32")(
    "gives the first words long before the answer is complete",
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "lair-speed-"));
      const js = path.join(dir, "fake.cjs");
      writeFileSync(
        js,
        `const say = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
process.stdin.resume();
process.stdin.on("end", () => setTimeout(() => {
  say({ type: "system", subtype: "init", session_id: "s" });
  say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "First words. " } } });
  setTimeout(() => {
    say({ type: "result", subtype: "success", result: "First words. The rest.", num_turns: 1 });
    process.exit(0);
  }, ${REST_MS});
}, ${THINK_MS}));`,
      );
      const bin = path.join(dir, "claude");
      writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
      chmodSync(bin, 0o755);
      const provider = claudeCodeProvider(bin);
      const t0 = performance.now();
      let first = 0;
      const reply = await provider.run({
        system: "test",
        prompt: "hello",
        mcpUrl: "http://127.0.0.1:1/mcp",
        key: "k",
        timeoutMs: 20_000,
        onText: () => {
          first ||= performance.now() - t0;
        },
      } as Parameters<typeof provider.run>[0]);
      const full = performance.now() - t0;
      expect(reply.text).toBe("First words. The rest.");
      expect(first).toBeGreaterThan(0);
      // The first words arrive about THINK_MS in (plus the program's start), not at the end.
      expect(first).toBeLessThan(THINK_MS + MAX_OVERHEAD_MS);
      expect(full - first).toBeGreaterThan(REST_MS - 500);
    },
    20_000,
  );
});
