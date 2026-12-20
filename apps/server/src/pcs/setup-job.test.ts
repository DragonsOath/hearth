import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  aiSignIns,
  setupJobRefusal,
  setupJobSocketRefusal,
  signInsLeftMessage,
  signInsSince,
} from "./setup-job";

describe("setup-job refusals (Professional Installer, 12-10)", () => {
  it("refuses AI sign-ins, the Ollama setting and Ember's Browser", () => {
    for (const [m, u] of [
      ["POST", "/api/agent/claude/sign-in"],
      ["POST", "/api/agent/claude/sign-in/abc123/code"],
      ["POST", "/api/agent/providers/codex/connect"],
      ["POST", "/api/agent/providers/claude-code/connect?x=1"],
      ["PUT", "/api/engine/ollama"],
      ["post", "/api/engine/ollama/prepare"],
      ["POST", "/api/browser/owner"],
      ["POST", "/api/browser/owner/input/"],
      // Escaped addresses reach the same routes once decoded (12-19 security review).
      ["POST", "/api/agent/claude/%73ign-in"],
      ["POST", "/api/engine/ollama/%70repare"],
    ])
      expect(setupJobRefusal(m!, u!), `${m} ${u}`).toMatch(/setup job/);
  });

  it("lets everything else through", () => {
    for (const [m, u] of [
      ["GET", "/api/agent/claude/status"],
      ["GET", "/api/engine/ollama"],
      ["POST", "/api/agent/providers/claude-code/check"],
      ["GET", "/api/browser/state"],
      ["POST", "/api/services"],
      ["POST", "/api/agent/claude/sign-out"],
    ])
      expect(setupJobRefusal(m!, u!), `${m} ${u}`).toBeNull();
  });
});

describe("setup-job sockets and AI sign-ins (12-19)", () => {
  it("refuses the War Room terminal over the link, not its live updates", () => {
    expect(setupJobSocketRefusal("/api/engine/ws/term?project=p&engine=claude-code")).toMatch(
      /setup job/,
    );
    expect(setupJobSocketRefusal("/api/engine/ws/%74erm")).toMatch(/setup job/);
    expect(setupJobSocketRefusal("/api/engine/ws")).toBeNull();
  });

  it("sees Claude Code and Codex sign-ins and Ember's AI, and only new ones count", () => {
    const home = mkdtempSync(path.join(tmpdir(), "hearth-ai-"));
    const empty = aiSignIns({ home, env: {} });
    expect(empty).toEqual({});
    mkdirSync(path.join(home, ".claude"));
    writeFileSync(path.join(home, ".claude", ".credentials.json"), "{}");
    mkdirSync(path.join(home, "cx"));
    writeFileSync(path.join(home, "cx", "auth.json"), "{}");
    const now = aiSignIns({ home, env: { CODEX_HOME: path.join(home, "cx") }, operator: "codex" });
    expect(Object.keys(now).sort()).toEqual(["Claude Code", "Codex", "Ember's AI connection"]);
    expect(signInsSince(empty, now).sort()).toEqual([
      "Claude Code",
      "Codex",
      "Ember's AI connection",
    ]);
    // One that was there before the job (the owner's own) never stops the hand-over.
    expect(signInsSince(now, now)).toEqual([]);
    expect(signInsLeftMessage(["Claude Code", "Codex"])).toMatch(
      /Claude Code and Codex were signed in on this PC.*\/logout.*codex logout/,
    );
  });
});
