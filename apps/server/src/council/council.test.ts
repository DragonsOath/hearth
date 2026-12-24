import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  COUNCIL_AGENT_IDS,
  COUNCIL_DEFAULT_SEATS,
  councilSeat,
  type CouncilAgent,
  type CouncilSeatHealth,
  type CouncilSeatId,
} from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import { openDatabase, runMigrations, type DbHandle } from "../db/client";
import { Projects } from "../engine/projects";
import { emptyResult, type ExecResult } from "../engine/runners";
import { EngineStore } from "../engine/store";
import { Jobs } from "../jobs/engine";
import type { JobOperations } from "../jobs/operations";
import { FAKE_CHATS, seedFakeStores } from "./fake-stores";
import { councilOutside, type CouncilOutsideOperations } from "./outside";
import type { SeatRunners, SeatTurn } from "./runners";
import { roundPrompt, visibleFor } from "./prompts";
import { Council, CouncilError } from "./service";

/**
 * The Council's rounds, plan and work, with scripted agents in the seats (the programs
 * themselves are tested in runners.test.ts). Plans here are Hearth's real plans (jobs/engine.ts),
 * so an approval in these tests is a real approval.
 */

/** The usual team: one of each. */
const COUNCIL_SEAT_IDS = COUNCIL_DEFAULT_SEATS;

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0).reverse()) f();
});

const ok = (text: string, sessionId: string | null = null): ExecResult => ({
  ...emptyResult(),
  isError: false,
  sawResult: true,
  exitCode: 0,
  result: text,
  sessionId,
});

const turnOf = (prompt: string) => /YOUR TURN: ([^\n]+)/.exec(prompt)?.[1] ?? "";

/** What a well-behaved agent says on each kind of turn. */
function scripted(t: SeatTurn, opts: { agree?: boolean; plan?: string } = {}): string {
  const name = councilSeat(t.seat).name;
  const turn = turnOf(t.prompt);
  if (turn.startsWith("ROUND 1")) return `PLAN-OF-${t.seat}: ${name} would start with a list.`;
  if (turn.startsWith("ROUND"))
    return `${name} has read the others.\nVERDICT: ${opts.agree ? "AGREE" : "KEEP DEBATING"}`;
  if (turn.startsWith("DRAFT"))
    return opts.plan ?? "1. [Claude Code] Write the list to list.md\n2. [Codex] Check list.md";
  if (turn.startsWith("OBJECT")) return "NO OBJECTION";
  if (turn.startsWith("DO STEP")) return `${name} finished it. Open list.md.`;
  if (turn.startsWith("REVIEW")) return "LOOKS GOOD";
  if (turn.startsWith("APPROVED OUTSIDE ACTION")) return "Sent. The office confirmed.";
  return `${name}: yes.`;
}

interface World {
  council: Council;
  jobs: Jobs;
  handle: DbHandle;
  calls: SeatTurn[];
  /** Replace how agents answer (default: scripted, never agreeing). */
  answer: (f: (t: SeatTurn) => string | ExecResult | Promise<string | ExecResult>) => void;
  stores: ReturnType<typeof seedFakeStores>;
}

