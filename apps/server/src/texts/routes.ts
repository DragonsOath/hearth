import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { isFullSession } from "../auth/limited";
import type { AccessKeys } from "../auth/tokens";
import { ForbiddenAuthError } from "../auth/service";
import type { TextRequests } from "./service";

/**
 * The Request line's routes (docs/design/TEXT_REQUESTS.md), in two groups that never mix:
 *
 * - /api/text-requests: the owner, signed in. Not an access key, not a home tablet or a TV, and
 *   not Ember (agent/hearth-api.ts keeps these on its never-list: they hold other people's texts
 *   and phone numbers, and approving is the owner's alone).
 * - /api/text-relay: the Request line's phone, with its own key (auth/tokens.ts). That key opens
 *   these three routes and nothing else. It can hand over a text and fetch texts to send; it can
 *   never approve anything or read the list.
 */

const settingsPatch = z
  .object({
    enabled: z.boolean().optional(),
    mode: z.enum(["line", "own"]).optional(),
    askQuestions: z.boolean().optional(),
    answerHave: z.boolean().optional(),
    declineReply: z.boolean().optional(),
    tellWhenReady: z.boolean().optional(),
    ownerPhone: z.string().max(30).optional(),
    approveByText: z.boolean().optional(),
    wording: z
      .object({
        approved: z.string().max(400).optional(),
        declined: z.string().max(400).optional(),
        available: z.string().max(400).optional(),
        requested: z.string().max(400).optional(),
        ready: z.string().max(400).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

type Id = { Params: { id: string } };

export function registerTextRequestRoutes(
  app: FastifyInstance,
  texts: TextRequests,
  keys: AccessKeys,
) {
  const owner = (r: FastifyRequest) => {
    if (r.session && isFullSession(r.session) && r.session.id !== "ember" && !r.key) return;
    throw new ForbiddenAuthError("Only you can open the Request line.");
  };

  /* ---------- the owner ---------- */

  app.get("/api/text-requests", async (r) => {
    owner(r);
    return texts.view();
  });
  // What waits on the owner, for Home's list (the same items the top bar counts).
  app.get("/api/text-requests/waiting", async (r) => {
    owner(r);
    return { requests: await texts.waiting() };
  });
  app.put("/api/text-requests/settings", async (r) => {
    owner(r);
    const patch = settingsPatch.parse(r.body);
    const { wording, ...rest } = patch;
    await texts.saveSettings({
      ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)),
      ...(wording
        ? {
            wording: Object.fromEntries(
              Object.entries(wording).filter(([, v]) => v !== undefined),
            ) as never,
          }
        : {}),
    });
    return texts.view();
  });
  app.post("/api/text-requests/people", async (r) => {
    owner(r);
    const body = z
      .object({
        name: z.string().trim().min(1).max(60),
        phone: z.string().trim().min(3).max(30),
        vaultPersonId: z.string().max(80).optional(),
      })
      .strict()
      .parse(r.body);
    await texts.addPerson({
      name: body.name,
      phone: body.phone,
      ...(body.vaultPersonId ? { vaultPersonId: body.vaultPersonId } : {}),
    });
    return texts.view();
  });
  app.delete<Id>("/api/text-requests/people/:id", async (r) => {
    owner(r);
    await texts.removePerson(r.params.id);
    return texts.view();
  });
  // Test mode: a text as if it had just arrived. Nothing is ever sent for it.
  app.post("/api/text-requests/test", async (r) => {
    owner(r);
    const body = z
      .object({ from: z.string().trim().min(3).max(30), body: z.string().trim().min(1).max(500) })
      .strict()
      .parse(r.body);
    const result = await texts.simulate(body);
    return { result, view: await texts.view() };
  });
  app.post<Id>("/api/text-requests/:id/decision", async (r) => {
    owner(r);
    const body = z
      .object({
        decision: z.enum(["approve", "decline"]),
        fingerprint: z.string().max(64).optional(),
      })
      .strict()
      .parse(r.body);
    return texts.decide(r.params.id, body.decision, "hearth", body.fingerprint);
  });
  app.post<Id>("/api/text-requests/:id/allow", async (r) => {
    owner(r);
    const { name } = z
      .object({ name: z.string().trim().min(1).max(60) })
      .strict()
      .parse(r.body);
    return texts.allow(r.params.id, name);
  });
  app.post<Id>("/api/text-requests/:id/block", async (r, reply) => {
    owner(r);
    await texts.block(r.params.id);
    return reply.code(204).send();
  });
  app.post<Id>("/api/text-requests/:id/tell", async (r, reply) => {
    owner(r);
    const { send } = z.object({ send: z.boolean() }).strict().parse(r.body);
    await texts.tell(r.params.id, send);
    return reply.code(204).send();
  });

  app.post<Id>("/api/text-requests/:id/retry", async (r) => {
    owner(r);
    return texts.retry(r.params.id);
  });

  // This phone becomes the Request line: its key is made here and shown to the app once. The
  // Hearth app asks for it from inside the owner's signed-in page (apps/android, RequestLine).
  app.post("/api/text-requests/phone", async (r) => {
    owner(r);
    const { name } = z
      .object({ name: z.string().trim().max(60).optional() })
      .strict()
      .parse(r.body ?? {});
    const { key } = await keys.issueRelayKey(name ?? "Android phone");
    return { key, config: await texts.phoneConfig() };
  });
  app.delete("/api/text-requests/phone", async (r) => {
    owner(r);
    await keys.revokeRelay();
    texts.stop();
    return texts.view();
  });

  // Approving from Discord: the owner links the one account that may press Approve.
  app.post("/api/text-requests/discord/link", async (r) => {
    owner(r);
    await texts.startDiscordLink();
    return texts.view();
  });
  app.post("/api/text-requests/discord/confirm", async (r) => {
    owner(r);
    const { userId } = z
      .object({ userId: z.string().min(1).max(40) })
      .strict()
      .parse(r.body);
    await texts.confirmDiscordLink(userId);
    return texts.view();
  });
  app.delete("/api/text-requests/discord", async (r) => {
    owner(r);
    await texts.unlinkDiscord();
    return texts.view();
  });

  /* ---------- the phone ---------- */

  const phone = (r: FastifyRequest) => {
    if (r.key?.kind === "relay") return;
    throw new ForbiddenAuthError("Only the Request line's phone can do that.");
  };

  app.post("/api/text-relay/incoming", async (r) => {
    phone(r);
    const body = z
      .object({
        from: z.string().min(1).max(40),
        body: z.string().max(2000),
        ref: z.string().max(80).optional(),
      })
      .strict()
      .parse(r.body);
    // The phone learns only that the text arrived: what Hearth made of it is the owner's to see.
    await texts.incoming({
      from: body.from,
      body: body.body,
      ...(body.ref ? { ref: body.ref } : {}),
    });
    return { ok: true, config: await texts.phoneConfig() };
  });
  app.get<{ Querystring: { wait?: string } }>("/api/text-relay/outbox", async (r) => {
    phone(r);
    const wait = Math.min(50, Math.max(0, Number(r.query.wait) || 0));
    return texts.outbox(wait * 1000);
  });
  app.post<Id>("/api/text-relay/outbox/:id", async (r: FastifyRequest<Id>, reply: FastifyReply) => {
    phone(r);
    const body = z
      .object({ ok: z.boolean(), error: z.string().max(300).optional() })
      .strict()
      .parse(r.body);
    const id = Number(r.params.id);
    if (Number.isInteger(id) && id > 0) await texts.sent(id, body.ok, body.error);
    return reply.code(204).send();
  });
}
