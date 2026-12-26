/**
 * Warm AI sessions (12-19, the owner: "one persistent session per conversation, kept warm, not a
 * new process per message"). Claude Code (and Ollama, which runs through it) can take one message
 * after another on standard input (--input-format stream-json) and answer each with the usual
 * stream, ending with a "result" event. Hearth keeps that process running between messages of
 * the same conversation, so a message after the first skips starting the program, loading its
 * settings and tools, and connecting Hearth's tools: measured on the test PC 12-19, the first
 * word came 1.0 to 1.4 s after the message instead of 2.4 s.
 *
 * A process is reused only for the same conversation (its session) with exactly the same settings
 * (model, permissions, tools, instructions); anything different starts a fresh one. It stops by
 * itself after ten idle minutes, when stopped or timed out, and when Hearth stops. Approvals are
 * untouched: the process runs with the same permission settings a fresh one would.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { launchFor } from "./launch";
import { createInterface } from "node:readline";

export const WARM_IDLE_MS = 10 * 60_000;
/** At most this many kept at once; the longest idle goes first. */
export const WARM_MAX = 4;

export interface WarmTurn {
  /** Each event of this message's answer, until (and including) "result". */
  onEvent: (ev: Record<string, unknown>) => void;
  /** A line that isn't an event (shown as raw output). */
  onRaw: (line: string) => void;
}

interface Warm {
  key: string;
  child: ChildProcess;
  /** The conversation it holds (after its first answer). */
  session: string | null;
  turn: (WarmTurn & { done: (r: { ended: boolean; stderr: string }) => void }) | null;
  idle?: NodeJS.Timeout;
  usedAt: number;
  stderr: string[];
}

export class WarmPool {
  private warm = new Map<string, Warm>();
  /**
   * Which process last answered in each conversation. Only that one is up to date: another one
   * holding the same conversation (a different model, say) missed the newer messages.
   */
  private last = new Map<string, string>();

  constructor(
    private readonly opts: { idleMs?: number; max?: number; spawnFn?: typeof spawn } = {},
  ) {
    process.once("exit", () => this.stopAll());
  }

  /** How many are running (for tests and the status page). */
  get size() {
    return this.warm.size;
  }

  /**
   * One message. `key` is the run's settings without its session; `resume` the session it
   * continues (null for a new conversation). `start` gives the program and its arguments for a
   * fresh process. Resolves when the answer's "result" came (ended false) or the process ended.
   */
  ask(
    key: string,
    resume: string | null,
    start: () => {
      binary: string;
      args: string[];
      cwd: string;
      env: NodeJS.ProcessEnv;
      /** Called once when the process has ended (its command-hook token is given back). */
      onEnd?: () => void;
    },
    message: string,
    turn: WarmTurn,
    onStart?: (pid: number) => void,
  ): { done: Promise<{ ended: boolean; stderr: string }>; stop: () => void } {
    let w = this.reuse(key, resume);
    if (!w) {
      this.makeRoom();
      w = this.spawn(key, resume, start());
    }
    const warm = w;
    clearTimeout(warm.idle);
    warm.usedAt = Date.now();
    warm.stderr = [];
    if (warm.child.pid) onStart?.(warm.child.pid);
    const done = new Promise<{ ended: boolean; stderr: string }>((resolve) => {
      warm.turn = { ...turn, done: resolve };
    });
    warm.child.stdin?.write(
      JSON.stringify({
        type: "user",
        message: { role: "user", content: [{ type: "text", text: message }] },
      }) + "\n",
    );
    return { done, stop: () => this.kill(warm) };
  }

  /** The conversation was continued elsewhere (Remote Control, a terminal): forget its process. */
  forget(session: string) {
    this.last.delete(session);
    for (const w of [...this.warm.values()]) if (w.session === session && !w.turn) this.kill(w);
  }

  stopAll() {
    for (const w of [...this.warm.values()]) this.kill(w);
  }

  private reuse(key: string, resume: string | null): Warm | undefined {
    const w = this.warm.get(key);
    if (!w || w.turn || w.child.exitCode !== null || w.child.killed) return undefined;
    // The same conversation only, and only if it was the last to answer in it: anything else
    // starts its own process, which reads the conversation as saved.
    if (w.session !== resume || (resume && this.last.get(resume) !== key)) {
      this.kill(w);
      return undefined;
    }
    return w;
  }

  private makeRoom() {
    const max = this.opts.max ?? WARM_MAX;
    const idle = [...this.warm.values()].filter((w) => !w.turn).sort((a, b) => a.usedAt - b.usedAt);
    while (this.warm.size >= max && idle.length) this.kill(idle.shift()!);
  }

  private spawn(
    key: string,
    resume: string | null,
    s: { binary: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; onEnd?: () => void },
  ): Warm {
    // Never through a shell (F3): a Windows .cmd launcher's script is started directly.
    const l = launchFor(s.binary);
    const child = (this.opts.spawnFn ?? spawn)(l.command, [...l.prefix, ...s.args], {
      cwd: s.cwd,
      env: s.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    const w: Warm = { key, child, session: resume, turn: null, usedAt: Date.now(), stderr: [] };
    this.warm.set(key, w);
    child.stdin?.on("error", () => undefined);
    child.stderr?.on("data", (c: Buffer) => {
      w.stderr.push(c.toString());
      if (w.stderr.length > 200) w.stderr.splice(0, 100);
    });
    createInterface({ input: child.stdout! }).on("line", (line) => {
      const t = w.turn;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(line) as Record<string, unknown>;
      } catch {
        if (line.trim()) t?.onRaw(line.trim());
        return;
      }
      if (!t) return;
      if (ev.type === "system" && ev.subtype === "init" && typeof ev.session_id === "string")
        w.session = ev.session_id;
      t.onEvent(ev);
      if (ev.type === "result") {
        if (typeof ev.session_id === "string") w.session = ev.session_id;
        if (w.session) this.last.set(w.session, key);
        w.turn = null;
        w.idle = setTimeout(() => this.kill(w), this.opts.idleMs ?? WARM_IDLE_MS);
        w.idle.unref?.();
        t.done({ ended: false, stderr: w.stderr.join("") });
      }
    });
    child.on("close", () => {
      s.onEnd?.();
      if (this.warm.get(key) === w) this.warm.delete(key);
      clearTimeout(w.idle);
      const t = w.turn;
      w.turn = null;
      t?.done({ ended: true, stderr: w.stderr.join("") });
    });
    child.on("error", () => {
      s.onEnd?.();
      if (this.warm.get(key) === w) this.warm.delete(key);
    });
    return w;
  }

  private kill(w: Warm) {
    if (this.warm.get(w.key) === w) this.warm.delete(w.key);
    clearTimeout(w.idle);
    try {
      w.child.stdin?.end();
    } catch {
      /* already closed */
    }
    if (w.child.pid && w.child.exitCode === null) {
      try {
        if (process.platform === "win32")
          spawn("taskkill", ["/PID", String(w.child.pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
          });
        else process.kill(-w.child.pid, "SIGTERM");
      } catch {
        w.child.kill();
      }
    }
  }
}
