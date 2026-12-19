import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { VoicePack } from "./pack";

/** A stand-in voice helper: answers "speak" with a little silence, slowly enough to overlap. */
function fakePack() {
  const root = mkdtempSync(path.join(tmpdir(), "pack-"));
  const recipe = path.join(root, "recipe");
  const dir = path.join(root, "pack");
  for (const d of [recipe, dir]) mkdirSync(d, { recursive: true });
  const lock = '{"lockfileVersion":3}';
  writeFileSync(path.join(recipe, "package-lock.json"), lock);
  const hash = createHash("sha256").update(lock).digest("hex").slice(0, 16);
  writeFileSync(path.join(dir, "ready.json"), JSON.stringify({ recipe: hash }));
  const runner = path.join(root, "runner.cjs");
  writeFileSync(
    runner,
    `process.on("message", (m) => setTimeout(() => process.send({ id: m.id, ok: true, audio: Buffer.alloc(8), rate: 24000 }), 30));`,
  );
  return new VoicePack(dir, { recipe, runner });
}

describe("the built-in voice's helper", () => {
  it("speaks straight after being stopped (12-19: the old helper's exit cancelled the new request)", async () => {
    const pack = fakePack();
    await new Promise((r) => setTimeout(r, 100)); // reads its ready marker
    expect(pack.state().state).toBe("ready");
    await pack.synthesize("one", "af_heart");
    pack.close(); // "free memory now"
    const again = await pack.synthesize("two", "af_heart");
    expect(again.rate).toBe(24000);
    pack.close();
  });

  it("tells a request in progress that the helper was stopped", async () => {
    const pack = fakePack();
    await new Promise((r) => setTimeout(r, 100));
    const pending = pack.synthesize("cut off", "af_heart");
    pack.close();
    await expect(pending).rejects.toThrow("The voice helper stopped.");
  });
});
