import { describe, expect, it } from "vitest";
import { commandGate } from "./command-gate";

// F20: Codex gets the same hook as Claude Code (Codex 0.17x reads Claude Code's PreToolUse format
// and runs it under danger-full-access too: checked against the real Codex, 12-21).
describe("the command gate's arguments", () => {
  it("nothing is added before Hearth configures it; then Claude Code and Codex get the same hook", () => {
    commandGate.configure(undefined);
    expect(commandGate.codexArgs()).toEqual([]);
    expect(commandGate.runEnv({ label: "x" }).env).toEqual({});
    commandGate.configure({
      url: () => "http://127.0.0.1:7999",
      hookScript: "C:/Hearth data/ember-command-hook.cjs",
      node: "C:/Program Files/nodejs/node.exe",
      askLevel: () => "strict",
      protectedPaths: () => [],
      denyRules: () => ["Read(//c/hearth/**)"],
      audit: async () => undefined,
    });
    try {
      const args = commandGate.codexArgs();
      expect(args[0]).toBe("--dangerously-bypass-hook-trust");
      expect(args[2]).toMatch(
        /^hooks\.PreToolUse=\[\{matcher="\^Bash\$",hooks=\[\{type="command",command="/,
      );
      // The paths survive TOML quoting (spaces and backslashes).
      expect(args[2]).toContain(
        String.raw`command="\"C:/Program Files/nodejs/node.exe\" \"C:/Hearth data/ember-command-hook.cjs\""`,
      );
      const s = commandGate.settings() as { permissions: { deny: string[] }; hooks: object };
      expect(s.permissions.deny).toEqual(["Read(//c/hearth/**)"]);
      expect(JSON.stringify(s.hooks)).toContain("ember-command-hook.cjs");
      const run = commandGate.runEnv({ label: "x" });
      expect(run.env.DC_HOOK_URL).toBe("http://127.0.0.1:7999/api/agent/command-check");
      run.release();
    } finally {
      commandGate.configure(undefined);
    }
  });
});
