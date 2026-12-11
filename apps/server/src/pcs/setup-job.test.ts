import { describe, expect, it } from "vitest";
import { setupJobRefusal } from "./setup-job";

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