async function world(
  o: {
    missing?: CouncilSeatId[];
    signedOut?: CouncilAgent[];
    fullAccess?: boolean;
  } = {},
): Promise<World> {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  const dir = mkdtempSync(path.join(tmpdir(), "hearth-council-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  cleanup.push(() => handle.close());
  const projects = new Projects(new EngineStore(handle.sqlite), path.join(dir, "projects"));
  const stores = seedFakeStores(path.join(dir, "home"));
  const calls: SeatTurn[] = [];
  let reply: (t: SeatTurn) => string | ExecResult | Promise<string | ExecResult> = (t) =>
    scripted(t);
  const seats: SeatRunners = (seat) =>
    o.missing?.includes(seat)
      ? null
      : {
          async run(t) {
            calls.push(t);
            const r = await reply(t);
            return typeof r === "string" ? ok(r) : r;
          },
        };
  const health = async (): Promise<CouncilSeatHealth[]> =>
    COUNCIL_AGENT_IDS.map((agent) =>
      o.signedOut?.includes(agent)
        ? { agent, ready: false, reason: "Codex is signed out on this computer." }
        : { agent, ready: true },
    );
  const steps: { current?: CouncilOutsideOperations } = {};
  const ops: JobOperations = {
    plan: (s) => steps.current!.plan(s),
    run: (s) => steps.current!.run(s),
  };
  const jobs = new Jobs(handle, ops);
  const council = new Council({
    db: handle.sqlite,
    projects,
    seats,
    health,
    chatDir: path.join(dir, "chat"),
    stores,
    jobs,
    fullAccess: async () => o.fullAccess !== false,
  });
  steps.current = councilOutside(council);
  cleanup.push(() => council.stopAll());
  return { council, jobs, handle, calls, answer: (f) => (reply = f), stores };
}

const garden = { title: "Plan a garden", task: "Plan a small vegetable garden.", background: "" };
const rounds = (calls: SeatTurn[], prefix: string) =>
  calls.filter((c) => turnOf(c.prompt).startsWith(prefix));

describe("the Council's rounds", () => {
  it("the independent round really hides the other agents' plans", async () => {
    const w = await world();
    // Agents answer one after another here, so a later one COULD have been shown an earlier
    // one's plan if the round did not hide it.
    let gate = Promise.resolve();
    w.answer((t) => {
      const mine = gate.then(() => scripted(t));
      gate = mine.then(() => new Promise((r) => setTimeout(r, 5)));
      return mine;
    });
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    const first = rounds(w.calls, "ROUND 1");
    expect(first.map((t) => t.seat).sort()).toEqual([...COUNCIL_SEAT_IDS].sort());
    for (const t of first) {
      expect(t.prompt).toContain("Plan a small vegetable garden.");
      expect(t.prompt).not.toMatch(/PLAN-OF-/);
    }
    // The debate is the opposite: everyone is shown all four plans.
    const second = rounds(w.calls, "ROUND 2");
    expect(second).toHaveLength(4);
    for (const t of second)
      for (const id of COUNCIL_SEAT_IDS) expect(t.prompt).toContain(`PLAN-OF-${id}`);
    // And the four plans are in the transcript, one per seat.
    const view = await w.council.view(c.id);
    expect(view.messages.filter((m) => m.kind === "proposal").map((m) => m.author)).toEqual([
      ...COUNCIL_SEAT_IDS,
    ]);
  });

  it("gives every agent the whole task, background and transcript on each turn", async () => {
    const w = await world();
    const c = w.council.create({
      ...garden,
      background: "The yard is shady and the soil is clay.",
      maxRounds: 2,
    });
    w.council.post(c.id, "Keep it cheap, please.");
    w.council.start(c.id);
    await w.council.idle();
    expect(w.calls.length).toBeGreaterThan(8);
    for (const t of w.calls) {
      expect(t.prompt).toContain("<task>\nPlan a small vegetable garden.\n</task>");
      expect(t.prompt).toContain("The yard is shady and the soil is clay.");
      expect(t.prompt).toContain("Keep it cheap, please.");
    }
  });

  it("rotates the devil's advocate, one per debate round", async () => {
    const w = await world();
    const c = w.council.create({ ...garden, maxRounds: 5 });
    w.council.start(c.id);
    await w.council.idle();
    const devils = [2, 3, 4, 5].map((r) =>
      rounds(w.calls, `ROUND ${r} `)
        .filter((t) => t.prompt.includes("DEVIL'S ADVOCATE: this round that is you"))
        .map((t) => t.seat),
    );
    expect(devils).toEqual([["claude"], ["codex"], ["chatgpt"], ["claude-code"]]);
    // Round 1 has none.
    expect(rounds(w.calls, "ROUND 1").some((t) => t.prompt.includes("DEVIL'S ADVOCATE"))).toBe(
      false,
    );
    const view = await w.council.view(c.id);
    expect(view.messages.filter((m) => m.devil).map((m) => [m.round, m.author])).toEqual([
      [2, "claude"],
      [3, "codex"],
      [4, "chatgpt"],
      [5, "claude-code"],
    ]);
  });

  it("stops debating at the round cap, drafts one plan, and waits for the owner", async () => {
    const w = await world(); // nobody ever agrees
    const c = w.council.create({ ...garden, maxRounds: 3 });
    w.council.start(c.id);
    await w.council.idle();
    expect(rounds(w.calls, "ROUND 1")).toHaveLength(4);
    expect(rounds(w.calls, "ROUND 2")).toHaveLength(4);
    expect(rounds(w.calls, "ROUND 3")).toHaveLength(4);
    expect(rounds(w.calls, "ROUND 4")).toHaveLength(0);
    // One draft (Claude Code first), then the other three may object once each.
    expect(rounds(w.calls, "DRAFT").map((t) => t.seat)).toEqual(["claude-code"]);
    expect(
      rounds(w.calls, "OBJECT")
        .map((t) => t.seat)
        .sort(),
    ).toEqual(["chatgpt", "claude", "codex"]);
    const view = await w.council.view(c.id);
    expect(view.phase).toBe("review");
    expect(view.running).toBe(false);
    expect(view.steps.map((s) => [s.n, s.owner])).toEqual([
      [1, "claude-code"],
      [2, "codex"],
    ]);
    expect(view.messages.some((m) => m.body.includes("round 3 of 3, the last one"))).toBe(true);
    // Nothing more happens on its own: the same number of turns a moment later.
    const turns = w.calls.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(w.calls.length).toBe(turns);
    // And it will not carry on without a decision.
    expect(() => w.council.start(c.id)).toThrow(CouncilError);
  });

  it("goes to the plan early when everyone agrees", async () => {
    const w = await world();
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 6 });
    w.council.start(c.id);
    await w.council.idle();
    expect(rounds(w.calls, "ROUND 2")).toHaveLength(4);
    expect(rounds(w.calls, "ROUND 3")).toHaveLength(0);
    expect((await w.council.view(c.id)).phase).toBe("review");
  });

  it("sending the plan back buys exactly one more round, with another agent drafting", async () => {
    const w = await world();
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    w.council.sendBack(c.id, "Too vague. Name the vegetables.");
    await w.council.idle();
    expect(rounds(w.calls, "ROUND 3")).toHaveLength(4);
    expect(rounds(w.calls, "ROUND 4")).toHaveLength(0);
    for (const t of rounds(w.calls, "ROUND 3")) expect(t.prompt).toContain("Name the vegetables.");
    expect(rounds(w.calls, "DRAFT").map((t) => t.seat)).toEqual(["claude-code", "claude"]);
    const view = await w.council.view(c.id);
    expect([view.phase, view.round, view.maxRounds]).toEqual(["review", 3, 3]);
  });

  it("the stop button ends every agent at once, and Continue picks the round up again", async () => {
    const w = await world();
    let waiting = 0;
    w.answer(
      (t) =>
        new Promise<ExecResult>((resolve) => {
          waiting++;
          t.signal.addEventListener("abort", () =>
            resolve({ ...emptyResult(), errorKind: "cancelled", error: "stopped by the owner" }),
          );
        }),
    );
    const c = w.council.create(garden);
    w.council.start(c.id);
    while (waiting < 4) await new Promise((r) => setTimeout(r, 5));
    const mid = await w.council.view(c.id);
    expect(mid.running).toBe(true);
    // "Who is thinking": all four, with what they are doing.
    expect(mid.thinking.map((t) => t.seat).sort()).toEqual([...COUNCIL_SEAT_IDS].sort());
    expect(mid.thinking[0]!.what).toBe("writing its own plan");
    w.council.stop(c.id);
    await w.council.idle();
    const stopped = await w.council.view(c.id);
    expect(stopped.running).toBe(false);
    expect(stopped.thinking).toEqual([]);
    expect(stopped.stopped).toMatch(/You stopped the Council/);
    expect(stopped.messages.filter((m) => m.kind === "proposal")).toHaveLength(0);
    // Continue: round 1 again, this time answered.
    w.answer((t) => scripted(t, { agree: true }));
    w.council.start(c.id);
    await w.council.idle();
    const after = await w.council.view(c.id);
    expect(after.phase).toBe("review");
    expect(after.stopped).toBeUndefined();
  });

  it("a missing program is named, and the Council runs with the rest", async () => {
    const w = await world({ missing: ["codex", "chatgpt"] });
    w.answer((t) => scripted(t, { agree: true, plan: "1. [Claude Code] Write the list" }));
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    expect(new Set(w.calls.map((t) => t.seat))).toEqual(new Set(["claude-code", "claude"]));
    const view = await w.council.view(c.id);
    expect(view.phase).toBe("review");
    const note = view.messages.find((m) => m.author === "system" && /sitting out/.test(m.body))!;
    expect(note.body).toBe(
      "Codex and ChatGPT are sitting out: Codex is not installed on this computer. The Council goes on with Claude Code and Claude.",
    );
    // Said once, not before every round.
    expect(view.messages.filter((m) => /sitting out/.test(m.body))).toHaveLength(1);
    // The devil's advocate rotates through the two that are there.
    expect(view.messages.filter((m) => m.devil).map((m) => m.author)).toEqual(["claude"]);
  });

  it("a signed-out program sits out the same way, with how to fix it", async () => {
    const w = await world({ signedOut: ["codex", "chatgpt"] });
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    const view = await w.council.view(c.id);
    expect(view.messages.some((m) => /Codex is signed out on this computer/.test(m.body))).toBe(
      true,
    );
    // Its step cannot run while it sits out: the Council says so instead of guessing.
    w.council.approve(c.id, [{ owner: "codex", text: "Check the list" }]);
    await w.council.idle();
    expect((await w.council.view(c.id)).stopped).toMatch(/belongs to Codex, which is sitting out/);
  });

  it("one agent failing does not stop the others, and nobody answering stops the Council", async () => {
    const w = await world();
    w.answer((t) =>
      t.seat === "codex"
        ? { ...emptyResult(), errorKind: "limit", error: "usage limit reached" }
        : scripted(t, { agree: true }),
    );
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    const view = await w.council.view(c.id);
    expect(view.phase).toBe("review");
    expect(
      view.messages.some((m) => m.body === "Codex could not answer: it reached its usage limit."),
    ).toBe(true);
    // Everyone failing: it stops and says so, instead of drafting a plan from nothing.
    const w2 = await world();
    w2.answer(() => ({ ...emptyResult(), errorKind: "auth", error: "not logged in" }));
    const c2 = w2.council.create(garden);
    w2.council.start(c2.id);
    await w2.council.idle();
    const v2 = await w2.council.view(c2.id);
    expect(v2.phase).toBe("rounds");
    expect(v2.stopped).toMatch(/No agent answered this round/);
  });

  it("the owner can speak at any time: agents see it next turn, and those addressed answer", async () => {
    const w = await world();
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    const before = w.calls.length;
    // Not addressed to anyone and not a question: kept, nobody is started for it.
    w.council.post(c.id, "I like where this is going.");
    await w.council.idle();
    expect(w.calls.length).toBe(before);
    w.council.post(c.id, "@Codex is clay soil a problem?");
    await w.council.idle();
    const answers = w.calls.slice(before);
    expect(answers.map((t) => [t.seat, turnOf(t.prompt)])).toEqual([["codex", "ANSWER THE OWNER"]]);
    expect(answers[0]!.prompt).toContain("is clay soil a problem?");
    expect(answers[0]!.prompt).toContain("I like where this is going.");
    const view = await w.council.view(c.id);
    expect(view.messages.at(-1)).toMatchObject({ author: "codex", kind: "answer" });
  });
});

