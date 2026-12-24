import { and, eq, inArray } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { isFullSession } from "../auth/limited";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import { withTransaction } from "../db/tx";
import type { Council } from "../council/service";
import type { Engine } from "../engine/service";
import { ProjectError } from "../engine/projects";
import { recordAudit } from "../store/audit";
import { ConflictError, NotFoundError } from "../store/errors";

/**
 * Delete project, from the project's edit window on Home (12-24, the owner). It removes what
 * Hearth keeps about a project: its card, its chats or room, and (through the hooks the caller
 * sets) its Documents copies. It never touches files on the owner's drives, their own Claude or
 * Codex chat histories, or anything outside Hearth. Work still running for the project is stopped
 * first; when it will not stop in time, nothing is deleted and the owner is told why.
 */

const WAIT_MS = 15_000;

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(done: () => Promise<boolean> | boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() >= end) return false;
    await settle(50);
  }
  return true;
}

export interface LairDeleteDeps {
  handle: DbHandle;
  /** The Lair's agent: stops an answer under way and deletes a conversation. */
  agents: {
    stop(conversationId: string): boolean;
    deleteConversation(id: string): Promise<void>;
  };
  /** Plans: Stop declines one waiting for approval and stops a running one after its step. */
  jobs: { stop(id: string): Promise<unknown> };
  /** How long to wait for running work to stop (tests shorten it). */
  waitMs?: number;
  /** Told after a project is deleted, so what Hearth keeps elsewhere about it goes too. */
  onDeleted?: (id: string) => void;
}

/**
 * Deletes a Lair project from Hearth: its card, its checklist and its conversations with Ember.
 * Its plans stay in the plan history (only their link to the project goes), and notes it saved
 * to memory stay, without the project. A plan waiting for approval is turned down and a running
 * plan is stopped after its current step, and any answer Ember is writing in it is stopped.
 */
export async function deleteLairProject(deps: LairDeleteDeps, id: string) {
  const { db } = deps.handle;
  const waitMs = deps.waitMs ?? WAIT_MS;
  const row = await db.select().from(t.memoryProjects).where(eq(t.memoryProjects.id, id)).get();
  if (!row) throw new NotFoundError(`No project "${id}"`);

  // Plans first: none may still be changing a system for a project that is gone.
  const busy = () =>
    db
      .select({ id: t.jobs.id, status: t.jobs.status })
      .from(t.jobs)
      .where(
        and(eq(t.jobs.projectId, id), inArray(t.jobs.status, ["awaiting-approval", "running"])),
      );
  for (const j of await busy()) await deps.jobs.stop(j.id).catch(() => undefined);
  if (!(await waitFor(async () => (await busy()).length === 0, waitMs)))
    throw new ConflictError(
      "A plan for this project is still finishing its current step, so nothing was deleted. Try again in a minute.",
    );

  const chats = () =>
    db
      .select({ id: t.conversations.id, status: t.conversations.status })
      .from(t.conversations)
      .where(eq(t.conversations.projectId, id));
  for (const c of await chats()) if (c.status === "working") deps.agents.stop(c.id);
  if (!(await waitFor(async () => (await chats()).every((c) => c.status !== "working"), waitMs)))
    throw new ConflictError(
      "Ember is still finishing an answer in this project, so nothing was deleted. Try again in a moment.",
    );

  for (const c of await chats()) await deps.agents.deleteConversation(c.id);
  await withTransaction(deps.handle, async () => {
    await db.update(t.jobs).set({ projectId: null }).where(eq(t.jobs.projectId, id));
    // Its checklist goes with it (cascade); memory notes, transcripts and incidents keep their
    // words and lose only the link (set null).
    await db.delete(t.memoryProjects).where(eq(t.memoryProjects.id, id));
    await recordAudit(db, {
      actor: "you",
      action: `Deleted the project ${row.name} (its files on your drives were not touched)`,
      target: `project:${id}`,
    });
  });
  try {
    deps.onDeleted?.(id);
  } catch {
    /* the project is already gone; a listener never brings it back */
  }
  return { deleted: id };
}

/**
 * DELETE /api/projects/:id (a Lair project): the same guard as editing one (PATCH
 * /api/projects/:id), a signed-in session through the request hook in auth/routes.ts.
 */
export function registerLairProjectDelete(app: FastifyInstance, deps: LairDeleteDeps) {
  app.delete<{ Params: { id: string } }>("/api/projects/:id", async (request) =>
    deleteLairProject(deps, request.params.id),
  );
}

export interface CouncilProjectDeleteDeps {
  council: Council;
  engine: Engine;
  /** Told after a Council and its War Room project are removed (its Documents copies go). */
  onRemoved?: (id: string, slug: string) => void;
  waitMs?: number;
}

/**
 * DELETE /api/council/:id/project (a Council and its War Room project): the owner alone, like
 * every Council route (council/routes.ts). A War Room project on its own is deleted through the
 * War Room's DELETE /api/engine/projects/:slug/keep-files (engine/service.ts).
 */
export function registerCouncilProjectDelete(app: FastifyInstance, c: CouncilProjectDeleteDeps) {
  const owner = (r: FastifyRequest, reply: FastifyReply): boolean => {
    if (r.session && isFullSession(r.session) && r.session.id !== "ember" && !r.key) return true;
    void reply.code(403).send({ error: "owner-only", message: "Only you can delete a Council." });
    return false;
  };
  app.delete<{ Params: { id: string } }>("/api/council/:id/project", async (r, reply) => {
    if (!owner(r, reply)) return;
    const id = r.params.id;
    const summary = c.council.summaries().find((s) => s.id === id);
    if (!summary)
      return reply.code(404).send({ error: "council", message: "That Council is already gone." });
    const running = () => c.council.summaries().find((s) => s.id === id)?.running ?? false;
    // Its seats stop first: no agent keeps working in a room that is being taken down.
    if (running()) c.council.stop(id);
    if (!(await waitFor(() => !running(), c.waitMs ?? WAIT_MS)))
      return reply.code(409).send({
        error: "council",
        message: "The team is still stopping, so nothing was deleted. Try again in a moment.",
      });
    try {
      if (c.engine.projects.has(summary.project))
        await c.engine.forgetProject(summary.project, c.waitMs ?? WAIT_MS);
    } catch (e) {
      if (e instanceof ProjectError)
        return reply.code(400).send({ error: "council", message: e.message });
      throw e;
    }
    c.council.remove(id);
    try {
      c.onRemoved?.(id, summary.project);
    } catch {
      /* the Council is already gone; a listener never brings it back */
    }
    return { deleted: id, project: summary.project, filesKept: true };
  });
}
