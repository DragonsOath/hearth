import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { COUNCIL_AGENT_IDS, type CouncilSeatHealth } from "@dragon-control/core";
import { SERVER_ROOT } from "../config";
import { Council } from "../council/service";
import type { SeatRunners } from "../council/runners";
import { openDatabase, runMigrations, type DbHandle } from "../db/client";
import * as t from "../db/schema";
import { emptyResult, type ExecResult, type RunOptions, type Runner } from "../engine/runners";
import { Engine } from "../engine/service";
import { deleteLairProject, registerCouncilProjectDelete } from "./delete";

/**
 * Delete project, from Home's edit window: each kind removes Hearth's own record and chats, keeps
 * the owner's files, and stops running work first (or refuses, keeping everything, when it will
 * not stop in time). The routes' sign-in guard for a Lair project is tested in app.test.ts.
 */

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

async function database(): Promise<DbHandle> {
  const handle = openDatabase(":memory:");
  await runMigrations(handle, path.join(SERVER_ROOT, "drizzle"));
  cleanup.push(() => handle.close());
  return handle;
}

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "hearth-delete-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

const now = () => new Date().toISOString();
// Resolving the result runs a drizzle query, which does nothing until it is awaited.
const later = (ms: number, f: () => unknown) => setTimeout(() => void Promise.resolve(f()), ms);

/* ---------- Lair projects ---------- */

async function lairWorld() {
  const handle = await database();
  const { db } = handle;
  const at = now();
  await db.insert(t.memoryProjects).values({
    id: "plan-a-garden",
    name: "Plan a garden",
    createdAt: at,
    updatedAt: at,
  });
  await db.insert(t.projectTasks).values({
    id: "task-1",
    projectId: "plan-a-garden",
    title: "Pick the seeds",
    status: "todo",
    seq: 1,
    createdAt: at,
  });
  await db.insert(t.memoryEntries).values({
    id: "note-1",
    kind: "note",
    projectId: "plan-a-garden",
    title: "Tomatoes like sun",
    happenedAt: at,
    source: "you",
    createdAt: at,
    updatedAt: at,
  });
  await db.insert(t.conversations).values({
    id: "chat-1",
    source: "app",
    title: "Garden chat",
    projectId: "plan-a-garden",
    status: "working",
    createdAt: at,
    updatedAt: at,
  });
  for (const [id, status] of [
    ["plan-running", "running"],
    ["plan-waiting", "awaiting-approval"],
    ["plan-done", "succeeded"],
  ] as const)
    await db.insert(t.jobs).values({
      id,
      title: `A plan (${status})`,
      requestedBy: "you",
      projectId: "plan-a-garden",
      status,
      createdAt: at,
    });
  // Another project's chat must be left alone.
  await db.insert(t.conversations).values({
    id: "chat-other",
    source: "app",
    title: "Bake sale chat",
    projectId: null,
    status: "idle",
    createdAt: at,
    updatedAt: at,
  });
  const order: string[] = [];
  const setJob = (id: string, status: "cancelled" | "refused") =>
    db.update(t.jobs).set({ status }).where(eq(t.jobs.id, id));
  const deps = {
    handle,
    waitMs: 2000,
    agents: {
      stopped: [] as string[],
      stop(id: string) {
        order.push(`stop chat ${id}`);
        this.stopped.push(id);
        // The answer ends a little later, as a real one does.
        later(60, () =>
          db.update(t.conversations).set({ status: "idle" }).where(eq(t.conversations.id, id)),
        );
        return true;
      },
      async deleteConversation(id: string) {
        order.push(`delete chat ${id}`);
        await db.delete(t.conversations).where(eq(t.conversations.id, id));
      },
    },
    jobs: {
      async stop(id: string) {
        order.push(`stop plan ${id}`);
        if (id === "plan-waiting") await setJob(id, "refused");
        // A running plan stops after its current step.
        else later(80, () => setJob(id, "cancelled"));
      },
    },
    onDeleted: (id: string) => order.push(`told ${id}`),
  };
  return { handle, db, deps, order };
}