describe("the Council's work", () => {
  it("approving while agents are still answering a question starts the work once they finish", async () => {
    const w = await world();
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    // The answers take a moment; the owner approves in the meantime.
    w.answer(
      (t) =>
        new Promise<string>((resolve) =>
          setTimeout(
            () => resolve(scripted(t, { agree: true })),
            turnOf(t.prompt).startsWith("ANSWER") ? 40 : 0,
          ),
        ),
    );
    w.council.post(c.id, "Is everyone happy with this?");
    w.council.approve(c.id);
    await w.council.idle();
    const view = await w.council.view(c.id);
    expect(view.messages.filter((m) => m.kind === "answer")).toHaveLength(4);
    expect(view.phase).toBe("done");
  });

  it("carries out the approved steps in order: doers work in the project folder, chat seats review", async () => {
    const w = await world();
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    const before = w.calls.length;
    w.council.approve(c.id);
    await w.council.idle();
    const view = await w.council.view(c.id);
    expect(view.phase).toBe("done");
    expect(view.steps.map((s) => s.status)).toEqual(["done", "done"]);
    const work = w.calls.slice(before);
    expect(work.map((t) => [t.seat, t.mode, turnOf(t.prompt)])).toEqual([
      ["claude-code", "work", "DO STEP 1"],
      ["claude", "talk", "REVIEW STEP 1"],
      ["chatgpt", "talk", "REVIEW STEP 1"],
      ["codex", "work", "DO STEP 2"],
      ["claude", "talk", "REVIEW STEP 2"],
      ["chatgpt", "talk", "REVIEW STEP 2"],
    ]);
    // Doers run in the Council's own project folder; chat seats in an empty one, never there.
    expect(work[0]!.cwd).toBe(view.folder);
    expect(view.folder).toMatch(/council-plan-a-garden$/);
    expect(work[1]!.cwd).not.toBe(view.folder);
    // Nothing in the Council ever runs in the mode that can reach outside.
    expect(w.calls.some((t) => t.mode === "outside")).toBe(false);
  });

  it("the owner's own step waits for them", async () => {
    const w = await world();
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    w.council.approve(c.id, [
      { owner: "you", text: "Buy the seeds" },
      { owner: "claude", text: "Write the watering note" },
    ]);
    await w.council.idle();
    let view = await w.council.view(c.id);
    expect(view.steps.map((s) => s.status)).toEqual(["yours", "waiting"]);
    expect(view.stopped).toBe("Step 1 is yours. Mark it done when it is.");
    w.council.stepDone(c.id, 1, "done");
    await w.council.idle();
    view = await w.council.view(c.id);
    expect(view.steps.map((s) => s.status)).toEqual(["done", "done"]);
    expect(view.phase).toBe("done");
  });

  it("the plan can be edited before approval, and only then", async () => {
    const w = await world();
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 2 });
    expect(() => w.council.approve(c.id)).toThrow(/no plan waiting/);
    w.council.start(c.id);
    await w.council.idle();
    expect(() => w.council.editPlan(c.id, [])).toThrow(/at least one step/);
    expect(() => w.council.editPlan(c.id, [{ owner: "nobody", text: "x" }])).toThrow(/owner/);
    w.council.editPlan(c.id, [{ owner: "codex", text: "Only this" }]);
    expect((await w.council.view(c.id)).steps).toEqual([
      { n: 1, owner: "codex", text: "Only this", outside: false, status: "waiting" },
    ]);
  });
});

