import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  VAULT_COLORS,
  VAULT_ITEM_NAME_MAX,
  VAULT_NAME_MAX,
  vaultHostOk,
  type VaultTunnelState,
} from "@dragon-control/core";
import { ForbiddenAuthError } from "../auth/service";
import { InvalidRequestError } from "../store/errors";
import { joinUrl } from "../apps/http";
import type { SharedVault } from "./service";
import { suggestNames, type CheckName } from "./names";
import { outsideDownSteps, outsideUpSteps } from "./tunnel";

/**
 * Shared Vault's API for the owner (never a home tablet: it invites people and shows everyone's
 * photos). Changes to Immich are plans (app-immich-control vault-* steps); these routes read, and
 * keep Hearth's own records. Originals and videos stream through Hearth, so Immich's key never
 * reaches the browser.
 */
export function registerSharedVaultRoutes(
  app: FastifyInstance,
  vault: SharedVault,
  opts: {
    /** Where the tunnel app reads its token (never the token itself). */
    tokenFile: string;
    /** What Hearth made on Cloudflare for Shared Vault, when outside access is on. */
    tunnel: () => Promise<VaultTunnelState | undefined>;
    /** Whether a name already answers (public DNS and HTTPS), for the setup form. */
    checkName: CheckName;
    /** The Cloudflare accounts Hearth has (services with an API token). */
    cloudflareServices: () => Promise<{ id: string; name: string }[]>;
    /** Immich's address and key for one request (the key stays on the server). */
    immichFetch: (
      serviceId: string,
      purpose: string,
      fn: (base: string, key: string) => Promise<Response>,
    ) => Promise<Response>;
  },
) {
  const owner = (request: FastifyRequest) => {
    if (!request.session) throw new ForbiddenAuthError("Sign in to do this.");
    if (request.session.method === "home")
      throw new ForbiddenAuthError("Use Shared Vault from Hearth itself, not a home tablet.");
    return "you" as const;
  };
  const Id = z.object({ id: z.string().uuid() });

  app.get("/api/shared-vault", async (request) => {
    owner(request);
    return vault.view();
  });

  // Outside access: what is set up, and the steps (protected plans) that set it up or turn it off.
  // These only describe the steps; the owner approves them where they asked (ApproveHere).
  app.get("/api/shared-vault/outside", async (request) => {
    owner(request);
    const [state, cloudflare] = await Promise.all([opts.tunnel(), opts.cloudflareServices()]);
    return {
      ...(state?.partial
        ? { unfinished: { joinHost: state.joinHost, photosHost: state.photosHost } }
        : state
          ? {
              on: {
                zone: state.zone,
                joinHost: state.joinHost,
                photosHost: state.photosHost,
                at: state.at,
              },
            }
          : {}),
      cloudflare,
    };
  });

  const host = z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^[a-z0-9.-]+$/);

  // Before setting up: two names nothing uses yet (with {zone} only), or whether the names the
  // owner typed already reach something (a wildcard, a site at home), said in the form.
  app.post("/api/shared-vault/outside/names", async (request) => {
    owner(request);
    const b = z
      .object({ zone: host, joinHost: host.optional(), photosHost: host.optional() })
      .strict()
      .parse(request.body);
    const under = (h: string) => vaultHostOk(h, b.zone);
    if (!b.joinHost && !b.photosHost) return suggestNames(b.zone, opts.checkName);
    if (![b.joinHost, b.photosHost].every((h) => !h || under(h)))
      throw new InvalidRequestError(`Both addresses go under ${b.zone}, like vault.${b.zone}.`);
    const [join, photos] = await Promise.all([
      b.joinHost ? opts.checkName(b.joinHost, b.zone) : undefined,
      b.photosHost ? opts.checkName(b.photosHost, b.zone) : undefined,
    ]);
    return { ...(join ? { join } : {}), ...(photos ? { photos } : {}) };
  });

  app.post("/api/shared-vault/outside/steps", async (request) => {
    owner(request);
    const b = z
      .object({
        serviceId: z.string().min(1).max(64),
        turn: z.enum(["on", "off"]),
        zone: host.optional(),
        joinHost: host.optional(),
        photosHost: host.optional(),
        inUseOk: z.array(host).max(2).optional(),
      })
      .strict()
      .parse(request.body);
    if (!(await opts.cloudflareServices()).some((x) => x.id === b.serviceId))
      throw new InvalidRequestError("That isn't a Cloudflare account Hearth has.");
    if (b.turn === "off") return { steps: outsideDownSteps(b.serviceId) };
    if (!b.zone) throw new InvalidRequestError("Choose the domain to use.");
    return {
      steps: outsideUpSteps({
        cloudflareId: b.serviceId,
        zone: b.zone,
        ...(b.joinHost ? { joinHost: b.joinHost } : {}),
        ...(b.photosHost ? { photosHost: b.photosHost } : {}),
        ...(b.inUseOk?.length ? { inUseOk: b.inUseOk.join(",") } : {}),
        tokenFile: opts.tokenFile,
      }),
    };
  });

  app.get("/api/shared-vault/space", async (request) => {
    owner(request);
    return vault.space();
  });

  app.get("/api/shared-vault/folders/:id/items", async (request) => {
    owner(request);
    const { id } = Id.parse(request.params);
    const q = z
      .object({
        page: z.coerce.number().int().min(1).max(1000).optional(),
        user: z.string().uuid().optional(),
        videos: z.enum(["1", "0"]).optional(),
      })
      .parse(request.query);
    return vault.items(id, {
      ...(q.page ? { page: q.page } : {}),
      ...(q.user ? { userId: q.user } : {}),
      videos: q.videos === "1",
    });
  });

  app.put("/api/shared-vault/folders/:id/done", async (request) => {
    const actor = owner(request);
    const { id } = Id.parse(request.params);
    const { done } = z.object({ done: z.boolean() }).strict().parse(request.body);
    return vault.setDone(id, done, actor);
  });

  app.put("/api/shared-vault/folders/:id/color", async (request) => {
    const actor = owner(request);
    const { id } = Id.parse(request.params);
    const { color } = z
      .object({ color: z.enum(VAULT_COLORS) })
      .strict()
      .parse(request.body);
    return vault.setColor(id, color, actor);
  });

  // A folder copied to a drive for Studio and the TV, kept in step (the files stay if it stops).
  app.post("/api/shared-vault/folders/:id/copy", async (request) => {
    const actor = owner(request);
    const { id } = Id.parse(request.params);
    const { rootId } = z
      .object({ rootId: z.string().min(1).max(200) })
      .strict()
      .parse(request.body);
    return vault.startCopy(id, rootId, actor);
  });

  app.delete("/api/shared-vault/folders/:id/copy", async (request) => {
    const actor = owner(request);
    const { id } = Id.parse(request.params);
    return vault.stopCopy(id, actor);
  });

  app.get("/api/shared-vault/folders/:id/tv", async (request) => {
    owner(request);
    const { id } = Id.parse(request.params);
    return vault.tvTargets(id);
  });

  // A folder grouped into events (Hearth only), and the owner's names for them.
  app.get("/api/shared-vault/folders/:id/events", async (request) => {
    owner(request);
    const { id } = Id.parse(request.params);
    return vault.events(id);
  });

  app.put("/api/shared-vault/events/:event/name", async (request) => {
    const actor = owner(request);
    const { event } = z.object({ event: z.string().max(40) }).parse(request.params);
    const { name } = z
      .object({ name: z.string().max(VAULT_NAME_MAX).nullable() })
      .strict()
      .parse(request.body);
    return vault.setEventName(event, name, actor);
  });

  // A photo's name in Hearth (the file in Immich keeps its own); null brings the readable one back.
  app.put("/api/shared-vault/folders/:id/items/:asset/name", async (request) => {
    const actor = owner(request);
    const { id, asset } = z
      .object({ id: z.string().uuid(), asset: z.string().uuid() })
      .parse(request.params);
    const { name } = z
      .object({ name: z.string().max(VAULT_ITEM_NAME_MAX).nullable() })
      .strict()
      .parse(request.body);
    return vault.setItemName(id, asset, name, actor);
  });

  app.post("/api/shared-vault/invites", async (request) => {
    const actor = owner(request);
    const b = z
      .object({
        folderId: z.string().uuid(),
        name: z.string().max(200).optional(),
        personId: z.string().uuid().optional(),
      })
      .strict()
      .refine((x) => Boolean(x.name) !== Boolean(x.personId), "Give a name or a person, not both.")
      .parse(request.body);
    return vault.invite(b, actor);
  });

  app.delete("/api/shared-vault/invites/:id", async (request) => {
    const actor = owner(request);
    const { id } = Id.parse(request.params);
    return vault.cancelInvite(id, actor);
  });

  // An original (Download original) or a video (played in the viewer), streamed from Immich.
  const stream = async (
    request: FastifyRequest,
    reply: FastifyReply,
    what: "original" | "video",
  ) => {
    owner(request);
    const { id, asset } = z
      .object({ id: z.string().uuid(), asset: z.string().uuid() })
      .parse(request.params);
    const { serviceId } = await vault.assertInFolder(id, asset);
    const range = request.headers.range;
    const res = await opts.immichFetch(serviceId, `stream a Shared Vault ${what}`, (base, key) =>
      fetch(
        joinUrl(
          base,
          what === "original"
            ? `/api/assets/${asset}/original`
            : `/api/assets/${asset}/video/playback`,
        ),
        {
          headers: { "x-api-key": key, ...(range ? { range } : {}) },
          signal: AbortSignal.timeout(10 * 60_000),
        },
      ),
    );
    if (!res.ok && res.status !== 206) return reply.code(404).send({ error: "Not found" });
    const type = res.headers.get("content-type") ?? "application/octet-stream";
    const safe = /^(image|video)\//.test(type) ? type : "application/octet-stream";
    reply
      .code(res.status)
      .header("content-type", safe)
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "sandbox; default-src 'none'")
      .header("cache-control", "private, max-age=3600");
    for (const h of ["content-length", "content-range", "accept-ranges"]) {
      const v = res.headers.get(h);
      if (v) reply.header(h, v);
    }
    if (what === "original") reply.header("content-disposition", "attachment");
    return reply.send(
      res.body ? Readable.fromWeb(res.body as import("node:stream/web").ReadableStream) : "",
    );
  };
  app.get("/api/shared-vault/folders/:id/original/:asset", (request, reply) =>
    stream(request, reply, "original"),
  );
  app.get("/api/shared-vault/folders/:id/video/:asset", (request, reply) =>
    stream(request, reply, "video"),
  );
}
