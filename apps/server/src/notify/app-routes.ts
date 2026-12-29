import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { APP_NOTICE_CATEGORIES } from "@dragon-control/core";
import { isFullSession } from "../auth/limited";
import { viaPublic } from "../auth/routes";
import { ForbiddenAuthError, UnauthorizedError } from "../auth/service";
import type { AccessKeys } from "../auth/tokens";
import { ConflictError, NotFoundError } from "../store/errors";
import type { Notifier } from "./notifier";

/**
 * Notifications in the Hearth app on a phone (notify/app-notices.ts), in two groups that never
 * mix, like the Request line's:
 *
 * - /api/notifications/app: the owner, signed in, from the page inside the app. Turning a phone
 *   on makes its key here and shows it to the app once. Never an access key, a home tablet, a
 *   TV or Ember (agent/hearth-api.ts keeps these on its never-list): a key is the owner's alone.
 * - /api/app-notify: the phone, with its own key (auth/tokens.ts). That key opens the one inbox
 *   route and nothing else. It can fetch that phone's notifications; it can never approve
 *   anything, read anything else, or change a setting.
 */

type Id = { Params: { id: string } };

export function registerAppNoticeRoutes(
  app: FastifyInstance,
  notifier: Notifier,
  keys: AccessKeys,
) {
  const owner = (r: FastifyRequest) => {
    if (r.session && isFullSession(r.session) && r.session.id !== "ember" && !r.key) return;
    throw new ForbiddenAuthError("Only you can set up a phone's notifications.");
  };

  /* ---------- the owner ---------- */

  app.get("/api/notifications/app", async (r) => {
    owner(r);
    const seen = await keys.appKeysSeen();
    return {
      categories: APP_NOTICE_CATEGORIES,
      devices: (await notifier.appDevices()).map((d) => ({
        ...d,
        ...(seen.get(d.id) ? { lastSeenAt: seen.get(d.id) } : {}),
      })),
    };
  });

  // This phone turns notifications on: its key is made here and shown to the app once. The
  // Hearth app asks for it from inside the owner's signed-in page (apps/android, Notices).
  app.post("/api/notifications/app", async (r) => {
    owner(r);
    // The phone's key only works on the home network or Tailscale. Made from the internet
    // address it could never be used, so the phone is told to switch first, not handed a key.
    if (viaPublic(r))
      throw new ConflictError(
        "This phone is reaching Hearth through its internet address. Notifications in the app only work on your home network or Tailscale, so switch this app to Hearth's home address first.",
      );
    const body = z
      .object({
        name: z.string().trim().max(60).optional(),
        /** The phone had notifications on before: it keeps its choices, with a new key. */
        id: z.string().max(40).optional(),
      })
      .strict()
      .parse(r.body ?? {});
    const name = body.name || "Android phone";
    const { id } = await notifier.appTurnOn({ name, ...(body.id ? { id: body.id } : {}) });
    const { key } = await keys.issueAppKey(id, name);
    return { id, key };
  });

  app.put<Id>("/api/notifications/app/:id/requests", async (r, reply) => {
    owner(r);
    const { on } = z.object({ on: z.boolean() }).strict().parse(r.body);
    await notifier.appSetRequests(r.params.id, on);
    return reply.code(204).send();
  });

  // Turned off (from the phone itself, or for a phone that is gone): its key ends at once.
  app.delete<Id>("/api/notifications/app/:id", async (r, reply) => {
    owner(r);
    if (!(await notifier.appDevice(r.params.id))) throw new NotFoundError("No such phone.");
    await notifier.remove(r.params.id);
    await keys.revokeAppKey(r.params.id);
    return reply.code(204).send();
  });

  /* ---------- the phone ---------- */

  app.get<{ Querystring: { after?: string; wait?: string } }>(
    "/api/app-notify/inbox",
    async (r) => {
      if (r.key?.kind !== "app")
        throw new ForbiddenAuthError("Only a phone with the Hearth app can do that.");
      // Its notifications were turned off in Hearth: the key ends, and the phone turns itself off.
      if (!(await notifier.appDevice(r.key.id))) {
        await keys.revokeAppKey(r.key.id);
        throw new UnauthorizedError("Notifications were turned off for this phone.");
      }
      const wait = Math.min(50, Math.max(0, Number(r.query.wait) || 0));
      const after = Math.max(0, Math.floor(Number(r.query.after) || 0));
      return {
        ...(await notifier.app.inbox(r.key.id, after, wait * 1000)),
        // The categories and their plain names, so a phone learns a new kind without an update.
        categories: APP_NOTICE_CATEGORIES.map(({ id, name, description, importance }) => ({
          id,
          name,
          description,
          importance,
        })),
      };
    },
  );
}
