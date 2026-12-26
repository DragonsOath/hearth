import { execFile } from "node:child_process";
import {
  COUNCIL_AGENT_IDS,
  type CouncilSeatHealth,
  type CouncilSeatId,
  councilSeat,
} from "@dragon-control/core";
import { COMMAND_WORDS_NOTE, commandGate } from "../security/command-gate";
import { launchFor } from "../engine/launch";
import {
  ClaudeCode,
  Codex,
  cleanEnv,
  emptyResult,
  type ExecResult,
  type LineKind,
  type RunOptions,
} from "../engine/runners";
import { claudeForkArgs } from "../engine/session-picker";

/**
 * The Council's seats, run through the same programs and stream handling as the War Room
 * (engine/runners.ts), on the owner's own sign-ins: Claude Code and Claude on their Claude
 * subscription (the `claude` program), Codex and ChatGPT on their ChatGPT sign-in (the `codex`
 * program). No API keys and no other services.
 *
 * What each seat can do is set here by the programs' own switches (checked against Claude Code
 * 2.1.330 and Codex 0.177.3 with --help and a live run each, 12-23):
 *
 *   talk     The discussion. Doers may search and read the web (Claude Code's WebSearch and
 *            WebFetch, Codex's own web search) and read the project folder, nothing else. Chat
 *            seats have no tools at all.
 *   work     An approved step. Claude Code may also write files in the project folder; Codex
 *            works in its own sandbox there (workspace-write), its shell with no network. Neither has a connector (no email,
 *            no browser, no add-on tools), and Claude Code has no shell, so nothing they do can
 *            send, submit, post or spend.
 *   outside  One outside action, only from a Hearth plan step the owner approved
 *            (council/outside.ts): the agent as the War Room runs it with Full access, with the
 *            owner's own add-ons, for that one action.
 *
 * Hearth's own tools (the vault's keys, app_api, plans) are never given to a seat: a Council's
 * agents have less reach than a War Room run, not more.
 */

export type SeatMode = "talk" | "work" | "outside";

export interface SeatTurn {
  seat: CouncilSeatId;
  /** The name the seat goes by in its Council (left out, its kind's own name). */
  name?: string;
  mode: SeatMode;
  prompt: string;
  /** Where it runs: the project folder for a doer, an empty folder for a chat seat. */
  cwd: string;
  /** Start from a copy of this past chat (the first turn of a resumed seat). */
  fork?: string;
  /** Continue the seat's own copy (its later turns). */
  resume?: string | null;
  /** Keep the conversation on disk: only a resumed seat needs its copy again. */
  persist: boolean;
  signal: AbortSignal;
  timeoutMs: number;
  onLine?: (kind: LineKind, text: string) => void;
}

export interface SeatRunner {
  run(turn: SeatTurn): Promise<ExecResult>;
}

/** The runner for a seat, or null when its program is not on this computer. */
export type SeatRunners = (seat: CouncilSeatId) => SeatRunner | null;

const TALK_TOOLS = ["Read", "Glob", "Grep", "WebSearch", "WebFetch"];
const WORK_TOOLS = [...TALK_TOOLS, "Edit", "Write"];

export const DOER_NOTE =
  "You are taking part in a Council inside Hearth, the owner's home server app: a discussion between a few AI agents and the owner, then shared work in this project folder. You cannot ask questions mid-run, so make sensible choices and say what you assumed. You have no shell and no connectors here. Never try to send, submit, post or spend anything: prepare it and say so, and Hearth asks the owner.";

export const chatPersona = (name: string) =>
  `You are ${name}, taking part as an ordinary chat assistant in a group discussion with other AI agents and the person whose task it is. You have no tools: you cannot read files, browse the web, run code or take any action, and you must never say or imply that you did. You think, advise, write and review, in plain English.`;

/** Claude Code as a Council seat: the full program, with the tools its mode allows. */
export class CouncilClaudeCode extends ClaudeCode {
  protected override warm = false;

  constructor(
    binary: string,
    private readonly turn: Pick<SeatTurn, "mode" | "persist">,
    /** Arguments before Claude Code's own (tests run a stand-in script through Node). */
    private readonly pre: string[] = [],
  ) {
    super(binary);
  }

