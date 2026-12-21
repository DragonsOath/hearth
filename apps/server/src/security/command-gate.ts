import { randomBytes, randomUUID } from "node:crypto";
import {
  classifyCommand,
  decideCommand,
  type AskLevel,
  type CommandKind,
} from "../agent/command-check";

/**
 * Security checklist F20 part A and F21 (docs/design/EMBER_COMMAND_CHECKS.md). Every Claude Code
 * run Hearth starts (the Lair and the War Room alike) carries the same settings: the secret deny
 * rules, and a PreToolUse hook that sends each shell command to Hearth before it runs. Hearth
 * decides by the owner's ask level; a command that needs the owner waits for Allow or Decline.
 * The hook fails closed: no token, no answer, or Hearth unreachable means the command does not run.
 */

export interface GateConfig {
  /** Where the hook reaches this Hearth on this machine (known once it is listening). */
  url: () => string | undefined;
  /** The hook script Hearth wrote (HOOK_SCRIPT). */
  hookScript: string;
  /** The node that runs it. */
  node: string;
  askLevel: () => AskLevel;
  protectedPaths: () => string[];
  /** Claude Code's deny rules for Hearth's own files (agent/providers.ts secretDenyRules). */
  denyRules: () => string[];
  audit: (entry: {
    command: string;
    kind: CommandKind;
    outcome: string;
    run: string;
  }) => Promise<void>;
  /** Something is waiting for the owner (the web shows it). */
  changed?: () => void;
  /** How long a held command waits for the owner. */
  waitMs?: number;
}

export interface PendingCommand {
  id: string;
  command: string;
  kind: CommandKind;
  why: string;
  run: string;
  at: string;
}

const WAIT_MS = 10 * 60_000;

class CommandGate {
  private cfg?: GateConfig;
  private readonly runs = new Map<string, { projectDir?: string; label: string }>();
  private readonly pending = new Map<
    string,
    PendingCommand & { resolve: (allow: boolean) => void }
  >();

  configure(cfg: GateConfig | undefined): void {
    this.cfg = cfg;
  }

  get enabled(): boolean {
    return Boolean(this.cfg);
  }

