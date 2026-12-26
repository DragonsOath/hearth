import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  COUNCIL_AGENT_IDS,
  COUNCIL_DEFAULT_SEATS,
  councilProfiles,
  councilSeat,
  type CouncilAgent,
  type CouncilSeatHealth,
  type CouncilSeatId,
} from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import { RoomDocuments } from "../documents/store";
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
  documents: RoomDocuments;
  projects: Projects;
  /** What the agents asked the owner for admin rights for: [Council, reason]. */
  adminAsks: [string, string][];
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
  const documents = new RoomDocuments({ root: path.join(dir, "room-documents") });
  const calls: SeatTurn[] = [];
  const adminAsks: [string, string][] = [];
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
    documents,
    stores,
    jobs,
    fullAccess: async () => o.fullAccess !== false,
    askAdminRights: (id, reason) => void adminAsks.push([id, reason]),
  });
  steps.current = councilOutside(council);
  cleanup.push(() => council.stopAll());
  return {
    council,
    jobs,
    handle,
    calls,
    answer: (f) => (reply = f),
    stores,
    documents,
    projects,
    adminAsks,
  };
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

  it("the stop button also ends agents answering the owner, before Start or after", async () => {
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
    w.council.post(c.id, "Can everyone hear me?");
    while (waiting < 4) await new Promise((r) => setTimeout(r, 5));
    const mid = await w.council.view(c.id);
    // Running, so the room shows Stop, and what they are doing.
    expect(mid.running).toBe(true);
    expect(mid.thinking.every((t) => t.what === "answering you")).toBe(true);
    w.council.stop(c.id);
    await w.council.idle();
    const after = await w.council.view(c.id);
    expect(after).toMatchObject({ running: false, phase: "draft", thinking: [] });
    expect(after.messages.filter((m) => m.kind === "answer")).toHaveLength(0);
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

  it("approves step by step: a skipped step keeps its number, is marked, and is never run", async () => {
    const w = await world();
    w.answer((t) =>
      scripted(t, {
        agree: true,
        plan: [
          "1. [Claude Code] Write list.md",
          "2. [Codex] Apply to three markets",
          "3. [Codex] Check list.md",
        ].join("\n"),
      }),
    );
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    const plan = (await w.council.view(c.id)).steps;
    expect(plan).toHaveLength(3);
    const before = w.calls.length;
    w.council.approve(
      c.id,
      plan.map((s) => ({ owner: s.owner, text: s.text, outside: s.outside, skip: s.n === 2 })),
    );
    await w.council.idle();
    const view = await w.council.view(c.id);
    expect(view.steps.map((s) => [s.n, s.status])).toEqual([
      [1, "done"],
      [2, "skipped"],
      [3, "done"],
    ]);
    expect(view.steps[1]!.result).toBe("You skipped this.");
    // Nobody was asked to do step 2.
    const work = w.calls.slice(before).filter((t) => turnOf(t.prompt).startsWith("DO STEP"));
    expect(work.map((t) => turnOf(t.prompt))).not.toContainEqual(
      expect.stringMatching(/^DO STEP 2/),
    );
    expect(work.length).toBeGreaterThan(0);
    expect(view.messages.map((m) => m.body)).toContainEqual(
      expect.stringContaining("You approved 2 of 3 steps and skipped 1."),
    );
    expect(view.phase).toBe("done");
  });

  it("refuses an approval that skips every step", async () => {
    const w = await world();
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    const plan = (await w.council.view(c.id)).steps;
    expect(() =>
      w.council.approve(
        c.id,
        plan.map((s) => ({ owner: s.owner, text: s.text, outside: s.outside, skip: true })),
      ),
    ).toThrow("Keep at least one step to approve, or send the plan back.");
    expect((await w.council.view(c.id)).phase).toBe("review");
    // A skip in a plain edit is not a skip: editing never changes what runs.
    w.council.editPlan(
      c.id,
      plan.map((s) => ({ owner: s.owner, text: s.text, outside: s.outside, skip: true })),
    );
    expect((await w.council.view(c.id)).steps.every((s) => s.status === "waiting")).toBe(true);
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
      // A seat nobody named is called what its kind is called, and wears the first picture.
      name: "Claude Code",
      image: "forge",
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
    expect((await w.council.view(c.id)).seats.chatgpt).toEqual({
      mode: "new",
      name: "ChatGPT",
      image: "curator",
    });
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
    expect(make({ "claude-code": 2, claude: 2, codex: 2, chatgpt: 1 })).toThrow(
      "A team has at most 6 agents. Take one away to add another.",
    );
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

  it("a team of six is a team: every seat plans, and each is told there are six", async () => {
    const w = await world();
    w.answer((t) => scripted(t, { agree: true }));
    const six = { "claude-code": 2, claude: 2, codex: 1, chatgpt: 1 };
    const c = w.council.create({ ...garden, maxRounds: 2, team: six });
    w.council.start(c.id);
    await w.council.idle();
    const view = await w.council.view(c.id);
    expect(Object.keys(view.seats)).toHaveLength(6);
    // Six plans in round 1, one from each seat.
    const plans = view.messages.filter((m) => m.kind === "proposal");
    expect(new Set(plans.map((m) => m.author)).size).toBe(6);
    expect(w.calls.find((t) => t.seat === "chatgpt")!.prompt).toContain(
      "one of six AI agents in a Council",
    );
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

describe("every seat has a name and a picture of its own", () => {
  /** A team of four, named by the owner. */
  const named = {
    "claude-code": { mode: "new", name: "Ash", image: "todo" },
    claude: { mode: "new", name: "Spark", image: "studio" },
    codex: { mode: "new", name: "Cinder", image: "forge" },
    chatgpt: { mode: "new", name: "Kindle", image: "curator" },
  };
  const header = (w: World, seat: CouncilSeatId, turn = "ROUND 1") =>
    rounds(w.calls, turn).find((t) => t.seat === seat)!.prompt;

  it("keeps each seat's name and picture, and tells every agent who is who", async () => {
    const w = await world();
    w.answer((t) => `${t.name} speaking.\nVERDICT: AGREE`);
    const c = w.council.create({ ...garden, maxRounds: 2, seats: named });
    const seats = (await w.council.view(c.id)).seats;
    expect(seats["claude-code"]).toMatchObject({ name: "Ash", image: "todo" });
    expect(seats.chatgpt).toMatchObject({ name: "Kindle", image: "curator" });
    expect(councilProfiles(seats).map((p) => [p.name, p.runsOn, p.image])).toEqual([
      ["Ash", "Claude Code", "todo"],
      ["Spark", "Claude", "studio"],
      ["Cinder", "Codex", "forge"],
      ["Kindle", "ChatGPT", "curator"],
    ]);
    w.council.start(c.id);
    await w.council.idle();
    // Each run is told its own name (the chat seats speak under it), and the prompt names all four
    // with what each runs on, so they call each other by name.
    expect(rounds(w.calls, "ROUND 1").map((t) => t.name)).toEqual(
      expect.arrayContaining(["Ash", "Spark", "Cinder", "Kindle"]),
    );
    const mine = header(w, "codex");
    expect(mine).toContain("You are Cinder, a Codex agent and one of four AI agents");
    expect(mine).toContain(
      "Ash (Claude Code) and Cinder (Codex) can work in the Council's project folder.",
    );
    expect(mine).toContain("Spark (Claude) and Kindle (ChatGPT) only talk.");
    expect(mine).toContain("Call each other by these names.");
    expect(mine).toContain("Speak only as yourself, Cinder.");
    // The transcript an agent reads carries the same names.
    expect(header(w, "claude", "ROUND 2")).toContain("[Ash (round 1, own plan)]");
    const said = (await w.council.view(c.id)).messages.filter((m) => m.kind === "proposal");
    expect(said.map((m) => m.body)).toContain("Ash speaking.\nVERDICT: AGREE");
  });

  it("the plan and the owner name seats by the names they were given", async () => {
    const w = await world();
    w.answer((t) =>
      scripted(t, {
        agree: true,
        plan: "1. [Cinder] Write the list to list.md\n2. [Spark] Check the wording\n3. [Ash (Claude Code)] Tidy list.md",
      }),
    );
    const c = w.council.create({ ...garden, maxRounds: 2, seats: named });
    w.council.start(c.id);
    await w.council.idle();
    const view = await w.council.view(c.id);
    expect(view.steps.map((s) => s.owner)).toEqual(["codex", "claude", "claude-code"]);
    // The drafter was told the owners by their given names.
    expect(rounds(w.calls, "DRAFT")[0]!.prompt).toContain(
      "Owner is one of: Ash, Cinder, Spark, Kindle, You.",
    );
    // "@Kindle" is the ChatGPT seat, and only it answers.
    w.calls.length = 0;
    w.council.post(c.id, "@Kindle is three steps enough?");
    await w.council.idle();
    expect(w.calls.map((t) => t.seat)).toEqual(["chatgpt"]);
  });

  it("no two seats wear the same picture, in a new Council or a changed seat", async () => {
    const w = await world();
    expect(() =>
      w.council.create({
        ...garden,
        seats: { ...named, codex: { mode: "new", name: "Cinder", image: "todo" } },
      }),
    ).toThrow("Two seats cannot wear the same picture");
    expect(() =>
      w.council.create({ ...garden, seats: { claude: { mode: "new", image: "not-a-picture" } } }),
    ).toThrow("That picture is not one of Ember's.");
    // Seats given no picture each get one nobody else wears, around the ones that were chosen.
    const c = w.council.create({
      ...garden,
      seats: { claude: { mode: "new", image: "forge" }, chatgpt: { mode: "new", image: "todo" } },
    });
    const worn = () => councilProfiles(w.council.store.get(c.id)!.seats).map((p) => p.image);
    expect(worn()).toEqual(["studio", "forge", "curator", "todo"]);
    expect(new Set(worn()).size).toBe(4);
    // Changing one seat's picture to another seat's is refused; a free one is taken.
    expect(() => w.council.setSeat(c.id, "codex", { image: "forge" })).toThrow(
      "Two seats cannot wear the same picture",
    );
    w.council.setSeat(c.id, "codex", { image: "messenger", name: "Wick" });
    expect(w.council.store.get(c.id)!.seats.codex).toMatchObject({
      mode: "new",
      name: "Wick",
      image: "messenger",
    });
    expect(worn()).toEqual(["studio", "forge", "messenger", "todo"]);
  });

  it("refuses names that could not be told apart", async () => {
    const w = await world();
    const make = (seats: Record<string, unknown>) => () => w.council.create({ ...garden, seats });
    expect(make({ claude: { name: "Ash" }, codex: { name: "ash" } })).toThrow(
      "Two agents cannot both be called ash.",
    );
    // A seat cannot take the name another seat goes by for lack of one of its own.
    expect(make({ claude: { name: "Codex" } })).toThrow("Two agents cannot both be called Codex.");
    expect(make({ claude: { name: "You" } })).toThrow('"You" already means someone in the room.');
    // What would break "[Name]" in a plan or "@Name" in a message is dropped from the name.
    const c = w.council.create({ ...garden, seats: { claude: { name: "  [Rowan]: @x,  " } } });
    expect(w.council.store.get(c.id)!.seats.claude!.name).toBe("Rowan x");
  });

  it("a Council kept before names existed reads as it always did", async () => {
    const w = await world();
    const c = w.council.create({ ...garden, maxRounds: 2 });
    // What an older row holds: how each seat joined, and nothing else.
    w.handle.sqlite
      .prepare("UPDATE councils SET seats=? WHERE id=?")
      .run(
        '{"claude-code":{"mode":"new"},"claude":{"mode":"new"},"codex":{"mode":"new"},"chatgpt":{"mode":"new"}}',
        c.id,
      );
    const profiles = councilProfiles((await w.council.view(c.id)).seats);
    expect(profiles.map((p) => p.name)).toEqual(["Claude Code", "Claude", "Codex", "ChatGPT"]);
    expect(new Set(profiles.map((p) => p.image)).size).toBe(4);
    expect(profiles.some((p) => p.knowsMe)).toBe(false);
    w.council.start(c.id);
    await w.council.idle();
    const mine = header(w, "codex");
    expect(mine).toContain("You are Codex, one of four AI agents");
    expect(mine).toContain("Claude Code and Codex can work in the Council's project folder.");
    expect(mine).not.toContain("knows the owner");
    expect(rounds(w.calls, "TELL THE COUNCIL")).toHaveLength(0);
  });
});

describe("the seat that knows the owner", () => {
  const past = FAKE_CHATS.claude[0];
  /** Rowan (Claude) joins from a past chat and is marked as the one that knows the owner. */
  const withRowan = {
    "claude-code": { mode: "new", name: "Ash" },
    claude: { mode: "resume", session: past.id, name: "Rowan", knowsMe: true },
    codex: { mode: "new", name: "Cinder" },
    chatgpt: { mode: "new", name: "Kindle" },
  };

  it("tells the others about the owner before round 1, once, and every seat is told to ask it", async () => {
    const w = await world();
    w.answer((t) => {
      const turn = turnOf(t.prompt);
      if (turn.startsWith("TELL THE COUNCIL"))
        return ok("ABOUT-THE-OWNER: six years running a bakery.", "rowan-copy");
      return ok(scripted(t, { agree: true }), t.seat === "claude" ? "rowan-copy" : null);
    });
    const c = w.council.create({ ...garden, maxRounds: 2, seats: withRowan });
    expect(councilProfiles(w.council.store.get(c.id)!.seats).map((p) => p.knowsMe)).toEqual([
      false,
      true,
      false,
      false,
    ]);
    w.council.start(c.id);
    await w.council.idle();
    // Its first turn is the briefing, made from a copy of the chat it knows the owner from.
    const briefing = rounds(w.calls, "TELL THE COUNCIL");
    expect(briefing.map((t) => [t.seat, t.fork])).toEqual([["claude", past.id]]);
    expect(w.calls[0]).toBe(briefing[0]);
    expect(briefing[0]!.prompt).toContain("You know the owner.");
    expect(briefing[0]!.prompt).toContain("offer it without being asked");
    expect(briefing[0]!.prompt).toContain("never guess about the owner");
    // What it said is in front of everyone before they plan, the independent round included.
    const first = rounds(w.calls, "ROUND 1");
    expect(first).toHaveLength(4);
    for (const t of first.filter((x) => x.seat !== "claude")) {
      expect(t.prompt).toContain("ABOUT-THE-OWNER: six years running a bakery.");
      expect(t.prompt).toContain("[Rowan (what it knows about the owner)]");
      // And each is told the seat exists, by its name, and to ask it rather than the owner.
      expect(t.prompt).toContain("Rowan knows the owner");
      expect(t.prompt).toContain("ask Rowan by name in your reply");
      expect(t.prompt).toContain("Do not ask the owner to explain themselves again");
      expect(t.prompt).not.toContain("You know the owner.");
    }
    const view = await w.council.view(c.id);
    expect(view.messages.filter((m) => m.kind === "briefing")).toHaveLength(1);
    expect(view.messages.find((m) => m.kind === "briefing")!.author).toBe("claude");
    // Sent back for another round, it is not asked to brief again.
    w.council.sendBack(c.id, "Shorter.");
    await w.council.idle();
    expect(rounds(w.calls, "TELL THE COUNCIL")).toHaveLength(1);
  });

  it("answers the owner before the Council starts, from its own chat, without starting a round", async () => {
    const w = await world();
    w.answer((t) => {
      const turn = turnOf(t.prompt);
      if (turn.startsWith("ANSWER THE OWNER") && t.seat === "claude")
        return ok("ROWAN-ANSWER: you ran a bakery for six years.", "rowan-copy");
      if (turn.startsWith("TELL THE COUNCIL"))
        return ok("ABOUT-THE-OWNER: six years running a bakery.", "rowan-copy");
      return ok(scripted(t, { agree: true }), t.seat === "claude" ? "rowan-copy" : null);
    });
    const c = w.council.create({ ...garden, maxRounds: 2, seats: withRowan });
    // Not addressed to anyone and not a question: kept, and nobody is started for it.
    w.council.post(c.id, "Thanks for joining.");
    await w.council.idle();
    expect(w.calls).toHaveLength(0);
    // The owner asks Rowan by name, before pressing Start (12-24).
    w.council.post(c.id, "@Rowan give the rest of the agents everything you know about me");
    await w.council.idle();
    expect(w.calls.map((t) => [t.seat, turnOf(t.prompt)])).toEqual([
      ["claude", "ANSWER THE OWNER"],
    ]);
    // It answers from a copy of the chat it knows the owner from, and keeps that copy.
    expect(w.calls[0]).toMatchObject({ fork: past.id, resume: null, persist: true });
    expect(w.calls[0]!.prompt).toContain("You know the owner.");
    expect(w.calls[0]!.prompt).toContain("everything you know about me");
    let view = await w.council.view(c.id);
    expect(view.messages.at(-1)).toMatchObject({ author: "claude", kind: "answer" });
    // Nothing else moved: still not started, no round, nothing running.
    expect(view).toMatchObject({ phase: "draft", round: 0, running: false });
    expect(view.seats.claude!.session).toBe("rowan-copy");

    // A question for everyone is answered by every seat, still without starting.
    const before = w.calls.length;
    w.council.post(c.id, "Can you all see this?");
    await w.council.idle();
    expect(
      w.calls
        .slice(before)
        .map((t) => t.seat)
        .sort(),
    ).toEqual(["chatgpt", "claude", "claude-code", "codex"]);
    view = await w.council.view(c.id);
    expect(view).toMatchObject({ phase: "draft", round: 0, running: false });

    // Start: round 1 holds what was said before it, and Rowan continues its copy.
    w.council.start(c.id);
    await w.council.idle();
    const briefing = rounds(w.calls, "TELL THE COUNCIL");
    expect(briefing).toHaveLength(1);
    expect(briefing[0]).toMatchObject({ resume: "rowan-copy" });
    expect(briefing[0]!.fork).toBeUndefined();
    const first = rounds(w.calls, "ROUND 1");
    expect(first).toHaveLength(4);
    for (const t of first.filter((x) => x.seat !== "claude")) {
      expect(t.prompt).toContain("everything you know about me");
      expect(t.prompt).toContain("ROWAN-ANSWER: you ran a bakery for six years.");
    }
  });

  it("is one seat at most, and only a seat resumed from a past chat", async () => {
    const w = await world();
    expect(() =>
      w.council.create({ ...garden, seats: { codex: { mode: "new", knowsMe: true } } }),
    ).toThrow("Only a seat resumed from a past chat can be the one that knows you");
    expect(() =>
      w.council.create({
        ...garden,
        seats: {
          ...withRowan,
          "claude-code": { mode: "resume", session: FAKE_CHATS.claude[1].id, knowsMe: true },
        },
      }),
    ).toThrow("Only one seat can be the one that knows you.");
    const c = w.council.create({
      ...garden,
      seats: {
        ...withRowan,
        "claude-code": { mode: "resume", session: FAKE_CHATS.claude[1].id, name: "Ash" },
      },
    });
    const knower = () =>
      councilProfiles(w.council.store.get(c.id)!.seats)
        .filter((p) => p.knowsMe)
        .map((p) => p.name);
    expect(knower()).toEqual(["Rowan"]);
    // Marking another resumed seat moves the mark; the chat it came from is kept.
    w.council.setSeat(c.id, "claude-code", { knowsMe: true });
    expect(knower()).toEqual(["Ash"]);
    expect(w.council.store.get(c.id)!.seats["claude-code"]).toMatchObject({
      mode: "resume",
      source: { id: FAKE_CHATS.claude[1].id },
      name: "Ash",
    });
    // A seat that starts new cannot be it, and switching the marked seat to new clears the mark.
    expect(() => w.council.setSeat(c.id, "codex", { knowsMe: true })).toThrow(
      "Only a seat resumed from a past chat",
    );
    w.council.setSeat(c.id, "claude-code", { mode: "new" });
    expect(knower()).toEqual([]);
    expect(w.council.store.get(c.id)!.seats["claude-code"]).toMatchObject({
      mode: "new",
      name: "Ash",
    });
    w.council.setSeat(c.id, "claude", { knowsMe: false });
    expect(knower()).toEqual([]);
  });

  it("a Council goes on without the briefing when that seat is sitting out", async () => {
    const w = await world({ missing: ["claude"] });
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 2, seats: withRowan });
    w.council.start(c.id);
    await w.council.idle();
    expect(rounds(w.calls, "TELL THE COUNCIL")).toHaveLength(0);
    expect(rounds(w.calls, "ROUND 1")).toHaveLength(3);
    expect((await w.council.view(c.id)).phase).toBe("review");
  });
});

describe("the Council's Documents", () => {
  const notes = Buffer.from("Riverbend Bakery opens at seven. The stall needs two tables.\n");
  // Not a picture anyone could open: a chat seat is told it cannot read pictures, by name.
  const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

  it("every seat is told about them: the working seats get files, the chat seats get the text", async () => {
    const w = await world();
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 2 });
    const room = { kind: "council" as const, id: c.id };
    w.documents.add(room, "Stall/notes.txt", notes);
    w.documents.add(room, "Stall/photo.png", picture);
    w.council.documentsChanged(c.id);
    const folder = w.projects.get(w.council.store.get(c.id)!.project).path;
    // Hearth's copies are in the Council's folder before anyone runs.
    expect(readFileSync(path.join(folder, "Documents", "Stall", "notes.txt"), "utf8")).toBe(
      notes.toString(),
    );
    w.council.start(c.id);
    await w.council.idle();
    const first = rounds(w.calls, "ROUND 1");
    for (const t of first) {
      expect(t.prompt).toContain("This room has a Documents section");
      expect(t.prompt).toContain("2 documents right now (Stall/notes.txt, Stall/photo.png)");
      expect(t.prompt).toContain("Check them before you ask the owner");
    }
    const doer = first.find((t) => t.seat === "codex")!.prompt;
    expect(doer).toContain("They are in the `Documents/` folder of the project folder.");
    // A seat that can open files is not also sent their words.
    expect(doer).not.toContain("Riverbend Bakery");
    expect(doer).not.toContain("<documents>");
    const chat = first.find((t) => t.seat === "chatgpt")!.prompt;
    expect(chat).toContain("<documents>");
    expect(chat).toContain("Riverbend Bakery opens at seven. The stall needs two tables.");
    // What a chat seat cannot read is named, with why, never passed over in silence.
    expect(chat).toMatch(/Stall\/photo\.png[^\n]*cannot/);
    // The owner's own words still come before the transcript, after the task.
    expect(chat.indexOf("<documents>")).toBeGreaterThan(chat.indexOf("<task>"));
    expect(chat.indexOf("<documents>")).toBeLessThan(chat.indexOf("<transcript>"));
  });

  it("an empty section is still mentioned, and a document added later reaches the next turn", async () => {
    const w = await world();
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    const before = rounds(w.calls, "ROUND 1").find((t) => t.seat === "claude")!.prompt;
    expect(before).toContain("This room has a Documents section");
    expect(before).toContain("It is empty right now.");
    expect(before).not.toContain("<documents>");
    // Added while the plan waits: the seat the owner asks next has it.
    w.documents.add({ kind: "council", id: c.id }, "notes.txt", notes);
    w.council.documentsChanged(c.id);
    w.calls.length = 0;
    w.council.post(c.id, "@Claude what time does the bakery open?");
    await w.council.idle();
    expect(w.calls.map((t) => t.seat)).toEqual(["claude"]);
    expect(w.calls[0]!.prompt).toContain("Riverbend Bakery opens at seven.");
  });

  it("a seat that continues its own chat is given them once, and again only when they change", async () => {
    const w = await world();
    const past = FAKE_CHATS.claude[0];
    w.answer((t) => ok(scripted(t, { agree: true }), t.fork ? "copy-1" : (t.resume ?? null)));
    const c = w.council.create({
      ...garden,
      maxRounds: 2,
      seats: { claude: { mode: "resume", session: past.id } },
    });
    const room = { kind: "council" as const, id: c.id };
    w.documents.add(room, "notes.txt", notes);
    w.council.start(c.id);
    await w.council.idle();
    const mine = w.calls.filter((t) => t.seat === "claude");
    expect(mine.length).toBeGreaterThan(2);
    // Its first turn carries the text; the turns after it do not repeat what it already holds.
    expect(mine[0]!.prompt).toContain("Riverbend Bakery opens at seven.");
    for (const t of mine.slice(1)) {
      expect(t.resume).toBe("copy-1");
      expect(t.prompt).not.toContain("Riverbend Bakery");
      expect(t.prompt).not.toContain("Documents section");
    }
    // A new document: its next turn has the section again, with the new text.
    w.documents.add(room, "prices.md", Buffer.from("# Prices\n\nLoaf: 4. Bun: 1.\n"));
    w.calls.length = 0;
    w.council.post(c.id, "@Claude what does a loaf cost?");
    await w.council.idle();
    expect(w.calls[0]!.prompt).toContain("Loaf: 4. Bun: 1.");
    expect(w.calls[0]!.prompt).toContain("2 documents right now");
  });

  it("removing the Council removes Hearth's copies, and nothing of the owner's own", async () => {
    const w = await world();
    const c = w.council.create(garden);
    const room = { kind: "council" as const, id: c.id };
    const folder = w.projects.get(w.council.store.get(c.id)!.project).path;
    // A file the owner (or an agent) put in the project folder themselves.
    writeFileSync(path.join(folder, "my-own-notes.txt"), "mine");
    w.documents.add(room, "notes.txt", notes);
    w.council.documentsChanged(c.id);
    expect(existsSync(path.join(folder, "Documents", "notes.txt"))).toBe(true);
    w.council.remove(c.id);
    expect(w.documents.list(room)).toEqual([]);
    expect(existsSync(path.join(folder, "Documents", "notes.txt"))).toBe(false);
    expect(readFileSync(path.join(folder, "my-own-notes.txt"), "utf8")).toBe("mine");
    expect(w.council.has(c.id)).toBe(false);
  });
});

describe("the owner's replies", () => {
  it("a reply to one question reaches the agent who asked, with exactly that question quoted", async () => {
    const w = await world();
    w.answer((t) => {
      if (t.seat === "codex" && turnOf(t.prompt).startsWith("ANSWER"))
        return "CODEX-ANSWER: two beds, then.";
      return scripted(t, { agree: true });
    });
    const c = w.council.create({ ...garden, maxRounds: 2 });
    const asked = w.council.store.say(c.id, {
      author: "codex",
      kind: "answer",
      body: "Two questions.\nHow big is the garden?\nDo you want raised beds?",
    });
    w.council.post(c.id, "Raised, please.", { id: asked.id, quote: "Do you want raised beds?" });
    await w.council.idle();
    // Nobody was named: the reply is for the agent who asked, and only it answers.
    expect(w.calls.map((t) => [t.seat, turnOf(t.prompt)])).toEqual([["codex", "ANSWER THE OWNER"]]);
    expect(w.calls[0]!.prompt).toContain(
      `(Answering Codex's question: "Do you want raised beds?")\nRaised, please.`,
    );
    const view = await w.council.view(c.id);
    const mine = view.messages.find((m) => m.author === "owner")!;
    expect(mine.replyTo).toEqual({ id: asked.id, quote: "Do you want raised beds?" });
    expect(view.phase).toBe("draft");
  });

  it("a reply to a whole message quotes its first line, and every later prompt keeps it", async () => {
    const w = await world();
    w.answer((t) => scripted(t, { agree: true }));
    const c = w.council.create({ ...garden, maxRounds: 2 });
    const said = w.council.store.say(c.id, {
      author: "claude",
      kind: "answer",
      body: "Start with tomatoes.\nThey are easy.",
    });
    w.council.post(c.id, "Good idea.", { id: said.id });
    await w.council.idle();
    expect(rounds(w.calls, "ANSWER").map((t) => t.seat)).toEqual(["claude"]);
    w.council.start(c.id);
    await w.council.idle();
    for (const t of rounds(w.calls, "ROUND 1"))
      expect(t.prompt).toContain(
        `(Replying to Claude's message: "Start with tomatoes.")\nGood idea.`,
      );
  });

  it("refuses a reply to something that is not an agent's message here, or a quote not in it", async () => {
    const w = await world();
    const c = w.council.create(garden);
    const other = w.council.create({ ...garden, title: "Another" });
    const theirs = w.council.store.say(other.id, { author: "codex", kind: "answer", body: "Hi?" });
    const mine = w.council.post(c.id, "Hello.");
    const note = w.council.store.say(c.id, { author: "system", kind: "note", body: "Note." });
    const agent = w.council.store.say(c.id, { author: "codex", kind: "answer", body: "Ready?" });
    for (const bad of [{ id: theirs.id }, { id: mine.id }, { id: note.id }, { id: "x" }, 5])
      expect(() => w.council.post(c.id, "Yes.", bad)).toThrow(CouncilError);
    expect(() => w.council.post(c.id, "Yes.", { id: agent.id, quote: "Something else?" })).toThrow(
      "That question is not in the message it quotes.",
    );
    // Nothing given is a plain message, as before replies existed.
    expect(w.council.post(c.id, "Plain.").replyTo).toBeUndefined();
    expect(w.council.post(c.id, "Yes.", { id: agent.id }).replyTo).toEqual({ id: agent.id });
  });
});

describe("the Council: an agent that needs admin rights asks the owner", () => {
  it("one line in a reply becomes the owner's question; the agent is told never to use sudo or ask for a password", async () => {
    const w = await world();
    w.answer((t) =>
      turnOf(t.prompt).startsWith("ROUND 1") && t.seat === "codex"
        ? "I would install the package.\nADMIN RIGHTS NEEDED: installing smartmontools with the system's package manager\nThen read the drives."
        : scripted(t, { agree: true }),
    );
    const c = w.council.create({ ...garden, maxRounds: 2 });
    w.council.start(c.id);
    await w.council.idle();
    expect(w.adminAsks).toEqual([
      [c.id, "installing smartmontools with the system's package manager"],
    ]);
    // Approving the plan runs its steps: the working agent is told how to ask, in its own turn.
    w.council.approve(c.id);
    await w.council.idle();
    const work = rounds(w.calls, "DO STEP")[0]!.prompt;
    expect(work).toContain("ADMIN RIGHTS NEEDED: what you need them for");
    expect(work).toContain("do not try sudo, do not ask for a password");
    expect(work).not.toMatch(/install-elevation|sudo bash/);
  });
});