  protected override build(o: RunOptions): string[] {
    const a = [...this.pre, "-p", "--output-format", "stream-json", "--verbose"];
    if (this.turn.mode === "outside") {
      // The owner approved this one action: the agent as the War Room runs it with Full access,
      // with the owner's own add-ons, and each shell command still checked by Hearth (F20).
      a.push(
        "--permission-mode",
        "bypassPermissions",
        "--append-system-prompt",
        `${DOER_NOTE} ${COMMAND_WORDS_NOTE}`,
      );
    } else {
      const tools = this.turn.mode === "work" ? WORK_TOOLS : TALK_TOOLS;
      // Writing files in the project folder needs no question while working; talking writes nothing.
      if (this.turn.mode === "work") a.push("--permission-mode", "acceptEdits");
      a.push(
        // A seat is the plain program: none of the owner's own instructions, memory, skills,
        // add-ons or hooks (the first real Council, 12-23: a seat opened its plan with "Skills:
        // none loaded" and a homelab briefing, and their hooks ran on every turn). Sign-in and
        // the rules Hearth passes below still apply in this mode (checked live).
        "--safe-mode",
        // Only these built-in tools exist for the run (no Bash, no PowerShell)...
        "--tools",
        tools.join(","),
        "--allowedTools",
        tools.join(","),
        // ...no add-on tools or connectors, no skills, and nothing that would ask is allowed.
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--permission-prompts",
        "none",
        "--append-system-prompt",
        DOER_NOTE,
      );
    }
    if (o.fork) a.push(...claudeForkArgs(o.fork));
    else if (o.resume) a.push("--resume", o.resume);
    if (!this.turn.persist) a.push("--no-session-persistence");
    if (commandGate.enabled) a.push("--settings", JSON.stringify(commandGate.settings()));
    return a;
  }
}

/** Regular Claude: chat only. No tools, whatever the chat it was resumed from had. */
export class CouncilClaude extends ClaudeCode {
  protected override warm = false;

  constructor(
    binary: string,
    private readonly turn: Pick<SeatTurn, "persist">,
    private readonly pre: string[] = [],
    /** The name it speaks under ("Claude", or "Claude 2" for a second seat). */
    private readonly speaksAs = "Claude",
  ) {
    super(binary);
  }

  protected override build(o: RunOptions): string[] {
    const a = [
      ...this.pre,
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      // The plain program: none of the owner's instructions, memory, skills, add-ons or hooks.
      "--safe-mode",
      // "" means no built-in tools at all.
      "--tools",
      "",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--permission-prompts",
      "none",
      // Its own words instead of Claude Code's instructions: a chat assistant, not a coding agent.
      "--system-prompt",
      chatPersona(this.speaksAs),
    ];
    if (o.fork) a.push(...claudeForkArgs(o.fork));
    else if (o.resume) a.push("--resume", o.resume);
    if (!this.turn.persist) a.push("--no-session-persistence");
    return a;
  }
}

const SANDBOX: Record<SeatMode, string> = {
  talk: "read-only",
  work: "workspace-write",
  outside: "danger-full-access",
};

/** Codex as a Council seat: its own sandbox decides what a command may touch. */
export class CouncilCodex extends Codex {
  constructor(
    binary: string,
    protected readonly turn: Pick<SeatTurn, "mode" | "persist">,
    protected readonly pre: string[] = [],
  ) {
    super(binary);
  }

  /** The Council's own words only: no War Room guide in front. */
  protected override input(o: RunOptions): string {
    return o.prompt;
  }

  protected override env(): NodeJS.ProcessEnv {
    return cleanEnv();
  }

  /** Switches every run of this seat gets, whichever way it starts. */
  protected extras(): string[] {
    return [
      // The owner's Codex settings stay (on Windows they hold the sandbox's setup: without them
      // every command is refused, checked 12-23), but their add-on tools, connectors, browser
      // and computer use are switched off, except for the one outside action they approved.
      // Nothing waits for an approval nobody can give: the sandbox decides.
      ...(this.turn.mode === "outside"
        ? []
        : [
            "-c",
            'approval_policy="never"',
            "-c",
            "mcp_servers={}",
            "--disable",
            "plugins",
            "--disable",
            "apps",
            "--disable",
            "browser_use",
            "--disable",
            "computer_use",
            // Looking things up: Codex's own web search (it searches and reads pages on OpenAI's
            // side, read only). Its shell stays in the sandbox with no network, so nothing can be
            // posted or submitted from here (checked live 12-23: the search ran, curl was refused).
            "-c",
            'web_search="live"',
          ]),
      ...(this.turn.persist ? [] : ["--ephemeral"]),
      // F20: each shell command checked by Hearth first, as in the War Room.
      ...commandGate.codexArgs(),
    ];
  }

  protected override build(o: RunOptions): string[] {
    const sandbox = SANDBOX[this.turn.mode];
    if (o.fork || o.resume)
      return [
        ...this.pre,
        "exec",
        o.fork ? "fork" : "resume",
        "--json",
        "--skip-git-repo-check",
        "-c",
        `sandbox_mode="${sandbox}"`,
        ...this.extras(),
        (o.fork ?? o.resume)!,
        "-",
      ];
    return [
      ...this.pre,
      "exec",
      "--json",
      "--color",
      "never",
      "--skip-git-repo-check",
      "-C",
      o.cwd,
      "-s",
      sandbox,
      ...this.extras(),
      "-",
    ];
  }
}

/** Regular ChatGPT: Codex with its tools switched off and a chat persona. Read only. */
export class CouncilChatGpt extends CouncilCodex {
  constructor(
    binary: string,
    turn: Pick<SeatTurn, "persist">,
    pre: string[] = [],
    /** The name it speaks under ("ChatGPT", or "ChatGPT 2" for a second seat). */
    private readonly speaksAs = "ChatGPT",
  ) {
    super(binary, { mode: "talk", persist: turn.persist }, pre);
  }

