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
import { secretMask } from "./secret-mask";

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
 *
 * What comes back passes Hearth too (12-25, after Ember saw two indexer keys): a PostToolUse hook
 * sends each result of Claude Code's own tools (a command's output, a file it read, a page it
 * fetched, another MCP server's answer) through the mask (security/secret-mask.ts), and Claude
 * Code gives the AI the masked result instead. That needs a Claude Code that takes
 * "updatedToolOutput" from a PostToolUse hook (checked on 2.1.330); an older one ignores it and
 * the output reaches the AI as it was. Codex 0.177 has no such hook, so its shell output is not
 * masked: the manual and the security checklist say so.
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
  /** How many keys the mask hid in this run's tool output so far. */
  hidden: number;
}

/**
 * Claude Code's tools whose results pass the mask: its shell, its file readers, its web tools and
 * other MCP servers' tools. Hearth's own tools are left out (the server masked them already), as
 * are tools that return nothing an app said (Edit, Write, the to-do list).
 */
export const MASKED_TOOLS =
  "Bash|BashOutput|TaskOutput|PowerShell|Read|Grep|WebFetch|WebSearch|NotebookRead|mcp__(?!dragon-control__).*";

/** Said in place of output Hearth could not check: nothing unchecked reaches the AI. */
export const UNCHECKED_OUTPUT =
  "[Hearth could not check this output for keys and passwords, so it was held back. Try again.]";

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
        // What a tool returned goes through Hearth's mask before the AI reads it.
        PostToolUse: [
          {
            matcher: MASKED_TOOLS,
            hooks: [
              {
                type: "command",
                command: `${q(this.cfg.node)} ${q(this.cfg.hookScript)}`,
                timeout: 60,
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
    /** Ends the run, and says how many keys the mask hid in its tool output. */
    release: () => number;
  } {
    const url = this.cfg?.url();
    // Not listening yet: no token, so the hook refuses every command (fails closed).
    if (!this.cfg || !url) return { env: {}, release: () => 0 };
    const token = randomBytes(24).toString("base64url");
    const run: Run = { ...o, hidden: 0 };
    this.runs.set(token, run);
    return {
      env: {
        DC_HOOK_URL: `${url}/api/agent/command-check`,
        DC_MASK_URL: `${url}/api/agent/output-mask`,
        DC_RUN_TOKEN: token,
      },
      // Counted once, however often the run's end is noticed (an error, then the close).
      release: () => (this.runs.delete(token) ? run.hidden : 0),
    };
  }

  /** Whether a token belongs to a run Hearth started and has not ended. */
  hasRun(token: string): boolean {
    return this.runs.has(token);
  }

  /**
   * The output hook's question: what may the AI read of this result? The same value comes back
   * with every key and password in it hidden, in the shape the tool gave it (Claude Code refuses
   * a rewrite in another shape). A run Hearth did not start gets nothing of it back.
   */
  async maskOutput(
    token: string | undefined,
    response: unknown,
  ): Promise<{ output: unknown; hidden: number; held?: true }> {
    const run = token ? this.runs.get(token) : undefined;
    if (!this.cfg || !run) return { output: holdBack(response), hidden: 0, held: true };
    await secretMask.fresh();
    const count = { n: 0 };
    const output = secretMask.deep(response, count);
    run.hidden += count.n;
    return { output, hidden: count.n };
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

/** A result with every text in it replaced: its shape stays, nothing it said does. */
function holdBack(value: unknown): unknown {
  if (typeof value === "string") return value ? UNCHECKED_OUTPUT : value;
  if (Array.isArray(value)) return value.map(holdBack);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, holdBack(v)]));
  return value;
}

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
 * The hook Claude Code runs (CommonJS, no dependencies). Before each shell command it asks Hearth
 * and prints Claude Code's PreToolUse answer; anything going wrong is a "deny". After a tool
 * returned (PostToolUse) it sends the result to Hearth's mask and prints the masked result for
 * Claude Code to give the AI instead; anything going wrong holds the whole result back. The
 * known keys never leave Hearth: the hook holds no list of them.
 */
export const HOOK_SCRIPT = `const http = require("http");
let input = "";
const out = (decision, reason) => {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } }));
  process.exit(0);
};
const UNCHECKED = ${JSON.stringify(UNCHECKED_OUTPUT)};
const holdBack = (v) => typeof v === "string" ? (v ? UNCHECKED : v) : Array.isArray(v) ? v.map(holdBack) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, holdBack(x)])) : v;
const rewrite = (output) => {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: output } }));
  process.exit(0);
};
// After a tool returned: its result goes through Hearth's mask before the AI reads it.
const maskOutput = (event) => {
  const response = event.tool_response;
  if (response === undefined || response === null) return process.exit(0);
  const url = process.env.DC_MASK_URL, token = process.env.DC_RUN_TOKEN;
  if (!url || !token) return rewrite(holdBack(response));
  const req = http.request(url, { method: "POST", headers: { "content-type": "application/json", "x-hearth-run": token }, timeout: 45 * 1000 }, (res) => {
    let body = "";
    res.on("data", (d) => (body += d));
    res.on("end", () => {
      let r = null;
      try { r = JSON.parse(body); } catch {}
      if (res.statusCode !== 200 || !r || !("output" in r)) return rewrite(holdBack(response));
      // Nothing hidden: say nothing, so the result stays exactly as the tool gave it.
      if (!r.hidden && !r.held) return process.exit(0);
      rewrite(r.output);
    });
  });
  req.on("timeout", () => { req.destroy(); rewrite(holdBack(response)); });
  req.on("error", () => rewrite(holdBack(response)));
  req.end(JSON.stringify({ response }));
};
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  let command = "", description = "";
  try {
    const event = JSON.parse(input);
    if (event.hook_event_name === "PostToolUse") return maskOutput(event);
    const t = event.tool_input || {};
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
