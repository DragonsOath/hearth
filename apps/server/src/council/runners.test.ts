import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SERVER_ROOT } from "../config";
import { Projects } from "../engine/projects";
import { ClaudeCode, Codex, type RunOptions, type Runner } from "../engine/runners";
import { Engine } from "../engine/service";
import { findPastChat, listPastChats, missingSession } from "../engine/session-picker";
import { EngineStore } from "../engine/store";
import { FAKE_CHATS, seedFakeStores } from "./fake-stores";
import { chatPersona, realSeats, seatHealth, type SeatPrograms, type SeatTurn } from "./runners";
import { Council } from "./service";

/**
 * The seats' real runners, switches and stream handling, against a stand-in for the `claude`
 * and `codex` programs that answers the way the real ones do (fake-cli.cjs; shapes and switches
 * checked against Claude Code 2.1.330 and Codex 0.177.3). Each run's arguments are logged by the
 * stand-in, so these tests see exactly what Hearth would start.
 */

const script = path.join(SERVER_ROOT, "src", "council", "fake-cli.cjs");
const SCHEMA = [
  ...readFileSync(path.join(SERVER_ROOT, "drizzle", "0054_engine.sql"), "utf8").split(
    "--> statement-breakpoint",
  ),
  ...readFileSync(path.join(SERVER_ROOT, "drizzle", "0062_project_color.sql"), "utf8")
    .split("--> statement-breakpoint")
    .filter((s) => s.includes("`engine_")),
  ...readFileSync(path.join(SERVER_ROOT, "drizzle", "0087_council.sql"), "utf8").split(
    "--> statement-breakpoint",
  ),
  ...readFileSync(path.join(SERVER_ROOT, "drizzle", "0088_council_reply.sql"), "utf8").split(
    "--> statement-breakpoint",
  ),
].join("\n");

