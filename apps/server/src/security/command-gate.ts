import { randomBytes, randomUUID } from "node:crypto";
import type { PlainApproval } from "@dragon-control/core";
import {
  analyzeCommand,
  decideCommand,
  type AskLevel,
  type CommandContext,
  type CommandKind,
} from "../agent/command-check";
import { plainCommand } from "../agent/command-plain";

/**
 * Security checklist F20 part A and F21 (docs/design/EMBER_COMMAND_CHECKS.md). Every Claude Code
 * run Hearth starts (the Lair and the War Room alike) carries the same settings: the secret deny
 * rules, and a PreToolUse hook that sends each shell command to Hearth before it runs. Hearth
 * decides by the owner's ask level; a command that needs the owner waits for Allow or Decline.
 * The hook fails closed: no token, no answer, or Hearth unreachable means the command does not run.
 *
 * The owner is asked in plain words (12-25): what it will do, why, and an honest effect line. The
 * AI sends its own description with the command (the tool's description field, or a comment line
 * above the command); Hearth checks it against its own reading (agent/command-plain.ts) and the
 * effect line is always Hearth's. The code itself is kept, and shown only when asked for.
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
    plain: PlainApproval;
  }) => Promise<void>;
  /** Something is waiting for the owner (the web shows it). */
  changed?: () => void;
  /** A command now waits for the owner: tell them where they asked to be told (notifications). */
  held?: (pending: PendingCommand) => void;
  /** How long a held command waits for the owner. */
  waitMs?: number;
}

export interface PendingCommand {
  id: string;
  /** The code, kept for "Show the command". The plain words lead. */
  command: string;
  kind: CommandKind;
  /** Why Hearth is asking (the owner's ask level). */
  why: string;
  run: string;
  at: string;
  /** What it will do, why, and its honest effect, in plain words. */
  plain: PlainApproval;
}

/** What Hearth knows about a run it started. */
interface Run {
  projectDir?: string;
  label: string;
  /** The owner's request the run is working on (the approval's "why"). */
  task?: string;
  /** Where its shell is, when an allowed command moved it; `null` when Hearth couldn't follow. */
  cwd?: string | null;
}

const WAIT_MS = 10 * 60_000;

class CommandGate {
  private cfg?: GateConfig;
  private readonly runs = new Map<string, Run>();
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

  /** What Hearth reads a command against, for a run in this folder (its own folders stay protected). */
  context(projectDir?: string): CommandContext {
    return {
      ...(projectDir ? { projectDir } : {}),
      protectedPaths: this.cfg?.protectedPaths() ?? [],
    };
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
  runEnv(o: { projectDir?: string; label: string; task?: string }): {
    env: Record<string, string>;
    release: () => void;
  } {
    const url = this.cfg?.url();
    // Not listening yet: no token, so the hook refuses every command (fails closed).
    if (!this.cfg || !url) return { env: {}, release: () => undefined };
    const token = randomBytes(24).toString("base64url");
    this.runs.set(token, { ...o });
    return {
      env: { DC_HOOK_URL: `${url}/api/agent/command-check`, DC_RUN_TOKEN: token },
      release: () => {
        this.runs.delete(token);
      },
    };
  }

  /**
   * The hook's question: may this command run? `description` is the AI's own plain words for it
   * (shown to the owner only after Hearth checked them against the command itself).
   */
  async check(
    token: string | undefined,
    command: string,
    description?: string,
  ): Promise<{ allow: boolean; reason: string }> {
    const run = token ? this.runs.get(token) : undefined;
    if (!this.cfg || !run)
      return { allow: false, reason: "This command didn't come from a run Hearth started." };
    const analysis = analyzeCommand(command, {
      projectDir: run.projectDir,
      protectedPaths: this.cfg.protectedPaths(),
      ...(run.cwd !== undefined ? { cwd: run.cwd } : {}),
    });
    const { kind } = analysis;
    const plain = plainCommand(analysis, command, {
      ...(description ? { description } : {}),
      ...(run.task ? { task: run.task } : {}),
    });
    const d = decideCommand(kind, this.cfg.askLevel());
    const audit = (outcome: string) =>
      this.cfg!.audit({
        command: command.slice(0, 500),
        kind,
        outcome,
        run: run.label,
        plain,
      }).catch(() => undefined);
    // It runs: remember where it leaves the shell, so the next command is read from there.
    const ran = () => {
      run.cwd = analysis.cwd;
    };
    if (d.action === "allow") {
      ran();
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
      const held: PendingCommand = {
        id,
        command: command.slice(0, 2000),
        kind,
        why: d.why,
        run: run.label,
        at: new Date().toISOString(),
        plain,
      };
      this.pending.set(id, {
        ...held,
        resolve: (allow) => {
          clearTimeout(timer);
          resolve(allow);
        },
      });
      this.cfg!.changed?.();
      try {
        this.cfg!.held?.(held);
      } catch {
        // A notice that couldn't be sent never holds up the question itself.
      }
    });
    if (allowed) ran();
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
 * Told to every agent with a shell (Claude Code, Codex, Ollama through Claude Code; the Lair, the
 * War Room and a Council's outside action alike): each command carries plain words for the owner.
 * Claude Code's shell tool has a description field; a tool without one (Codex) puts the words on
 * a comment line above the command, which the gate reads the same way.
 */
export const COMMAND_WORDS_NOTE =
  'Hearth checks each shell command before it runs, and the owner may be asked to allow it. The owner is not a programmer and sees your description, not the code, so every shell command needs one: what it does and to what, in plain everyday words, with the real names of the apps and files (for example: "Read FlareSolverr\'s log from the last day to count solved and failed challenges"). If it changes, restarts, stops or deletes anything, say so plainly, and for how long something is offline. No code, flags or jargon in it. Put it in the shell tool\'s description field; if your shell tool has no such field, put it on a first line of the command that starts with "# ". Hearth compares your words with the command itself and tells the owner when they disagree.';

/**
 * The owner's request a run is working on, for an approval's "why": their own latest words (the
 * Lair marks them "Owner, now:"), first line, kept short. The owner's words, never the AI's.
 */
export function taskOf(prompt: string | undefined): string | undefined {
  if (!prompt) return undefined;
  const at = prompt.lastIndexOf("Owner, now:");
  const text = at >= 0 ? prompt.slice(at + "Owner, now:".length) : prompt;
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return undefined;
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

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
  let command = "", description = "";
  try {
    const t = JSON.parse(input).tool_input || {};
    command = String(t.command || "");
    // The AI's own plain words for the command, where its tool has a field for them.
    description = String(t.description || t.justification || "").slice(0, 600);
  } catch {}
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
  req.end(JSON.stringify({ command, description }));
});
`;