describe("deleting a Lair project", () => {
  it("stops its plans and Ember's answer first, then removes its card, checklist and chats; notes stay", async () => {
    const { db, deps, order } = await lairWorld();
    expect(await deleteLairProject(deps, "plan-a-garden")).toEqual({ deleted: "plan-a-garden" });

    // Running work stopped before anything was deleted.
    expect(order.indexOf("stop plan plan-running")).toBeLessThan(
      order.indexOf("delete chat chat-1"),
    );
    expect(order.indexOf("stop chat chat-1")).toBeLessThan(order.indexOf("delete chat chat-1"));
    expect(order).not.toContain("stop plan plan-done");
    expect(order.at(-1)).toBe("told plan-a-garden");

    expect(await db.select().from(t.memoryProjects)).toEqual([]);
    expect(await db.select().from(t.projectTasks)).toEqual([]);
    expect((await db.select().from(t.conversations)).map((c) => c.id)).toEqual(["chat-other"]);
    // Plans stay in the plan history, without the link; the memory note keeps its words.
    const plans = await db.select().from(t.jobs);
    expect(plans.map((j) => [j.id, j.projectId])).toEqual([
      ["plan-running", null],
      ["plan-waiting", null],
      ["plan-done", null],
    ]);
    const note = await db.select().from(t.memoryEntries).get();
    expect([note?.title, note?.projectId]).toEqual(["Tomatoes like sun", null]);
    const audit = await db.select().from(t.auditLog);
    expect(audit.at(-1)?.action).toBe(
      "Deleted the project Plan a garden (its files on your drives were not touched)",
    );
  });

  it("keeps everything and says why when a plan will not stop in time", async () => {
    const { db, deps } = await lairWorld();
    const stubborn = { ...deps, waitMs: 150, jobs: { stop: async () => undefined } };
    await expect(deleteLairProject(stubborn, "plan-a-garden")).rejects.toThrow(
      "A plan for this project is still finishing its current step, so nothing was deleted. Try again in a minute.",
    );
    expect((await db.select().from(t.memoryProjects)).length).toBe(1);
    expect((await db.select().from(t.conversations)).length).toBe(2);
  });

  it("says when the project is already gone", async () => {
    const { deps } = await lairWorld();
    await expect(deleteLairProject(deps, "nope")).rejects.toThrow('No project "nope"');
  });
});

/* ---------- War Room projects ---------- */

/** A stand-in agent that works until it is stopped (or, stubborn, until the test lets it go). */
function workingRunner(stubborn = false): Runner & { started: Promise<void>; release(): void } {
  let started!: () => void;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  return {
    name: "claude-code",
    binary: "fake",
    started: new Promise<void>((r) => (started = r)),
    release: () => release(),
    async run(o: RunOptions): Promise<ExecResult> {
      o.onStart(0);
      started();
      await new Promise<void>((resolve) => {
        if (!stubborn) o.signal.addEventListener("abort", () => resolve(), { once: true });
        void gate.then(resolve);
      });
      return { ...emptyResult(), errorKind: stubborn ? null : "cancelled", exitCode: 1 };
    },
  };
}

function engine(handle?: DbHandle) {
  const dir = tempDir();
  const e = new Engine({
    db: handle?.sqlite ?? openDatabase(":memory:").sqlite,
    dataDir: dir,
    workspaces: path.join(dir, "projects"),
    session: async () => ({}),
    cookieName: "dc_session",
    fakeRunner: true,
  });
  cleanup.push(() => e.stop());
  return e;
}

async function engineWorld() {
  const handle = await database();
  return engine(handle);
}