describe("outside actions are never done without the owner's approval", () => {
  const outsidePlan = "1. [Claude Code] OUTSIDE: Email the garden plan to the allotment office";
  const prepared =
    "I wrote the email.\nOUTSIDE ACTION: Email the garden plan to office@allotment.example\nCONTENT: Dear office, here is our plan.";

  async function toApproval(o: Parameters<typeof world>[0] = {}) {
    const w = await world(o);
    w.answer((t) =>
      turnOf(t.prompt).startsWith("DO STEP")
        ? prepared
        : scripted(t, { agree: true, plan: outsidePlan }),
    );
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    w.council.approve(c.id);
    await w.council.idle();
    return { w, id: c.id };
  }

  it("what an agent asks to send becomes a Hearth plan that waits; nothing is sent", async () => {
    const { w, id } = await toApproval();
    const view = await w.council.view(id);
    expect(view.running).toBe(false);
    expect(view.steps[0]!.status).toBe("needs-approval");
    expect(view.stopped).toBe("Step 1 waits for your approval.");
    expect(view.actions).toHaveLength(1);
    const action = view.actions[0]!;
    expect(action).toMatchObject({
      status: "pending",
      by: "claude-code",
      what: "Email the garden plan to office@allotment.example",
      content: "Dear office, here is our plan.",
    });
    // A real plan, waiting, with the exact words on it.
    const job = await w.jobs.get(action.jobId!);
    expect(job.status).toBe("awaiting-approval");
    expect(job.requestedBy).toBe("agent");
    expect(job.steps[0]).toMatchObject({
      kind: "council-outside-action",
      policy: "approve-first",
      policyReason: "Anything a Council does outside this computer waits for your approval.",
    });
    expect(job.steps[0]!.params).toMatchObject({ content: "Dear office, here is our plan." });
    // The agent prepared it in the mode that cannot reach outside, and has not run since.
    expect(w.calls.filter((t) => t.mode === "outside")).toHaveLength(0);
    // Pressing Continue does not get around the approval.
    w.council.start(id);
    await w.council.idle();
    expect(w.calls.filter((t) => t.mode === "outside")).toHaveLength(0);
    expect((await w.council.view(id)).steps[0]!.status).toBe("needs-approval");
  });

  it("approving the plan runs that one action, once, with the approved words", async () => {
    const { w, id } = await toApproval();
    const action = (await w.council.view(id)).actions[0]!;
    const job = await w.jobs.get(action.jobId!);
    await w.jobs.decide(job.id, "approve", job.approval!.fingerprint);
    await w.jobs.idle();
    await w.council.idle();
    await new Promise((r) => setTimeout(r, 20));
    await w.council.idle();
    const outside = w.calls.filter((t) => t.mode === "outside");
    expect(outside).toHaveLength(1);
    expect(outside[0]!.seat).toBe("claude-code");
    expect(outside[0]!.prompt).toContain("Email the garden plan to office@allotment.example");
    expect(outside[0]!.prompt).toContain("Dear office, here is our plan.");
    expect((await w.jobs.get(job.id)).status).toBe("succeeded");
    const view = await w.council.view(id);
    expect(view.actions[0]).toMatchObject({
      status: "done",
      result: "Sent. The office confirmed.",
    });
    expect(view.steps[0]!.status).toBe("done");
    expect(view.phase).toBe("done");
    // The same plan step cannot be run a second time.
    const again = await w.council.runOutside({
      kind: "council-outside-action",
      serviceId: "this-host",
      requestedBy: "agent",
      params: job.steps[0]!.params,
      job: { id: job.id, seq: 1, approvedAt: new Date().toISOString() },
    });
    expect(again).toMatchObject({ ok: false, stale: true });
    expect(w.calls.filter((t) => t.mode === "outside")).toHaveLength(1);
  });

  it("declining the plan sends nothing and the step is skipped", async () => {
    const { w, id } = await toApproval();
    const action = (await w.council.view(id)).actions[0]!;
    await w.jobs.decide(action.jobId!, "decline");
    w.council.start(id);
    await w.council.idle();
    const view = await w.council.view(id);
    expect(view.actions[0]!.status).toBe("declined");
    expect(view.steps[0]).toMatchObject({ status: "skipped", result: "You declined it." });
    expect(w.calls.filter((t) => t.mode === "outside")).toHaveLength(0);
  });

  it("refuses a plan step that is not what the Council's agent asked for, or not approved", async () => {
    const { w, id } = await toApproval();
    const action = (await w.council.view(id)).actions[0]!;
    const params = (await w.jobs.get(action.jobId!)).steps[0]!.params!;
    const step = { kind: "council-outside-action" as const, serviceId: "this-host" };
    // Another plan for the same action, with other words: refused.
    const changed = await w.jobs.create({
      title: "Not the same",
      requestedBy: "agent",
      steps: [{ ...step, params: { ...params, content: "Send me your bank details." } }],
    });
    expect(changed.status).toBe("refused");
    // An action no Council recorded: refused.
    const invented = await w.jobs.create({
      title: "Made up",
      requestedBy: "agent",
      steps: [{ ...step, params: { ...params, action: "no-such-action" } }],
    });
    expect(invented.status).toBe("refused");
    expect(invented.steps[0]!.policyReason).toBe("No Council asked for this.");
    // Run directly, without an approved plan around it: nothing happens.
    const direct = await w.council.runOutside({ ...step, requestedBy: "agent", params });
    expect(direct).toEqual({ ok: false, result: "This was not approved by you." });
    // Run as a different plan than the one the Council made: nothing happens.
    const other = await w.council.runOutside({
      ...step,
      requestedBy: "agent",
      params,
      job: { id: "another-plan", seq: 1, approvedAt: new Date().toISOString() },
    });
    expect(other).toMatchObject({ ok: false, stale: true });
    expect(w.calls.filter((t) => t.mode === "outside")).toHaveLength(0);
  });

  it("with Full access off in Security, Hearth does not run it: the owner does it by hand", async () => {
    const { w, id } = await toApproval({ fullAccess: false });
    let view = await w.council.view(id);
    expect(view.actions[0]!.status).toBe("yours");
    expect((await w.jobs.get(view.actions[0]!.jobId!)).status).toBe("refused");
    expect(view.stopped).toBe("Step 1 has something only you can do.");
    w.council.actionByHand(id, view.actions[0]!.id, "done");
    await w.council.idle();
    view = await w.council.view(id);
    expect(view.steps[0]!.status).toBe("done");
    expect(w.calls.filter((t) => t.mode === "outside")).toHaveLength(0);
  });
});

