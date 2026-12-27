import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { isFullSession } from "../auth/limited";
import { viaPublic } from "../auth/routes";
import { ConflictError } from "../store/errors";
import type { AccessKeys } from "../auth/tokens";
import { ForbiddenAuthError } from "../auth/service";
import type { TextRequests } from "./service";

/**
 * The Request line's routes (docs/design/TEXT_REQUESTS.md), in two groups that never mix:
 *
 * - /api/text-requests: the owner, signed in. Not an access key, not a home tablet or a TV, and
 *   not Ember (agent/hearth-api.ts keeps these on its never-list: they hold other people's texts,
 *   and approving is the owner's alone). Ember sets the Request line up another way: it reads
 *   GET /api/request-line (no texts, no key) and proposes request-line plan steps the owner
 *   approves (texts/ember-ops.ts).
 * - /api/text-relay: the Request line's phone, with its own key (auth/tokens.ts). That key opens
 *   these four routes and nothing else. It can hand over a text and fetch texts to send; it can
 *   never approve anything or read the list.
 */

const settingsPatch = z
  .object({
    enabled: z.boolean().optional(),
    mode: z.enum(["line", "own"]).optional(),
    askQuestions: z.boolean().optional(),
    confirmTitle: z.boolean().optional(),
    answerHave: z.boolean().optional(),
    declineReply: z.boolean().optional(),
    tellWhenReady: z.boolean().optional(),
    readyPicture: z.boolean().optional(),
    serverName: z.string().max(60).optional(),
    ownerPhone: z.string().max(30).optional(),
    approveByText: z.boolean().optional(),
    wording: z
      .object({
        approved: z.string().max(400).optional(),
        declined: z.string().max(400).optional(),
        available: z.string().max(400).optional(),
        requested: z.string().max(400).optional(),
        ready: z.string().max(400).optional(),
        bannerTop: z.string().max(400).optional(),
        bannerLabel: z.string().max(400).optional(),
        haveTop: z.string().max(400).optional(),
        haveLabel: z.string().max(400).optional(),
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
  app.put<Id>("/api/text-requests/people/:id/watch", async (r) => {
    owner(r);
    const { watchOn } = z
      .object({ watchOn: z.string().max(80) })
      .strict()
      .parse(r.body);
    return texts.setWatchOn(r.params.id, watchOn);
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

  // "Check now": what has arrived, without waiting for the next look (every two minutes).
  app.post("/api/text-requests/check", async (r) => {
    owner(r);
    await texts.tick();
    return texts.view();
  });
  // The picture a text carried (the arrival banner), for the owner's own log.
  app.get<Id>("/api/text-requests/messages/:id/picture", async (r, reply) => {
    owner(r);
    const p = await texts.picture(Number(r.params.id) || 0);
    if (!p) return reply.code(404).send({ error: "not-found", message: "No picture." });
    return reply.type(p.type).header("cache-control", "private, max-age=3600").send(p.bytes);
  });
  // What the arrival picture looks like with a server name (Settings shows it while typing).
  app.get<{ Querystring: { name?: string; top?: string; label?: string; kind?: string } }>(
    "/api/text-requests/preview/arrival",
    async (r, reply) => {
      owner(r);
      const words = (v?: string) => (v === undefined ? undefined : String(v).slice(0, 240));
      const jpeg = await texts.previewBanner({
        ...(r.query.name !== undefined ? { name: String(r.query.name).slice(0, 60) } : {}),
        ...(words(r.query.top) ? { top: words(r.query.top)! } : {}),
        ...(words(r.query.label) ? { label: words(r.query.label)! } : {}),
        // Which picture: the arrival one, or the one for a title already in the library.
        kind: r.query.kind === "available" ? "available" : "ready",
      });
      if (!jpeg)
        return reply
          .code(404)
          .send({ error: "not-found", message: "Pictures cannot be drawn on this machine." });
      return reply.type("image/jpeg").header("cache-control", "no-store").send(jpeg);
    },
  );
  app.post<Id>("/api/text-requests/:id/retry", async (r) => {
    owner(r);
    return texts.retry(r.params.id);
  });

  // This phone becomes the Request line: its key is made here and shown to the app once. The
  // Hearth app asks for it from inside the owner's signed-in page (apps/android, RequestLine).
  app.post("/api/text-requests/phone", async (r) => {
    owner(r);
    // The phone's key only works on the home network or Tailscale. Made from the internet
    // address it could never be used, so the phone is told to switch first, not handed a key.
    if (viaPublic(r))
      throw new ConflictError(
        "This phone is reaching Hearth through its internet address. The Request line only works on your home network or Tailscale, so switch this app to Hearth's home address first.",
      );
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
        /** How the phone saw it: a plain text, or its messaging app's notification. */
        via: z.enum(["sms", "chat"]).optional(),
        /** The conversation it came from, as the phone names it (handed back with replies). */
        thread: z.string().max(300).optional(),
        /** The group chat it was said in. */
        group: z.string().max(80).optional(),
      })
      .strict()
      .parse(r.body);
    // The phone learns only that the text arrived: what Hearth made of it is the owner's to see.
    await texts.incoming({
      from: body.from,
      body: body.body,
      ...(body.ref ? { ref: body.ref } : {}),
      ...(body.via ? { via: body.via } : {}),
      ...(body.thread ? { thread: body.thread } : {}),
      ...(body.group ? { group: body.group } : {}),
    });
    return { ok: true, config: await texts.phoneConfig() };
  });
  app.get<{ Querystring: { wait?: string; paths?: string } }>(
    "/api/text-relay/outbox",
    async (r) => {
      phone(r);
      const wait = Math.min(50, Math.max(0, Number(r.query.wait) || 0));
      // How the phone reads messages right now (its notifications, plain texts), for the page.
      if (typeof r.query.paths === "string") texts.notePaths(r.query.paths.slice(0, 40).split(","));
      // The last messages it saw and why each was or was not passed on (names only, no words).
      // In a header, never the address: addresses are written to the log, and this has names.
      const saw = r.headers["x-hearth-saw"];
      if (typeof saw === "string" && saw.length <= 4000 && /^[A-Za-z0-9_-]+$/.test(saw))
        texts.noteSaw(Buffer.from(saw, "base64url").toString("utf8"));
      return texts.outbox(wait * 1000);
    },
  );
  app.post<Id>("/api/text-relay/outbox/:id", async (r: FastifyRequest<Id>, reply: FastifyReply) => {
    phone(r);
    const body = z
      .object({
        ok: z.boolean(),
        error: z.string().max(300).optional(),
        /** For a text with a picture: whether the picture went too. */
        picture: z.boolean().optional(),
        /** How it went: the messaging app's own Reply, a picture message, or a text. */
        via: z.enum(["chat", "mms", "sms"]).optional(),
      })
      .strict()
      .parse(r.body);
    const id = Number(r.params.id);
    if (Number.isInteger(id) && id > 0)
      await texts.sent(id, body.ok, body.error, body.picture, body.via);
    return reply.code(204).send();
  });
  // The picture for a text the phone is about to send. Never public: the phone fetches it with
  // its key over the home network, and attaches it to the message itself.
  app.get<Id>("/api/text-relay/outbox/:id/picture", async (r, reply) => {
    phone(r);
    const p = await texts.picture(Number(r.params.id) || 0, true);
    if (!p) return reply.code(404).send({ error: "not-found", message: "No picture." });
    return reply.type(p.type).header("cache-control", "no-store").send(p.bytes);
  });
}
