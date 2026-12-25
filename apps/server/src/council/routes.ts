import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { isFullSession } from "../auth/limited";
import { Council, CouncilError } from "./service";

/**
 * The Council's routes. Like every /api route they need a signed-in session (auth/routes.ts
 * refuses everything else by default), and on top of that only the owner themselves: not an
 * access key, not a home tablet or a TV, and not Ember (agent/hearth-api.ts keeps /api/council
 * on its never-list, since a Council holds the owner's private background and its approvals are
 * theirs alone).
 */
export function registerCouncilRoutes(
  app: FastifyInstance,
  council: Council,
  pcName: () => string = () => "This PC",
) {
  const owner = (r: FastifyRequest, reply: FastifyReply): boolean => {
    if (r.session && isFullSession(r.session) && r.session.id !== "ember" && !r.key) return true;
    void reply.code(403).send({ error: "owner-only", message: "Only you can open a Council." });
    return false;
  };
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof CouncilError)
      return reply.code(400).send({ error: "council", message: e.message });
    throw e;
  };
  type Id = { Params: { id: string } };
  type Body = { Body?: Record<string, unknown> };

  app.get<{ Querystring: { brief?: string } }>("/api/council", async (r, reply) => {
    if (!owner(r, reply)) return;
    // "brief" is for the places that only link to Councils (Home, the War Room's Open menu): the
    // list alone, without asking both programs whether they are signed in.
    const seats = r.query.brief ? [] : await council.health();
    return { pc: pcName(), councils: council.summaries(), seats };
  });
  app.post<Body>("/api/council", async (r, reply) => {
    if (!owner(r, reply)) return;
    try {
      const c = council.create(r.body ?? {});
      if (r.body?.start === true) council.start(c.id);
      return await council.view(c.id);
    } catch (e) {
      return fail(reply, e);
    }
  });
  app.get<Id>("/api/council/:id", async (r, reply) => {
    if (!owner(r, reply)) return;
    try {
      return { ...(await council.view(r.params.id)), health: await council.health() };
    } catch (e) {
      return fail(reply.code(404), e);
    }
  });
  const act =
    (f: (id: string, body: Record<string, unknown>) => void) =>
    async (r: FastifyRequest<Id & Body>, reply: FastifyReply) => {
      if (!owner(r, reply)) return;
      try {
        f(r.params.id, r.body ?? {});
        return await council.view(r.params.id);
      } catch (e) {
        return fail(reply, e);
      }
    };
  app.post<Id & Body>(
    "/api/council/:id/start",
    act((id) => council.start(id)),
  );
  app.post<Id & Body>(
    "/api/council/:id/stop",
    act((id) => council.stop(id)),
  );
  app.post<Id & Body>(
    "/api/council/:id/message",
    act((id, b) => void council.post(id, b.text, b.replyTo)),
  );
  app.put<Id & Body>(
    "/api/council/:id/plan",
    act((id, b) => council.editPlan(id, b.steps)),
  );
  app.post<Id & Body>(
    "/api/council/:id/plan/approve",
    act((id, b) => council.approve(id, b.steps)),
  );
  app.post<Id & Body>(
    "/api/council/:id/plan/send-back",
    act((id, b) => council.sendBack(id, b.note)),
  );
  app.post<Id & Body>(
    "/api/council/:id/step",
    act((id, b) => council.stepDone(id, Number(b.n), b.how === "skipped" ? "skipped" : "done")),
  );
  app.post<Id & Body>(
    "/api/council/:id/action",
    act((id, b) =>
      council.actionByHand(id, String(b.action ?? ""), b.how === "declined" ? "declined" : "done"),
    ),
  );
  app.put<Id & Body>(
    "/api/council/:id/seat",
    act((id, b) => council.setSeat(id, b.seat, b)),
  );
  app.delete<Id>("/api/council/:id", async (r, reply) => {
    if (!owner(r, reply)) return;
    try {
      council.remove(r.params.id);
      return reply.code(204).send();
    } catch (e) {
      return fail(reply, e);
    }
  });
}