describe("deleting a War Room project from Home", () => {
  it("removes Hearth's record and chat, keeps the folder, and stops its running task first", async () => {
    const e = await engineWorld();
    const told: string[] = [];
    e.onProjectDeleted = (slug) => told.push(slug);
    const runner = workingRunner();
    (e.queue as unknown as { runners: Record<string, Runner> }).runners["claude-code"] = runner;
    e.start();
    const p = e.projects.create("Bake sale", "Price list and a flyer.");
    await e.request({ text: "write the price list", project: p.slug });
    await runner.started;
    expect(e.store.activeIn(p.slug)).toBe(1);

    await e.forgetProject(p.slug, 3000);
    expect(e.projects.has(p.slug)).toBe(false);
    expect(e.store.messages(p.slug)).toEqual([]);
    expect(e.store.list().some((x) => x.project === p.slug)).toBe(false);
    // The owner's files stay where they are.
    expect(existsSync(p.path)).toBe(true);
    expect(told).toEqual([p.slug]);
  });

  it("keeps the project and says so when its work will not stop in time", async () => {
    const e = await engineWorld();
    const runner = workingRunner(true);
    (e.queue as unknown as { runners: Record<string, Runner> }).runners["claude-code"] = runner;
    e.start();
    const p = e.projects.create("Plan a garden", "Beds and seeds.");
    await e.request({ text: "plan the beds", project: p.slug });
    await runner.started;
    await expect(e.forgetProject(p.slug, 150)).rejects.toThrow(
      "Its work is still stopping, so nothing was deleted. Try again in a moment.",
    );
    expect(e.projects.has(p.slug)).toBe(true);
    runner.release();
  });

  it("never deletes the Sandbox, and the old delete for good still removes the folder", async () => {
    const e = await engineWorld();
    await expect(e.forgetProject("sandbox")).rejects.toThrow(/Sandbox can't be deleted/);
    const p = e.projects.create("Old idea", "Throw away.");
    const told: string[] = [];
    e.onProjectDeleted = (slug) => told.push(slug);
    e.deleteProject(p.slug);
    expect(existsSync(p.path)).toBe(false);
    expect(told).toEqual([p.slug]);
  });
});

/* ---------- Councils ---------- */

async function councilWorld(o: { stubborn?: boolean } = {}) {
  const handle = await database();
  const e = engine(handle);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let started!: () => void;
  const working = new Promise<void>((r) => (started = r));
  const seats: SeatRunners = () => ({
    async run(turn) {
      started();
      await new Promise<void>((resolve) => {
        if (!o.stubborn) turn.signal.addEventListener("abort", () => resolve(), { once: true });
        void gate.then(resolve);
      });
      return { ...emptyResult(), errorKind: "cancelled", exitCode: 1 };
    },
  });
  const health = async (): Promise<CouncilSeatHealth[]> =>
    COUNCIL_AGENT_IDS.map((agent) => ({ agent, ready: true }));
  const council = new Council({
    db: handle.sqlite,
    projects: e.projects,
    seats,
    health,
    chatDir: path.join(tempDir(), "chat"),
  });
  cleanup.push(async () => {
    release();
    council.stopAll();
    await council.idle();
  });
  const removed: [string, string][] = [];
  const app = Fastify();
  app.decorateRequest("session", null);
  app.decorateRequest("key", null);
  // Stands in for the sign-in hook in auth/routes.ts: who is asking, from a test header.
  app.addHook("onRequest", async (r) => {
    const who = r.headers["x-who"];
    if (who === "owner" || who === "tablet" || who === "ember")
      r.session = {
        id: who === "ember" ? "ember" : "s1",
        method: who === "tablet" ? "home" : "password",
        verifiedAt: now(),
        createdAt: now(),
      };
    if (who === "key") r.key = { id: "k1", name: "a key", kind: "key", scopes: ["read"] };
  });
  registerCouncilProjectDelete(app, {
    council,
    engine: e,
    onRemoved: (id, slug) => removed.push([id, slug]),
    waitMs: o.stubborn ? 150 : 3000,
  });
  cleanup.push(() => app.close());
  const c = council.create({ title: "Plan a garden", task: "Plan a small vegetable garden." });
  const del = (who: string) =>
    app.inject({
      method: "DELETE",
      url: `/api/council/${c.id}/project`,
      headers: { "x-who": who },
    });
  return { council, e, c, del, removed, working, release };
}

describe("deleting a Council from Home", () => {
  it("is the owner's alone: no session, a home tablet, an access key and Ember are refused", async () => {
    const w = await councilWorld();
    for (const who of ["nobody", "tablet", "key", "ember"]) {
      const res = await w.del(who);
      expect(res.statusCode, who).toBe(403);
    }
    expect(w.council.summaries().map((s) => s.id)).toEqual([w.c.id]);
  });

  it("stops the team first, then removes the Council and its War Room project; files stay", async () => {
    const w = await councilWorld();
    const folder = w.e.projects.get(w.c.project).path;
    w.council.start(w.c.id);
    await w.working;
    expect(w.council.summaries()[0]?.running).toBe(true);

    const res = await w.del("owner");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ deleted: w.c.id, project: w.c.project, filesKept: true });
    expect(w.council.summaries()).toEqual([]);
    expect(w.e.projects.has(w.c.project)).toBe(false);
    expect(existsSync(folder)).toBe(true);
    expect(w.removed).toEqual([[w.c.id, w.c.project]]);
    // Asked again: it is already gone, said plainly.
    const again = await w.del("owner");
    expect([again.statusCode, again.json<{ message: string }>().message]).toEqual([
      404,
      "That Council is already gone.",
    ]);
  });

  it("keeps the Council when the team will not stop in time", async () => {
    const w = await councilWorld({ stubborn: true });
    w.council.start(w.c.id);
    await w.working;
    const res = await w.del("owner");
    expect(res.statusCode).toBe(409);
    expect(res.json<{ message: string }>().message).toBe(
      "The team is still stopping, so nothing was deleted. Try again in a moment.",
    );
    expect(w.council.summaries().map((s) => s.id)).toEqual([w.c.id]);
    expect(w.e.projects.has(w.c.project)).toBe(true);
    expect(w.removed).toEqual([]);
  });
});