  // Codex has no system prompt switch: the persona goes in front of every turn.
  protected override input(o: RunOptions): string {
    return `${chatPersona(this.speaksAs)}\n\n${o.prompt}`;
  }

  protected override extras(): string[] {
    return [
      "--ignore-user-config",
      "--ignore-rules",
      ...(this.turn.persist ? [] : ["--ephemeral"]),
      // No shell, no add-ons, no apps, no browser or computer use, no web search.
      "--disable",
      "shell_tool",
      "--disable",
      "plugins",
      "--disable",
      "apps",
      "--disable",
      "browser_use",
      "--disable",
      "computer_use",
      "-c",
      'web_search="disabled"',
    ];
  }
}

/** Where the two programs are; `pre` is for tests (a stand-in script run through Node). */
export interface SeatPrograms {
  claude: string | null;
  codex: string | null;
  claudePre?: string[];
  codexPre?: string[];
}

const NO_PROJECT = (cwd: string): RunOptions["project"] => ({
  path: cwd,
  permissionMode: "plan",
  allowedTools: [],
  codexSandbox: "read-only",
});

/** The real seats: each turn is one run of the seat's program, ended when it answers. */
export function realSeats(programs: () => SeatPrograms): SeatRunners {
  return (seat) => {
    const p = programs();
    // A second seat of a kind is the same program with the same switches, as its own run.
    const { agent, cli, name } = councilSeat(seat);
    const binary = cli === "claude" ? p.claude : p.codex;
    if (!binary) return null;
    return {
      run(turn) {
        const runner =
          agent === "claude-code"
            ? new CouncilClaudeCode(binary, turn, p.claudePre)
            : agent === "claude"
              ? new CouncilClaude(binary, turn, p.claudePre, turn.name ?? name)
              : agent === "codex"
                ? new CouncilCodex(binary, turn, p.codexPre)
                : new CouncilChatGpt(binary, turn, p.codexPre, turn.name ?? name);
        let res: Promise<ExecResult>;
        try {
          res = runner.run({
            prompt: turn.prompt,
            cwd: turn.cwd,
            model: null,
            project: NO_PROJECT(turn.cwd),
            resume: turn.resume ?? null,
            ...(turn.fork ? { fork: turn.fork } : {}),
            attachments: [],
            timeoutMs: turn.timeoutMs,
            signal: turn.signal,
            onLine: turn.onLine ?? (() => undefined),
            onStart: () => undefined,
          });
        } catch (e) {
          res = Promise.resolve({
            ...emptyResult(),
            errorKind: "crash",
            error: (e as Error).message,
          });
        }
        return res;
      },
    };
  };
}

/* ---------- Is each seat ready? ---------- */

function ask(
  binary: string,
  pre: string[],
  args: string[],
): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    let l;
    try {
      l = launchFor(binary);
    } catch {
      return resolve({ code: 1, out: "" });
    }
    execFile(
      l.command,
      [...l.prefix, ...pre, ...args],
      { timeout: 20_000, windowsHide: true, env: { ...cleanEnv(), NO_COLOR: "1" } },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ code, out: `${String(stdout)}\n${String(stderr)}` });
      },
    );
  });
}

/**
 * Which kinds of agent can take part on this computer: the program is installed and signed in
 * (`claude auth status --json` says loggedIn; `codex login status` says "Logged in" and exits 0).
 * Kept for a minute, so opening the room does not start four programs each time.
 */
export function seatHealth(programs: () => SeatPrograms): () => Promise<CouncilSeatHealth[]> {
  let cached: { at: number; value: CouncilSeatHealth[] } | undefined;
  return async () => {
    if (cached && Date.now() - cached.at < 60_000) return cached.value;
    const p = programs();
    const claude = async (): Promise<string | undefined> => {
      if (!p.claude) return "Claude Code is not installed on this computer.";
      const r = await ask(p.claude, p.claudePre ?? [], ["auth", "status", "--json"]);
      try {
        const s = JSON.parse(r.out.slice(r.out.indexOf("{"), r.out.lastIndexOf("}") + 1)) as {
          loggedIn?: boolean;
        };
        return s.loggedIn === true
          ? undefined
          : "Claude Code is signed out on this computer. Sign in under Settings, Ember.";
      } catch {
        return "Claude Code did not report whether it is signed in. Update it, then try again.";
      }
    };
    const codex = async (): Promise<string | undefined> => {
      if (!p.codex) return "Codex is not installed on this computer.";
      const r = await ask(p.codex, p.codexPre ?? [], ["login", "status"]);
      return r.code === 0 && /logged in/i.test(r.out) && !/not logged in/i.test(r.out)
        ? undefined
        : "Codex is signed out on this computer. Run `codex login` in a terminal there.";
    };
    const [c, x] = await Promise.all([claude(), codex()]);
    const reason = { claude: c, codex: x };
    const value: CouncilSeatHealth[] = COUNCIL_AGENT_IDS.map((agent) => {
      const why = reason[councilSeat(agent).cli];
      return { agent, ready: !why, ...(why ? { reason: why } : {}) };
    });
    cached = { at: Date.now(), value };
    return value;
  };
}