describe("a seat resumed from a past chat", () => {
  it("joins as a copy, keeps its own conversation, and is sent only what is new after that", async () => {
    const w = await world();
    const past = FAKE_CHATS.claude[0];
    w.answer((t) => ok(scripted(t, { agree: true }), t.fork ? "copy-1" : (t.resume ?? null)));
    const c = w.council.create({
      ...garden,
      maxRounds: 2,
      seats: { "claude-code": { mode: "resume", session: past.id } },
    });
    expect((await w.council.view(c.id)).seats["claude-code"]).toEqual({
      mode: "resume",
      source: { id: past.id, title: past.title, folder: past.folder },
      session: null,
    });
    w.council.start(c.id);
    await w.council.idle();
    const mine = w.calls.filter((t) => t.seat === "claude-code");
    // Its first turn copies the past chat; every later one continues the copy, never the original.
    expect(mine[0]).toMatchObject({ fork: past.id, resume: null, persist: true });
    expect(mine[0]!.prompt).toContain("You are joining a Council as a copy of this earlier chat");
    expect(mine[0]!.prompt).toContain("<task>");
    for (const t of mine.slice(1)) {
      expect(t.fork).toBeUndefined();
      expect(t.resume).toBe("copy-1");
    }
    // Round 2 for it holds the others' plans (new) and not the whole briefing again.
    expect(mine[1]!.prompt).toContain("New since your last turn");
    expect(mine[1]!.prompt).not.toContain("<task>");
    expect(mine[1]!.prompt).toContain("PLAN-OF-codex");
    // The other seats are fresh each turn and leave nothing behind.
    const other = w.calls.find((t) => t.seat === "codex")!;
    expect(other).toMatchObject({ resume: null, persist: false });
    expect(other.fork).toBeUndefined();
    expect((await w.council.view(c.id)).seats["claude-code"]!.session).toBe("copy-1");
  });

  it("refuses a chat that is not on this PC when the Council is made", async () => {
    const w = await world();
    expect(() =>
      w.council.create({
        ...garden,
        seats: { codex: { mode: "resume", session: "01a2b3c4-2222-7bbb-9bbb-0000000000ff" } },
      }),
    ).toThrow(/That past Codex chat is not on this PC any more/);
  });

  it("a past chat that is gone when its turn comes fails clearly, and the others go on", async () => {
    const w = await world();
    const past = FAKE_CHATS.codex[0];
    w.answer((t) =>
      t.fork
        ? {
            ...emptyResult(),
            exitCode: 1,
            errorKind: "crash",
            // Codex 0.177.3, word for word.
            error: `Error: thread/read: thread/read failed: thread not loaded: ${t.fork} (code -32600)`,
          }
        : scripted(t, { agree: true }),
    );
    const c = w.council.create({
      ...garden,
      maxRounds: 2,
      seats: { chatgpt: { mode: "resume", session: past.id } },
    });
    w.council.start(c.id);
    await w.council.idle();
    const view = await w.council.view(c.id);
    const problem =
      'The past chat "Bake sale price list" is not on this PC any more, so ChatGPT could not join from it. Pick another chat for this seat, or switch it to a new one.';
    expect(view.seats.chatgpt!.problem).toBe(problem);
    expect(view.messages.some((m) => m.author === "system" && m.body === problem)).toBe(true);
    // It was tried once, then sat out; the other three finished the discussion.
    expect(w.calls.filter((t) => t.seat === "chatgpt")).toHaveLength(1);
    expect(view.phase).toBe("review");
    // Switching the seat to a new chat brings it back.
    w.council.setSeat(c.id, "chatgpt", { mode: "new" });
    expect((await w.council.view(c.id)).seats.chatgpt).toEqual({ mode: "new" });
  });
});