let dir = "";
let log = "";
let stores: ReturnType<typeof seedFakeStores>;
let programs: SeatPrograms;
const saved = { ...process.env };
const stop: (() => void)[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "hearth-seats-"));
  log = path.join(dir, "runs.jsonl");
  stores = seedFakeStores(path.join(dir, "home"));
  process.env.FAKE_CLI_HOME = path.join(dir, "home");
  process.env.FAKE_CLI_LOG = log;
  delete process.env.FAKE_CLI_SIGNED_OUT;
  mkdirSync(path.join(dir, "work"), { recursive: true });
  programs = {
    claude: process.execPath,
    codex: process.execPath,
    claudePre: [script, "claude"],
    codexPre: [script, "codex"],
  };
});
afterEach(() => {
  for (const f of stop.splice(0)) f();
  for (const k of ["FAKE_CLI_HOME", "FAKE_CLI_LOG", "FAKE_CLI_SIGNED_OUT", "DC_WARM"])
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

interface Logged {
  cli: string;
  args: string[];
  prompt: string;
  cwd: string;
}
const runs = (): Logged[] =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Logged)
    : [];
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

const turn = (seat: SeatTurn["seat"], o: Partial<SeatTurn> = {}) =>
  realSeats(() => programs)(seat)!.run({
    seat,
    mode: "talk",
    prompt: "You are a seat in a test.\n\nYOUR TURN: ROUND 1 (independent)\n\nPropose a plan.",
    cwd: path.join(dir, "work"),
    persist: false,
    signal: new AbortController().signal,
    timeoutMs: 20_000,
    ...o,
  });

describe("the Council's seats, as programs", () => {
  it("regular Claude runs with no tools at all, on its own chat persona", async () => {
    const res = await turn("claude");
    expect(res.errorKind).toBeNull();
    expect(res.result).toContain("own plan");
    const { cli, args } = runs()[0]!;
    expect(cli).toBe("claude");
    expect(args.slice(0, 4)).toEqual(["-p", "--output-format", "stream-json", "--verbose"]);
    expect(args).toContain("--tools");
    expect(after(args, "--tools")).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(args).toContain("--disable-slash-commands");
    expect(after(args, "--permission-prompts")).toBe("none");
    expect(after(args, "--system-prompt")).toBe(chatPersona("Claude"));
    // A regular Claude: none of the owner's own instructions, memory, skills or hooks.
    expect(args).toContain("--safe-mode");
    // A new seat leaves no chat behind.
    expect(args).toContain("--no-session-persistence");
    expect(args).not.toContain("--permission-mode");
  });

  it("Claude Code reads while talking, writes only while working, and never has a shell or a connector", async () => {
    await turn("claude-code");
    await turn("claude-code", {
      mode: "work",
      prompt: "You are Claude Code.\n\nYOUR TURN: DO STEP 1\n\nWrite the plan.",
    });
    const [talk, work] = runs().map((r) => r.args) as [string[], string[]];
    // Looking things up on the web is there in both modes; a shell never is.
    expect(after(talk, "--tools")).toBe("Read,Glob,Grep,WebSearch,WebFetch");
    expect(talk).not.toContain("--permission-mode");
    expect(after(work, "--tools")).toBe("Read,Glob,Grep,WebSearch,WebFetch,Edit,Write");
    expect(after(work, "--permission-mode")).toBe("acceptEdits");
    for (const args of [talk, work]) {
      expect(after(args, "--tools")).not.toMatch(/Bash|PowerShell/);
      expect(after(args, "--allowedTools")).toBe(after(args, "--tools"));
      expect(args).toContain("--strict-mcp-config");
      expect(args).toContain("--safe-mode");
      expect(after(args, "--permission-prompts")).toBe("none");
      expect(args).not.toContain("bypassPermissions");
    }
    // The stand-in wrote the file because it was given the Write tool, in the folder it ran in.
    expect(readFileSync(path.join(dir, "work", "plan.md"), "utf8")).toBe(
      "Step 1 by Claude Code.\n",
    );
  });

  it("only an approved outside action runs Claude Code with its add-ons and no tool limits", async () => {
    await turn("claude-code", {
      mode: "outside",
      prompt: "You are Claude Code.\n\nYOUR TURN: APPROVED OUTSIDE ACTION\n\nSend it.",
    });
    const { args } = runs()[0]!;
    expect(after(args, "--permission-mode")).toBe("bypassPermissions");
    expect(args).not.toContain("--tools");
    expect(args).not.toContain("--strict-mcp-config");
    // Its add-ons are how it would send anything, so here the owner's own setup is kept.
    expect(args).not.toContain("--safe-mode");
  });

  it("Codex talks read-only, works in its sandbox, and has no add-ons or connectors", async () => {
    await turn("codex");
    await turn("codex", {
      mode: "work",
      prompt: "You are Codex.\n\nYOUR TURN: DO STEP 2\n\nCheck the plan.",
    });
    const [talk, work] = runs().map((r) => r.args) as [string[], string[]];
    expect(talk.slice(0, 2)).toEqual(["exec", "--json"]);
    expect(after(talk, "-s")).toBe("read-only");
    expect(after(work, "-s")).toBe("workspace-write");
    for (const args of [talk, work]) {
      expect(after(args, "-C")).toBe(path.join(dir, "work"));
      expect(args.join(" ")).toContain('-c approval_policy="never" -c mcp_servers={}');
      // It can look things up (read only); its shell has no network in either sandbox.
      expect(args.join(" ")).toContain('-c web_search="live"');
      for (const off of ["plugins", "apps", "browser_use", "computer_use"])
        expect(args.join(" ")).toContain(`--disable ${off}`);
      expect(args).toContain("--ephemeral");
      expect(args.at(-1)).toBe("-");
      expect(args.join(" ")).not.toContain("danger-full-access");
    }
    // The Council's words only: no War Room guide in front of them.
    expect(runs()[0]!.prompt.startsWith("You are a seat in a test.")).toBe(true);
  });

  it("regular ChatGPT is Codex with its shell and every tool switched off, and a chat persona", async () => {
    const res = await turn("chatgpt");
    expect(res.errorKind).toBeNull();
    const { cli, args, prompt } = runs()[0]!;
    expect(cli).toBe("codex");
    expect(after(args, "-s")).toBe("read-only");
    expect(args).toContain("--ignore-user-config");
    for (const off of ["shell_tool", "plugins", "apps", "browser_use", "computer_use"])
      expect(args.join(" ")).toContain(`--disable ${off}`);
    expect(args.join(" ")).toContain('-c web_search="disabled"');
    expect(prompt.startsWith(chatPersona("ChatGPT"))).toBe(true);
  });
});

describe("a seat resumed from a past chat, as programs", () => {
  it("Claude seats join as a copy (--resume <id> --fork-session) and the original is untouched", async () => {
    const past = FAKE_CHATS.claude[0];
    const original = path.join(
      stores.claudeHome,
      "projects",
      past.folder.replace(/[^A-Za-z0-9]/g, "-"),
      `${past.id}.jsonl`,
    );
    const before = readFileSync(original, "utf8");
    const first = await turn("claude-code", { fork: past.id, persist: true });
    expect(first.errorKind).toBeNull();
    // The copy has its own id, and the past chat's history came with it.
    expect(first.sessionId).toBeTruthy();
    expect(first.sessionId).not.toBe(past.id);
    expect(first.result).toContain(`I remember our earlier chat: "${past.first}"`);
    const a = runs()[0]!.args;
    expect(a.join(" ")).toContain(`--resume ${past.id} --fork-session`);
    expect(a).not.toContain("--no-session-persistence");
    // Its later turns continue the copy, not the original.
    const second = await turn("claude-code", { resume: first.sessionId, persist: true });
    expect(second.sessionId).toBe(first.sessionId);
    const b = runs()[1]!.args;
    expect(after(b, "--resume")).toBe(first.sessionId);
    expect(b).not.toContain("--fork-session");
    expect(readFileSync(original, "utf8")).toBe(before);
    // The copy is a chat of its own now, and the picker shows the original still there.
    expect(findPastChat("claude", first.sessionId!, stores)).toBeTruthy();
    expect(listPastChats("claude", { stores }).some((c) => c.id === past.id)).toBe(true);
  });

  it("a resumed regular Claude still has no tools, whatever the original chat had", async () => {
    const res = await turn("claude", { fork: FAKE_CHATS.claude[0].id, persist: true });
    expect(res.errorKind).toBeNull();
    const { args } = runs()[0]!;
    expect(args.join(" ")).toContain(`--resume ${FAKE_CHATS.claude[0].id} --fork-session`);
    expect(after(args, "--tools")).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(args).toContain("--safe-mode");
  });

  it("Codex seats join as a copy too (codex exec fork <id> -), then continue the copy", async () => {
    const past = FAKE_CHATS.codex[0];
    const first = await turn("codex", { fork: past.id, persist: true });
    expect(first.errorKind).toBeNull();
    expect(first.sessionId).not.toBe(past.id);
    expect(first.result).toContain(`I remember our earlier chat: "${past.first}"`);
    const a = runs()[0]!.args;
    expect(a.slice(0, 3)).toEqual(["exec", "fork", "--json"]);
    expect(a.slice(-2)).toEqual([past.id, "-"]);
    expect(a.join(" ")).toContain('-c sandbox_mode="read-only"');
    expect(a).not.toContain("--ephemeral");
    const second = await turn("codex", { resume: first.sessionId, persist: true, mode: "work" });
    expect(second.sessionId).toBe(first.sessionId);
    const b = runs()[1]!.args;
    expect(b.slice(0, 3)).toEqual(["exec", "resume", "--json"]);
    expect(b.slice(-2)).toEqual([first.sessionId, "-"]);
    expect(b.join(" ")).toContain('-c sandbox_mode="workspace-write"');
    // Both chats are in Codex's store: the original and the copy.
    expect(listPastChats("codex", { stores }).map((c) => c.id)).toEqual(
      expect.arrayContaining([past.id, first.sessionId]),
    );
  });

  it("a resumed regular ChatGPT still has its shell and tools switched off", async () => {
    await turn("chatgpt", { fork: FAKE_CHATS.codex[1].id, persist: true });
    const { args } = runs()[0]!;
    expect(args.slice(0, 2)).toEqual(["exec", "fork"]);
    expect(args.join(" ")).toContain("--disable shell_tool");
    expect(args.join(" ")).toContain('-c sandbox_mode="read-only"');
  });

  it("a past chat that is gone fails clearly, for both programs", async () => {
    const gone = "0a1b2c3d-1111-4aaa-8aaa-0000000000ff";
    const claude = await turn("claude-code", { fork: gone, persist: true });
    expect(claude.errorKind).toBe("agent");
    expect(claude.stderr).toContain(`No conversation found with session ID: ${gone}`);
    expect(missingSession(`${claude.error} ${claude.stderr}`)).toBe(true);
    const codex = await turn("codex", { fork: gone, persist: true });
    expect(codex.errorKind).toBe("crash");
    expect(codex.error).toContain(`thread not loaded: ${gone}`);
    expect(missingSession(`${codex.error} ${codex.stderr}`)).toBe(true);
  });
});

describe("a second seat of a kind", () => {
  it("is the same program with the same switches, speaking under its own name", async () => {
    const say = (name: string) =>
      `You are ${name}, one of three AI agents.\n\nYOUR TURN: ROUND 1 (independent)\n\nPropose a plan.`;
    const first = await turn("claude", { prompt: say("Claude") });
    const second = await turn("claude-2", { prompt: say("Claude 2") });
    expect(first.result).toContain("Claude's own plan");
    expect(second.result).toContain("Claude 2's own plan");
    const [a, b] = runs();
    // Its own persona, and otherwise argument for argument what the first seat runs with.
    expect(after(b!.args, "--system-prompt")).toBe(chatPersona("Claude 2"));
    const plain = (args: string[]) => args.filter((x) => x !== after(args, "--system-prompt"));
    expect(plain(b!.args)).toEqual(plain(a!.args));
    expect(after(b!.args, "--tools")).toBe("");

    const gpt = await turn("chatgpt-2", { prompt: say("ChatGPT 2") });
    expect(gpt.result).toContain("ChatGPT 2's own plan");
    const chat = runs()[2]!;
    expect(chat.cli).toBe("codex");
    expect(chat.prompt.startsWith(chatPersona("ChatGPT 2"))).toBe(true);
    expect(chat.args).toContain("--ignore-user-config");
    expect(after(chat.args, "-s")).toBe("read-only");

    // The doers: a second Claude Code and a second Codex get the doer's tools, no more.
    await turn("claude-code-2", { mode: "work", prompt: say("Claude Code 2") });
    await turn("claude-code", { mode: "work", prompt: say("Claude Code") });
    const [code2, code] = runs().slice(3);
    expect(after(code2!.args, "--tools")).toBe("Read,Glob,Grep,WebSearch,WebFetch,Edit,Write");
    expect(code2!.args).toEqual(code!.args);
    await turn("codex-2", { prompt: say("Codex 2") });
    const x2 = runs()[5]!;
    expect(x2.cli).toBe("codex");
    expect(after(x2.args, "-s")).toBe("read-only");
    expect(x2.args).not.toContain("--ignore-user-config");
  });

  it("is a run of its own each turn: two seats of a kind never share a conversation", async () => {
    const past = FAKE_CHATS.claude[0];
    const one = await turn("claude", { fork: past.id, persist: true });
    const two = await turn("claude-2", { fork: past.id, persist: true });
    expect(one.sessionId).toBeTruthy();
    expect(two.sessionId).toBeTruthy();
    expect(one.sessionId).not.toBe(two.sessionId);
    expect([one.sessionId, two.sessionId]).not.toContain(past.id);
  });
});

describe("which seats are ready", () => {
  it("says which program is missing or signed out, by kind of agent", async () => {
    expect((await seatHealth(() => programs)()).every((h) => h.ready)).toBe(true);
    process.env.FAKE_CLI_SIGNED_OUT = "codex";
    expect(await seatHealth(() => programs)()).toEqual([
      { agent: "claude-code", ready: true },
      { agent: "claude", ready: true },
      {
        agent: "codex",
        ready: false,
        reason: "Codex is signed out on this computer. Run `codex login` in a terminal there.",
      },
      {
        agent: "chatgpt",
        ready: false,
        reason: "Codex is signed out on this computer. Run `codex login` in a terminal there.",
      },
    ]);
    delete process.env.FAKE_CLI_SIGNED_OUT;
    const none = await seatHealth(() => ({ ...programs, claude: null }))();
    expect(none.slice(0, 2)).toEqual([
      {
        agent: "claude-code",
        ready: false,
        reason: "Claude Code is not installed on this computer.",
      },
      { agent: "claude", ready: false, reason: "Claude Code is not installed on this computer." },
    ]);
    expect(realSeats(() => ({ ...programs, claude: null }))("claude")).toBeNull();
  });
});

describe("a whole Council through the programs", () => {
  it("discusses, drafts, and carries out the plan, with one seat joined from a past chat", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec(SCHEMA);
    const projects = new Projects(new EngineStore(db), path.join(dir, "projects"));
    const council = new Council({
      db,
      projects,
      seats: realSeats(() => programs),
      health: seatHealth(() => programs),
      chatDir: path.join(dir, "chat"),
      stores,
    });
    stop.push(() => council.stopAll());
    const past = FAKE_CHATS.codex[0];
    const c = council.create({
      title: "Launch a bake sale",
      task: "Plan a bake sale for the school.",
      background: "We have two ovens and six volunteers.",
      maxRounds: 3,
      seats: { codex: { mode: "resume", session: past.id } },
    });
    council.start(c.id);
    await council.idle();
    let view = await council.view(c.id);
    expect(view.stopped).toBeUndefined();
    expect(view.phase).toBe("review");
    // Round 2: three agree and the devil's advocate does not, so round 3 runs, the last.
    expect(view.round).toBe(3);
    expect(view.messages.filter((m) => m.kind === "proposal")).toHaveLength(4);
    expect(view.messages.find((m) => m.author === "codex")!.body).toContain(past.first);
    expect(view.steps.map((s) => s.owner)).toEqual(["claude-code", "codex"]);
    council.approve(c.id);
    await council.idle();
    view = await council.view(c.id);
    expect(view.phase).toBe("done");
    expect(readFileSync(path.join(view.folder, "plan.md"), "utf8")).toBe(
      "Step 1 by Claude Code.\nStep 2 by Codex.\n",
    );
    // The task and the background went to the agents, and never into the project folder.
    const brief = readFileSync(path.join(view.folder, "CLAUDE.md"), "utf8");
    expect(brief).not.toContain("two ovens");
    const all = runs();
    expect(
      all.every((r) => r.prompt.includes("Plan a bake sale") || /New since/.test(r.prompt)),
    ).toBe(true);
    // Codex was copied once, then its copy continued; nobody was ever run with full access.
    const codexRuns = all.filter(
      (r) => r.cli === "codex" && !r.args.includes("--ignore-user-config"),
    );
    expect(codexRuns.filter((r) => r.args[1] === "fork")).toHaveLength(1);
    expect(codexRuns.filter((r) => r.args[1] === "resume").length).toBeGreaterThan(1);
    expect(JSON.stringify(all.map((r) => r.args))).not.toMatch(
      /bypassPermissions|danger-full-access/,
    );
    db.close();
  }, 60_000);

  it("named seats speak under their names, and the seat that knows the owner briefs the rest", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec(SCHEMA);
    const projects = new Projects(new EngineStore(db), path.join(dir, "projects"));
    const council = new Council({
      db,
      projects,
      seats: realSeats(() => programs),
      health: seatHealth(() => programs),
      chatDir: path.join(dir, "chat"),
      stores,
    });
    stop.push(() => council.stopAll());
    const past = FAKE_CHATS.claude[0];
    const c = council.create({
      title: "Open a market stall",
      task: "Plan a weekend market stall.",
      background: "",
      maxRounds: 2,
      seats: {
        "claude-code": { mode: "new", name: "Ash", image: "forge" },
        claude: { mode: "resume", session: past.id, name: "Rowan", image: "todo", knowsMe: true },
        codex: { mode: "new", name: "Cinder", image: "studio" },
        chatgpt: { mode: "new", name: "Kindle", image: "curator" },
      },
    });
    council.start(c.id);
    await council.idle();
    let view = await council.view(c.id);
    expect(view.stopped).toBeUndefined();
    expect(view.phase).toBe("review");
    const all = runs();
    // The first run of all is Rowan's briefing: regular Claude, a copy of the chat it knows the
    // owner from, under its own name, told what it is there for.
    const first = all[0]!;
    expect(first.cli).toBe("claude");
    expect(first.args).toContain("--fork-session");
    expect(after(first.args, "--resume")).toBe(past.id);
    expect(after(first.args, "--system-prompt")).toBe(chatPersona("Rowan"));
    expect(first.prompt).toContain("YOUR TURN: TELL THE COUNCIL ABOUT THE OWNER");
    expect(first.prompt).toContain("You are Rowan, a Claude agent and one of four AI agents");
    expect(first.prompt).toContain("You know the owner.");
    const briefing = view.messages.find((m) => m.kind === "briefing")!;
    expect(briefing.author).toBe("claude");
    expect(briefing.body).toContain("Rowan, on the owner:");
    // What it knows comes from the chat it was resumed from.
    expect(briefing.body).toContain(past.first);
    // Every other seat plans with the briefing in front of it, and is told to ask Rowan.
    const plans = all.filter((r) => r.prompt.includes("YOUR TURN: ROUND 1"));
    expect(plans).toHaveLength(4);
    const others = plans.filter((x) => !x.prompt.includes("You are Rowan"));
    expect(others).toHaveLength(3);
    for (const r of others) {
      expect(r.prompt).toContain("Rowan knows the owner");
      expect(r.prompt).toContain("ask Rowan by name in your reply");
      expect(r.prompt).toContain("Rowan, on the owner:");
    }
    // Rowan itself was told once, on the turn its copy was made; after that it is sent what is new.
    expect(all.filter((x) => x.prompt.includes("You know the owner."))).toHaveLength(1);
    // ChatGPT has no system prompt switch: its name is in front of its turn.
    expect(all.some((r) => r.cli === "codex" && r.prompt.startsWith(chatPersona("Kindle")))).toBe(
      true,
    );
    // The agents answer under the names they were given, and the plan names them the same way.
    expect(view.messages.filter((m) => m.kind === "proposal").map((m) => m.body)).toEqual(
      expect.arrayContaining([expect.stringContaining("Ash's own plan:")]),
    );
    expect(view.steps.map((s) => s.owner)).toEqual(["claude-code", "codex"]);
    council.approve(c.id);
    await council.idle();
    view = await council.view(c.id);
    expect(view.phase).toBe("done");
    expect(readFileSync(path.join(view.folder, "plan.md"), "utf8")).toBe(
      "Step 1 by Ash.\nStep 2 by Cinder.\n",
    );
    db.close();
  }, 60_000);
});