  /** Claude Code's --settings additions for a run Hearth starts. */
  settings(): Record<string, unknown> {
    if (!this.cfg) return {};
    // JSON quoting: quotes and backslashes in a path both escaped.
    const q = (s: string) => JSON.stringify(s);
    return {
      permissions: { deny: this.cfg.denyRules() },
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              {
                type: "command",
                command: `${q(this.cfg.node)} ${q(this.cfg.hookScript)}`,
                // Seconds: long enough for the owner to answer a held command.
                timeout: Math.ceil((this.cfg.waitMs ?? WAIT_MS) / 1000) + 60,
              },
            ],
          },
        ],
      },
    };
  }

  /**
   * Codex's arguments for the same hook (Codex 0.17x takes Claude Code's PreToolUse format, and
   * runs it under danger-full-access too; checked 12-21). The hook is passed for this run only, so
   * Codex's own trust store doesn't know it: Hearth wrote and vets it, so trust is given for this
   * run. Codex reads a project's own hooks only in a folder the owner marked as trusted.
   */
  codexArgs(): string[] {
    if (!this.cfg) return [];
    const command = `${JSON.stringify(this.cfg.node)} ${JSON.stringify(this.cfg.hookScript)}`;
    const timeout = Math.ceil((this.cfg.waitMs ?? WAIT_MS) / 1000) + 60;
    return [
      "--dangerously-bypass-hook-trust",
      "-c",
      `hooks.PreToolUse=[{matcher="^Bash$",hooks=[{type="command",command=${JSON.stringify(command)},timeout=${timeout}}]}]`,
    ];
  }

  /** A run's environment (its one-time token) and how to end it. */
  runEnv(o: { projectDir?: string; label: string }): {
    env: Record<string, string>;
    release: () => void;
  } {
    const url = this.cfg?.url();
    // Not listening yet: no token, so the hook refuses every command (fails closed).
    if (!this.cfg || !url) return { env: {}, release: () => undefined };
    const token = randomBytes(24).toString("base64url");
    this.runs.set(token, o);
    return {
      env: { DC_HOOK_URL: `${url}/api/agent/command-check`, DC_RUN_TOKEN: token },
      release: () => {
        this.runs.delete(token);
      },
    };
  }

  /** The hook's question: may this command run? */
  async check(
    token: string | undefined,
    command: string,
  ): Promise<{ allow: boolean; reason: string }> {
    const run = token ? this.runs.get(token) : undefined;
    if (!this.cfg || !run)
      return { allow: false, reason: "This command didn't come from a run Hearth started." };
    const kind = classifyCommand(command, {
      projectDir: run.projectDir,
      protectedPaths: this.cfg.protectedPaths(),
    });
    const d = decideCommand(kind, this.cfg.askLevel());
    const audit = (outcome: string) =>
      this.cfg!.audit({ command: command.slice(0, 500), kind, outcome, run: run.label }).catch(
        () => undefined,
      );
    if (d.action === "allow") {
      await audit("ran");
      return { allow: true, reason: "" };
    }
    if (d.action === "deny") {
      await audit("refused");
      return { allow: false, reason: d.why };
    }
    // Held for the owner.
    const id = randomUUID();
    const allowed = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => this.finish(id, false), this.cfg!.waitMs ?? WAIT_MS);
      this.pending.set(id, {
        id,
        command: command.slice(0, 2000),
        kind,
        why: d.why,
        run: run.label,
        at: new Date().toISOString(),
        resolve: (allow) => {
          clearTimeout(timer);
          resolve(allow);
        },
      });
      this.cfg!.changed?.();
    });
    await audit(allowed ? "allowed by you" : "declined");
    return allowed
      ? { allow: true, reason: "" }
      : { allow: false, reason: "The owner declined this command, or didn't answer in time." };
  }

  list(): PendingCommand[] {
    return [...this.pending.values()].map(({ resolve: _r, ...p }) => p);
  }

  /** The owner's answer. False when there was nothing waiting with that id. */
  decide(id: string, allow: boolean): boolean {
    return this.finish(id, allow);
  }

  private finish(id: string, allow: boolean): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    this.pending.delete(id);
    p.resolve(allow);
    this.cfg?.changed?.();
    return true;
  }
}

export const commandGate = new CommandGate();

/**
 * The hook Claude Code runs before each shell command (CommonJS, no dependencies). It asks Hearth
 * and prints Claude Code's PreToolUse answer. Anything going wrong is a "deny".
 */
export const HOOK_SCRIPT = `const http = require("http");
let input = "";
const out = (decision, reason) => {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } }));
  process.exit(0);
};
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  let command = "";
  try { command = String((JSON.parse(input).tool_input || {}).command || ""); } catch {}
  const url = process.env.DC_HOOK_URL, token = process.env.DC_RUN_TOKEN;
  if (!url || !token) return out("deny", "Hearth didn't start this run, so it can't check this command.");
  const req = http.request(url, { method: "POST", headers: { "content-type": "application/json", "x-hearth-run": token }, timeout: 11 * 60 * 1000 }, (res) => {
    let body = "";
    res.on("data", (d) => (body += d));
    res.on("end", () => {
      let r = {};
      try { r = JSON.parse(body); } catch {}
      if (r.allow === true) out("allow", "Hearth allowed it.");
      else out("deny", r.reason || "Hearth did not allow this command.");
    });
  });
  req.on("timeout", () => { req.destroy(); out("deny", "No answer in time."); });
  req.on("error", () => out("deny", "Hearth could not be reached to check this command."));
  req.end(JSON.stringify({ command }));
});
`;