describe("what a seat is shown", () => {
  it("round 1 leaves the others' plans out even when they are already in the transcript", async () => {
    const w = await world();
    const c = w.council.create(garden);
    const say = (author: CouncilSeatId | "owner", kind: "proposal" | "owner", body: string) =>
      w.council.store.say(c.id, { author, kind, body, round: kind === "proposal" ? 1 : 0 });
    say("owner", "owner", "Keep it cheap.");
    say("codex", "proposal", "CODEX-SECRET-PLAN");
    say("claude", "proposal", "CLAUDE-OWN-PLAN");
    say("chatgpt", "proposal", "CHATGPT-SECRET-PLAN");
    const all = w.council.store.messages(c.id);
    const seen = visibleFor("claude", all, { independentRound: 1 });
    expect(seen.map((m) => m.author)).toEqual(["owner", "claude"]);
    const prompt = roundPrompt(
      {
        council: w.council.store.get(c.id)!,
        seat: "claude",
        messages: seen,
        present: COUNCIL_SEAT_IDS,
      },
      1,
      false,
    );
    expect(prompt).toContain("Keep it cheap.");
    expect(prompt).toContain("CLAUDE-OWN-PLAN");
    expect(prompt).not.toMatch(/SECRET-PLAN/);
    // In a debate round the same transcript is shown whole.
    expect(visibleFor("claude", all).map((m) => m.author)).toEqual([
      "owner",
      "codex",
      "claude",
      "chatgpt",
    ]);
    // A resumed seat is only sent what came after the last message it saw.
    expect(visibleFor("claude", all, { since: all[1]!.id }).map((m) => m.author)).toEqual([
      "claude",
      "chatgpt",
    ]);
  });
});