/* ---------- The War Room: "Resume a past chat" for a project ---------- */

class ClaudeStandIn extends ClaudeCode {
  constructor() {
    super(process.execPath);
  }
  protected override build(o: RunOptions): string[] {
    return [script, "claude", ...super.build(o)];
  }
}
class CodexStandIn extends Codex {
  constructor() {
    super(process.execPath);
  }
  protected override build(o: RunOptions): string[] {
    return [script, "codex", ...super.build(o)];
  }
}

describe("the War Room resumes a past chat as a copy", () => {
  function engine() {
    // One program start per message here: the stand-in answers one message and ends.
    process.env.DC_WARM = "off";
    const db = new DatabaseSync(":memory:");
    db.exec(SCHEMA);
    const e = new Engine({
      db,
      dataDir: dir,
      workspaces: path.join(dir, "projects"),
      session: async () => ({}),
      cookieName: "dc_session",
      fakeRunner: true,
      sessionStores: stores,
      pcName: () => "Test PC",
    });
    stop.push(() => e.stop());
    const runners = (e.queue as unknown as { runners: Record<string, Runner> }).runners;
    runners["claude-code"] = new ClaudeStandIn();
    runners.codex = new CodexStandIn();
    e.engines.codex!.enabled = true;
    e.engines.codex!.binary = process.execPath;
    e.start();
    const say = async (text: string, name: string) => {
      await e.request({ text, project: "sandbox", engine: name });
      const end = Date.now() + 15_000;
      await new Promise((r) => setTimeout(r, 50));
      while (
        (e.queue.running.size || e.store.list().some((t) => t.state === "queued")) &&
        Date.now() < end
      )
        await new Promise((r) => setTimeout(r, 10));
      return e.store.messages("sandbox").at(-1)!;
    };
    return { e, say };
  }

  it("lists this PC's past chats for the picker, naming the PC", () => {
    const { e } = engine();
    const claude = e.pastChats("claude");
    expect(claude.pc).toBe("Test PC");
    expect(claude.chats.map((c) => c.title)).toEqual([
      "Plan a vegetable garden",
      "What should a bake sale flyer say?",
    ]);
    expect(e.pastChats("codex", "seed").chats.map((c) => c.id)).toEqual([FAKE_CHATS.codex[1].id]);
  });

  it("Claude Code: the next message starts from a copy, later ones continue it", async () => {
    const { e, say } = engine();
    const past = FAKE_CHATS.claude[0];
    expect(e.resumeFrom("sandbox", "claude-code", past.id)).toEqual({ title: past.title });
    expect(e.store.messages("sandbox").at(-1)!.text).toBe(
      'Your next message to Claude Code continues from a copy of "Plan a vegetable garden". The original chat stays as it is.',
    );
    const first = await say("Where were we?", "claude-code");
    expect(first.text).toContain(`I remember our earlier chat: "${past.first}"`);
    const a = runs().at(-1)!.args;
    expect(a.join(" ")).toContain(`--resume ${past.id} --fork-session`);
    const copy = e.store.setting<string | null>("session:sandbox:claude-code", null);
    expect(copy).toBeTruthy();
    expect(copy).not.toBe(past.id);
    // The choice was used once: the project's own conversation is the copy from here on.
    expect(e.store.setting("fork:sandbox:claude-code", null)).toBeNull();
    await say("And now?", "claude-code");
    const b = runs().at(-1)!.args;
    expect(after(b, "--resume")).toBe(copy);
    expect(b).not.toContain("--fork-session");
  }, 30_000);

  it("Codex: codex exec fork <id> - first, then codex exec resume <new id> -", async () => {
    const { e, say } = engine();
    const past = FAKE_CHATS.codex[0];
    e.resumeFrom("sandbox", "codex", past.id);
    const first = await say("Where were we?", "codex");
    expect(first.text).toContain(`I remember our earlier chat: "${past.first}"`);
    const a = runs().at(-1)!.args;
    expect(a.slice(0, 2)).toEqual(["exec", "fork"]);
    expect(a.slice(-2)).toEqual([past.id, "-"]);
    const copy = e.store.setting<string | null>("session:sandbox:codex", null);
    expect(copy).not.toBe(past.id);
    await say("And now?", "codex");
    const b = runs().at(-1)!.args;
    expect(b.slice(0, 2)).toEqual(["exec", "resume"]);
    expect(b.slice(-2)).toEqual([copy, "-"]);
  }, 30_000);

  it("a chat that is not on this PC is refused when picked, and fails clearly if it goes after", async () => {
    const { e, say } = engine();
    expect(() => e.resumeFrom("sandbox", "codex", "01a2b3c4-2222-7bbb-9bbb-0000000000ff")).toThrow(
      /That past Codex chat is not on this PC any more/,
    );
    expect(() => e.resumeFrom("sandbox", "ollama", FAKE_CHATS.claude[0].id)).toThrow(
      /Claude Code and Codex/,
    );
    // Picked, then removed before the next message.
    const past = FAKE_CHATS.claude[1];
    e.resumeFrom("sandbox", "claude-code", past.id);
    rmSync(
      path.join(
        stores.claudeHome,
        "projects",
        past.folder.replace(/[^A-Za-z0-9]/g, "-"),
        `${past.id}.jsonl`,
      ),
    );
    const failed = await say("Where were we?", "claude-code");
    expect(failed.role).toBe("sys");
    expect(failed.text).toContain(
      'The past chat "What should a bake sale flyer say?" is not on this PC any more',
    );
    expect(e.store.setting("fork:sandbox:claude-code", null)).toBeNull();
    expect(e.store.setting("session:sandbox:claude-code", null)).toBeNull();
  }, 30_000);

  it("every agent has a name and a picture of its own, kept for every project", () => {
    const { e } = engine();
    // Until the owner names them, they are called what their programs are called.
    expect(e.agents.list().map((a) => [a.engine, a.name, a.program, a.image])).toEqual([
      ["claude-code", "Claude Code", "claude-code", "forge"],
      ["codex", "Codex", "codex", "todo"],
      ["ollama", "Ollama", "ollama", "studio"],
    ]);
    e.agents.set("codex", { name: " Cinder ", image: "messenger" });
    e.agents.set("claude-code", { name: "Ash" });
    const look = e.config().engines;
    expect(look["claude-code"]).toMatchObject({
      label: "Claude Code",
      name: "Ash",
      image: "forge",
      program: "claude-code",
    });
    expect(look.codex).toMatchObject({ name: "Cinder", image: "messenger", program: "codex" });
    expect(look.ollama).toMatchObject({ name: "Ollama", image: "studio", program: "ollama" });
    // No two wear the same picture, and no two could be mistaken for each other by name.
    expect(() => e.agents.set("ollama", { image: "messenger" })).toThrow(
      "Cinder already wears that picture.",
    );
    expect(() => e.agents.set("ollama", { image: "nope" })).toThrow(
      "That picture is not one of Ember's.",
    );
    expect(() => e.agents.set("ollama", { name: "ash" })).toThrow(
      "Two agents cannot both be called ash.",
    );
    expect(() => e.agents.set("ollama", { name: "Codex" })).toThrow(
      "Two agents cannot both be called Codex.",
    );
    expect(() => e.agents.set("ollama", { name: "  " })).toThrow("Every agent needs a name.");
    expect(() => e.agents.set("nobody", { name: "Wick" })).toThrow("no such agent");
    expect(new Set(e.agents.list().map((a) => a.image)).size).toBe(3);
  });

  it("an agent nobody named is told nothing new, and a named one is told who is who", async () => {
    const { e, say } = engine();
    await say("Hello there", "claude-code");
    expect(runs().at(-1)!.prompt).not.toContain("<war-room>");
    e.agents.set("claude-code", { name: "Ash" });
    e.agents.set("codex", { name: "Cinder" });
    await say("And again", "claude-code");
    const told = runs().at(-1)!.prompt;
    expect(told).toContain("<war-room>");
    expect(told).toContain("In this War Room you are Ash, the Claude Code agent.");
    expect(told).toContain("The owner also works here with Cinder (Codex) and Ollama");
    expect(told).not.toContain("knows the owner");
    // The other AI reads the conversation so far under the names the owner gave.
    await say("What did the other one say?", "codex");
    const handed = runs().at(-1)!.prompt;
    expect(handed).toContain("In this War Room you are Cinder, the Codex agent.");
    expect(handed).toContain("Ash (Claude Code): Heard you: And again.");
  }, 30_000);

  it("the agent resumed from the chat that knows the owner says so, and the others are told to ask it", async () => {
    const { e, say } = engine();
    const past = FAKE_CHATS.claude[0];
    e.agents.set("claude-code", { name: "Rowan" });
    e.resumeFrom("sandbox", "claude-code", past.id, true);
    expect(
      e.store
        .messages("sandbox")
        .slice(-2)
        .map((m) => m.text),
    ).toEqual([
      'Your next message to Rowan continues from a copy of "Plan a vegetable garden". The original chat stays as it is.',
      "Rowan is the one that knows you in this project. The other agents are told to ask it about you.",
    ]);
    expect(e.config().projects.sandbox).toMatchObject({ knows: "claude-code" });
    const first = await say("What should I plant?", "claude-code");
    expect(first.text).toContain(`I remember our earlier chat: "${past.first}"`);
    const mine = runs().at(-1)!.prompt;
    expect(mine).toContain("You know the owner.");
    expect(mine).toContain("never guess about the owner");
    // Codex, in the same project, is told that seat exists, by its name, and to ask it.
    await say("Draft a planting calendar", "codex");
    const other = runs().at(-1)!.prompt;
    expect(other).toContain(
      "Rowan knows the owner: it holds their background from an earlier chat.",
    );
    expect(other).toContain("ask the owner to put the question to Rowan");
    expect(other).not.toContain("You know the owner.");
    // Another project has no such agent, and resuming another chat without the mark clears it.
    expect(e.agents.knower("sandbox")).toBe("claude-code");
    e.resumeFrom("sandbox", "claude-code", FAKE_CHATS.claude[1].id);
    expect(e.agents.knower("sandbox")).toBeNull();
    expect(e.config().projects.sandbox).not.toHaveProperty("knows");
  }, 30_000);
});