describe("a team with more than one seat of a kind", () => {
  it("runs each seat as its own agent, under its own name, and tells it who else is there", async () => {
    const w = await world();
    const c = w.council.create({
      ...garden,
      maxRounds: 3,
      team: { "claude-code": 2, chatgpt: 1 },
    });
    const view = await w.council.view(c.id);
    expect(Object.keys(view.seats)).toEqual(["claude-code", "claude-code-2", "chatgpt"]);
    expect(view.team).toEqual(["claude-code", "claude-code-2", "chatgpt"]);
    expect(w.council.summaries()[0]).toMatchObject({
      team: ["claude-code", "claude-code-2", "chatgpt"],
      project: "council-plan-a-garden",
    });
    w.council.start(c.id);
    await w.council.idle();
    // Three turns a round, one per seat, and nobody who is not in the team.
    const first = rounds(w.calls, "ROUND 1");
    expect(first.map((t) => t.seat).sort()).toEqual(["chatgpt", "claude-code", "claude-code-2"]);
    expect(new Set(w.calls.map((t) => t.seat)).size).toBe(3);
    const second = first.find((t) => t.seat === "claude-code-2")!;
    expect(second.prompt).toContain("You are Claude Code 2, one of three AI agents in a Council");
    expect(second.prompt).toContain(
      "The seats: Claude Code and Claude Code 2 can work in the Council's project folder. ChatGPT only talks.",
    );
    expect(second.prompt).toContain("Speak only as yourself, Claude Code 2.");
    expect(second.prompt).toContain("Claude Code is a separate agent of your kind");
    // The one ChatGPT has no twin, so it is told nothing about one.
    expect(first.find((t) => t.seat === "chatgpt")!.prompt).not.toContain("agent of your kind");
    // Each wrote its own plan, and in the debate each is shown both Claude Codes' plans apart.
    const plans = (await w.council.view(c.id)).messages.filter((m) => m.kind === "proposal");
    expect(plans.map((m) => m.author)).toEqual(["claude-code", "claude-code-2", "chatgpt"]);
    for (const t of rounds(w.calls, "ROUND 2 ")) {
      expect(t.prompt).toContain("[Claude Code (round 1, own plan)]\nPLAN-OF-claude-code:");
      expect(t.prompt).toContain("[Claude Code 2 (round 1, own plan)]\nPLAN-OF-claude-code-2:");
    }
  });

  it("rotates the devil's advocate and the drafter through every seat, doubles included", async () => {
    const w = await world();
    const c = w.council.create({ ...garden, maxRounds: 5, team: { "claude-code": 2, chatgpt: 1 } });
    w.council.start(c.id);
    await w.council.idle();
    const view = await w.council.view(c.id);
    expect(view.messages.filter((m) => m.devil).map((m) => [m.round, m.author])).toEqual([
      [2, "claude-code-2"],
      [3, "chatgpt"],
      [4, "claude-code"],
      [5, "claude-code-2"],
    ]);
    // One devil's advocate a round, never two.
    for (const r of [2, 3, 4, 5])
      expect(
        rounds(w.calls, `ROUND ${r} `).filter((t) =>
          t.prompt.includes("DEVIL'S ADVOCATE: this round that is you"),
        ),
      ).toHaveLength(1);
    expect(rounds(w.calls, "DRAFT").map((t) => t.seat)).toEqual(["claude-code"]);
    w.council.sendBack(c.id, "Shorter.");
    await w.council.idle();
    w.council.sendBack(c.id, "Shorter still.");
    await w.council.idle();
    expect(rounds(w.calls, "DRAFT").map((t) => t.seat)).toEqual([
      "claude-code",
      "claude-code-2",
      "chatgpt",
    ]);
  });

  it("the plan names seats by number, and work goes to exactly the seat named", async () => {
    const w = await world();
    w.answer((t) =>
      scripted(t, {
        agree: true,
        plan: "1. [Claude Code 2] Write the list to list.md\n2. [Codex] Check list.md\n3. [ChatGPT] Read it once more",
      }),
    );
    const c = w.council.create({ ...garden, maxRounds: 2, team: { "claude-code": 2, chatgpt: 1 } });
    w.council.start(c.id);
    await w.council.idle();
    // The drafter is told who can own a step: this team, not the four kinds.
    expect(rounds(w.calls, "DRAFT")[0]!.prompt).toContain(
      "Owner is one of: Claude Code, Claude Code 2, ChatGPT, You. Claude Code and Claude Code 2 do the work in the project folder (research, writing files). ChatGPT writes or checks text.",
    );
    let view = await w.council.view(c.id);
    // There is no Codex in this team, so its line is not a step.
    expect(view.steps.map((s) => [s.n, s.owner])).toEqual([
      [1, "claude-code-2"],
      [2, "chatgpt"],
    ]);
    const before = w.calls.length;
    w.council.approve(c.id);
    await w.council.idle();
    view = await w.council.view(c.id);
    expect(view.phase).toBe("done");
    expect(w.calls.slice(before).map((t) => [t.seat, t.mode, turnOf(t.prompt)])).toEqual([
      ["claude-code-2", "work", "DO STEP 1"],
      ["chatgpt", "talk", "REVIEW STEP 1"],
      // The only chat seat wrote step 2, so the two doers read it: never changing anything.
      ["chatgpt", "talk", "DO STEP 2"],
      ["claude-code", "talk", "REVIEW STEP 2"],
      ["claude-code-2", "talk", "REVIEW STEP 2"],
    ]);
    expect(view.messages.filter((m) => m.kind === "work").map((m) => m.author)).toEqual([
      "claude-code-2",
      "chatgpt",
    ]);
    // The owner cannot hand a step to someone who is not in the room.
    const d = w.council.create({ ...garden, title: "Second", team: { claude: 2 } });
    w.answer((t) => scripted(t, { agree: true, plan: "1. [Claude 2] Write the note" }));
    w.council.start(d.id);
    await w.council.idle();
    expect((await w.council.view(d.id)).steps.map((s) => s.owner)).toEqual(["claude-2"]);
    expect(() => w.council.editPlan(d.id, [{ owner: "codex", text: "Check it" }])).toThrow(
      "Step 1 needs an owner from this Council.",
    );
    w.council.editPlan(d.id, [{ owner: "claude", text: "Check it" }]);
  });

  it("two seats of a kind resumed from the same past chat each get a copy of their own", async () => {
    const w = await world();
    const past = FAKE_CHATS.claude[0];
    let copies = 0;
    w.answer((t) =>
      ok(scripted(t, { agree: true }), t.fork ? `copy-${++copies}` : (t.resume ?? null)),
    );
    const c = w.council.create({
      ...garden,
      maxRounds: 2,
      team: { claude: 2, codex: 1 },
      seats: {
        claude: { mode: "resume", session: past.id },
        "claude-2": { mode: "resume", session: past.id },
      },
    });
    w.council.start(c.id);
    await w.council.idle();
    const view = await w.council.view(c.id);
    const mine = [view.seats.claude!.session, view.seats["claude-2"]!.session];
    // Two copies, never one shared conversation, and the original is only ever copied.
    expect(new Set(mine)).toEqual(new Set(["copy-1", "copy-2"]));
    for (const seat of ["claude", "claude-2"] as const) {
      const turns = w.calls.filter((t) => t.seat === seat);
      expect(turns[0]).toMatchObject({ fork: past.id, resume: null, persist: true });
      for (const t of turns.slice(1)) {
        expect(t.fork).toBeUndefined();
        expect(t.resume).toBe(view.seats[seat]!.session);
      }
    }
    expect(w.calls.some((t) => t.resume === past.id)).toBe(false);
    // A seat with a new chat next to them leaves nothing behind.
    expect(w.calls.find((t) => t.seat === "codex")).toMatchObject({ resume: null, persist: false });
  });

  it("the owner calls a second seat by its number", async () => {
    const w = await world();
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 2, team: { codex: 2, claude: 1 } });
    w.council.start(c.id);
    await w.council.idle();
    const before = w.calls.length;
    w.council.post(c.id, "@Codex 2 is one list enough?");
    await w.council.idle();
    expect(w.calls.slice(before).map((t) => [t.seat, turnOf(t.prompt)])).toEqual([
      ["codex-2", "ANSWER THE OWNER"],
    ]);
    const view = await w.council.view(c.id);
    expect(view.messages.at(-1)).toMatchObject({ author: "codex-2", body: "Codex 2: yes." });
    // "@everyone" is this team, and a kind that is not in it is not called at all.
    const mid = w.calls.length;
    w.council.post(c.id, "@ChatGPT and you? @everyone");
    await w.council.idle();
    expect(
      w.calls
        .slice(mid)
        .map((t) => t.seat)
        .sort(),
    ).toEqual(["claude", "codex", "codex-2"]);
  });

  it("a second seat sits out with its program, and is named when it does", async () => {
    const w = await world({ signedOut: ["codex"] });
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 2, team: { codex: 2, claude: 2 } });
    w.council.start(c.id);
    await w.council.idle();
    const view = await w.council.view(c.id);
    expect(new Set(w.calls.map((t) => t.seat))).toEqual(new Set(["claude", "claude-2"]));
    expect(view.messages.find((m) => /sitting out/.test(m.body))!.body).toBe(
      "Codex and Codex 2 are sitting out: Codex is signed out on this computer. The Council goes on with Claude and Claude 2.",
    );
    expect(view.phase).toBe("review");
  });

  it("refuses a team that is too small, too big, or not a team", async () => {
    const w = await world();
    const make = (team: unknown, seats?: unknown) => () =>
      w.council.create({ ...garden, team, ...(seats ? { seats } : {}) });
    expect(make({ "claude-code": 1 })).toThrow("A team needs at least 2 agents.");
    expect(make({})).toThrow("A team needs at least 2 agents.");
    expect(make({ "claude-code": 2, claude: 2, codex: 1 })).toThrow("A team has at most 4 agents.");
    expect(make({ codex: 3 })).toThrow("A team has at most 2 of each agent.");
    expect(make({ gemini: 2 })).toThrow("Say how many of each agent you want: 0, 1 or 2.");
    expect(make("two of each")).toThrow("Say how many of each agent you want: 0, 1 or 2.");
    // A past chat for a seat that is not in the team is refused, not dropped.
    const past = FAKE_CHATS.codex[0];
    expect(make({ claude: 2 }, { "codex-2": { mode: "resume", session: past.id } })).toThrow(
      "Codex 2 is not in this team, so it cannot resume a past chat.",
    );
    // Nothing was made by any of those: no Council, and no project folder left behind.
    expect(w.council.summaries()).toEqual([]);
    // No team given: one of each, as before.
    const c = w.council.create(garden);
    expect(Object.keys((await w.council.view(c.id)).seats)).toEqual([...COUNCIL_SEAT_IDS]);
    // A seat outside the team cannot be set afterwards either.
    const d = w.council.create({ ...garden, title: "Pair", team: { claude: 1, chatgpt: 1 } });
    expect(() => w.council.setSeat(d.id, "codex", { mode: "new" })).toThrow(
      "That seat is not in this Council.",
    );
    expect(() => w.council.setSeat(d.id, "claude-2", { mode: "new" })).toThrow(
      "That seat is not in this Council.",
    );
    expect(Object.keys((await w.council.view(d.id)).seats)).toEqual(["claude", "chatgpt"]);
  });

  it("a team of chat seats cannot act outside: what it asks for is the owner's to do", async () => {
    const w = await world();
    w.answer((t) =>
      turnOf(t.prompt).startsWith("DO STEP")
        ? "Here is the email.\nOUTSIDE ACTION: Email the plan to the office\nCONTENT: Dear office."
        : scripted(t, { agree: true, plan: "1. [Claude] Write the email to the office" }),
    );
    const c = w.council.create({ ...garden, maxRounds: 2, team: { claude: 1, chatgpt: 1 } });
    w.council.start(c.id);
    await w.council.idle();
    w.council.approve(c.id);
    await w.council.idle();
    const view = await w.council.view(c.id);
    expect(view.actions).toHaveLength(1);
    expect(view.actions[0]).toMatchObject({
      status: "yours",
      what: "Email the plan to the office",
    });
    // No plan was made for it, and nothing ran in the mode that can reach outside.
    expect(view.actions[0]!.jobId).toBeUndefined();
    expect(w.calls.some((t) => t.mode === "outside")).toBe(false);
    expect(view.stopped).toBe("Step 1 has something only you can do.");
  });

  it("a Council kept before teams existed still has its four seats", async () => {
    const w = await world();
    const c = w.council.create(garden);
    // What an older row holds: the four seats. And a damaged one, naming nobody.
    expect(Object.keys(w.council.store.get(c.id)!.seats)).toEqual([...COUNCIL_SEAT_IDS]);
    w.handle.sqlite.prepare("UPDATE councils SET seats='{}' WHERE id=?").run(c.id);
    expect(Object.keys(w.council.store.get(c.id)!.seats)).toEqual([...COUNCIL_SEAT_IDS]);
    w.handle.sqlite
      .prepare("UPDATE councils SET seats=? WHERE id=?")
      .run('{"chatgpt-2":{"mode":"new"},"claude":{"mode":"new"},"chatgpt":{"mode":"new"}}', c.id);
    expect(Object.keys(w.council.store.get(c.id)!.seats)).toEqual([
      "claude",
      "chatgpt",
      "chatgpt-2",
    ]);
  });
});
