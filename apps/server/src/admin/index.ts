import { existsSync } from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { DbHandle } from "../db/client";
import type { ActionRunner } from "../actions/service";
import type { Memory } from "../memory/service";
import { z } from "zod";
import { originOf } from "../auth/routes";
import { ForbiddenAuthError } from "../auth/service";
import { isFullSession } from "../auth/limited";
import { InvalidRequestError, NotFoundError } from "../store/errors";
import { AdminRights, type RightsDeps } from "./admin-rights";
import { Capabilities } from "./capabilities";
import { Elevation } from "./elevation";
import { realContainerExec, type ContainerExec } from "./docker-exec";
import { HostInvestigation, realRun, type Runner } from "./host";
import { ConfigOperations } from "./operations";
import { Recyclarr } from "./recyclarr";
import { RootApprovals } from "./root-approvals";
import { HostScopes, type ScopeRules } from "./scope";

/** Host administration (feature request 21; docs/design/HOST_ADMINISTRATION.md). */
export interface Admin {
  scopes: HostScopes;
  host: HostInvestigation;
  capabilities: Capabilities;
  recyclarr: Recyclarr;
  config: ConfigOperations;
  /** The root-owned elevated executor, when the owner set it up. */
  elevation: Elevation;
  /** The owner's switch for it: Settings, Security, Admin rights for Ember. */
  rights: AdminRights;
  backupRoot: string;
  docsRoot?: string;
}

/**
 * Where service configuration backups go: the host's backup ledger. On the home server that is
 * /srv/homelab/backups (beside Hearth's own backups), per its documented convention
 * backups/<service>/<date>-<reason>/. Elsewhere, a folder in Hearth's data.
 */
export function serviceBackupRoot(env: NodeJS.ProcessEnv, dataDir: string): string {
  if (env.DC_SERVICE_BACKUP_DIR) return path.resolve(env.DC_SERVICE_BACKUP_DIR);
  if (env.DC_BACKUP_DIR) return path.dirname(path.resolve(env.DC_BACKUP_DIR));
  return path.join(dataDir, "service-backups");
}

/**
 * The host's own documentation, which conventions come from: DC_HOST_DOCS, or a "docs" folder
 * beside the backup ledger (/srv/homelab/backups and /srv/homelab/docs), when there is one.
 */
export function hostDocsRoot(env: NodeJS.ProcessEnv, dataDir?: string): string | undefined {
  if (env.DC_HOST_DOCS) return path.resolve(env.DC_HOST_DOCS);
  if (!env.DC_SERVICE_BACKUP_DIR && !env.DC_BACKUP_DIR) return undefined;
  const beside = path.join(path.dirname(serviceBackupRoot(env, dataDir ?? "")), "docs");
  return existsSync(beside) ? beside : undefined;
}

export function createAdmin(
  handle: DbHandle,
  runner: ActionRunner,
  opts: {
    backupRoot: string;
    docsRoot?: string;
    rules?: Partial<ScopeRules>;
    memory?: Memory;
    exec?: ContainerExec;
    run?: Runner;
    elevation?: Elevation;
    /** Admin rights for Ember: where this Hearth is installed, and stand-ins for tests. */
    rights?: Partial<Omit<RightsDeps, "handle" | "elevation">>;
    /** Waiting while containers come back (tests pass a no-op). */
    wait?: (ms: number) => Promise<void>;
  },
): Admin {
  const scopes = new HostScopes(handle, runner.containerTools, opts.rules);
  const elevation = opts.elevation ?? new Elevation();
  if (!elevation.rootApprovals)
    elevation.useApprovals(new RootApprovals(handle, () => elevation.trustedPasskeys()));
  const rights = new AdminRights({ handle, elevation, appDir: process.cwd(), ...opts.rights });
  // An approved step that needs admin rights while they are off asks the owner and waits.
  elevation.useRightsGate(rights.gate);
  const recyclarr = new Recyclarr(opts.exec ?? realContainerExec);
  return {
    scopes,
    host: new HostInvestigation(handle, scopes, opts.run ?? realRun),
    capabilities: new Capabilities(handle),
    recyclarr,
    config: new ConfigOperations(
      handle,
      scopes,
      recyclarr,
      runner.containerTools,
      runner,
      opts.backupRoot,
      opts.memory,
      {
        run: opts.run ?? realRun,
        exec: opts.exec ?? realContainerExec,
        ...(opts.wait ? { wait: opts.wait } : {}),
      },
      elevation,
    ),
    elevation,
    rights,
    backupRoot: opts.backupRoot,
    ...(opts.docsRoot ? { docsRoot: opts.docsRoot } : {}),
  };
}

/** Yours to give and withdraw: session routes only (no access key reaches them). */
export function registerAdminRoutes(
  app: FastifyInstance,
  admin: Admin,
  /** Whether this request's owner confirmed it is them just now (a fresh "it's you"). */
  recentlyVerified: (request: FastifyRequest) => boolean,
) {
  // F31: root actions waiting for the owner's passkey (a step that only knew its action while
  // running). Signing needs the passkey itself, so nothing here can be done for the owner.
  const approvals = () => {
    const a = admin.elevation.rootApprovals;
    if (!a) throw new NotFoundError("Root approvals are not set up here.");
    return a;
  };
  app.get("/api/admin/root-approvals", async () => ({
    pending: admin.elevation.rootApprovals?.list() ?? [],
  }));
  app.post<{ Params: { id: string } }>("/api/admin/root-approvals/:id/options", async (request) => {
    const a = approvals();
    return a.options(a.pendingItems(request.params.id), originOf(request));
  });
  app.post<{ Params: { id: string } }>("/api/admin/root-approvals/:id", async (request, reply) => {
    const body = z
      .object({ response: z.object({ id: z.string().max(1024) }).passthrough() })
      .strict()
      .parse(request.body);
    await approvals().sign(request.params.id, originOf(request), body.response as never);
    return reply.code(204).send();
  });
  app.delete<{ Params: { id: string } }>(
    "/api/admin/root-approvals/:id",
    async (request, reply) => {
      approvals().decline(request.params.id);
      return reply.code(204).send();
    },
  );
  app.get<{ Querystring: { all?: string } }>("/api/admin/scopes", async (request) => ({
    scopes: await admin.scopes.list({ all: request.query.all === "1" }),
    host: (await admin.scopes.localHost()) ?? null,
    backupRoot: admin.backupRoot,
    docsRoot: admin.docsRoot ?? null,
  }));
  // Switching host administration on reaches the whole machine: it needs a fresh "it's you",
  // wherever it is asked from (Settings, or a panel that needs it). Switching off never does.
  app.post("/api/admin/scopes", async (request) => {
    if (!recentlyVerified(request))
      throw new ForbiddenAuthError(
        "Host administration reaches the whole machine. Confirm it's you, then switch it on.",
      );
    return admin.scopes.enable(request.body);
  });
  app.delete<{ Params: { id: string } }>("/api/admin/scopes/:id", async (request, reply) => {
    await admin.scopes.revoke(request.params.id);
    return reply.code(204).send();
  });
  // What the elevated executor may do (its scope), never anything it was asked to do.
  app.get("/api/admin/elevation", async () => admin.elevation.state(true));
  app.get("/api/admin/capabilities", async () => admin.capabilities.list());
  app.post("/api/admin/capabilities/detect", async () =>
    admin.capabilities.detect((await admin.scopes.localHost())?.id),
  );
  app.post<{ Params: { id: string } }>(
    "/api/admin/capabilities/:id/dismiss",
    async (request, reply) => {
      await admin.capabilities.dismiss(request.params.id);
      return reply.code(204).send();
    },
  );
}

/**
 * Admin rights for Ember (admin/admin-rights.ts). The owner's alone: a signed-in owner session,
 * never an access key, never Ember (these addresses are on her never-list too), and every change
 * starts with a tap of their passkey over exactly that change.
 */
/** A question's id as Hearth makes them (letters, digits, - and _), or the request is refused. */
export function requestId(id: string): string {
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(id))
    throw new InvalidRequestError("That is not one of Ember's questions.");
  return id;
}

export function registerAdminRightsRoutes(app: FastifyInstance, admin: Admin) {
  const rights = admin.rights;
  const owner = (request: FastifyRequest) => {
    const s = request.session;
    if (!s || !isFullSession(s) || request.key || s.id === "ember")
      throw new ForbiddenAuthError("Only you can do this, signed in to Hearth.");
    // Reached through another Hearth's link: a computer's administrator rights are given at that
    // computer's own Hearth, where its owner's passkey is.
    if (s.id === "hub-link")
      throw new ForbiddenAuthError("Open that PC's own Hearth to give Ember admin rights there.");
    return s;
  };
  app.get("/api/admin/rights", async (request) => {
    owner(request);
    return rights.view(originOf(request));
  });
  // What a change will do, and the passkey request that starts it.
  app.post("/api/admin/rights/begin", async (request) => {
    const s = owner(request);
    const body = z
      .object({
        action: z.enum(["on", "change", "remove", "repair"]),
        scope: z
          .object({
            roots: z.array(z.string().max(300)).max(40),
            groups: z.array(z.string().max(40)).max(20),
            units: z.array(z.string().max(120)).max(40),
          })
          .strict()
          .optional(),
      })
      .strict()
      .parse(request.body ?? {});
    return rights.begin(s.id, originOf(request), body.action, body.scope);
  });
  app.post("/api/admin/rights/confirm", async (request) => {
    const s = owner(request);
    const body = z
      .object({ response: z.object({ id: z.string().max(1024) }).passthrough() })
      .strict()
      .parse(request.body ?? {});
    return rights.confirm(s.id, originOf(request), body.response as never);
  });
  // The computer's password arrives as the request's raw bytes, never as text inside JSON: it is
  // not parsed, not turned into a string, not logged, and is overwritten as soon as sudo has it.
  // The ticket from the passkey tap comes in a header, so the body is the password and nothing else.
  void app.register(async (scope) => {
    // Its own reader for these bytes, with a password-sized limit (the app's general one for
    // uploads takes megabytes).
    if (scope.hasContentTypeParser("application/octet-stream"))
      scope.removeContentTypeParser("application/octet-stream");
    scope.addContentTypeParser(
      "application/octet-stream",
      { parseAs: "buffer", bodyLimit: 1024 },
      (_request, body, done) => done(null, body),
    );
    scope.post("/api/admin/rights/apply", { bodyLimit: 1024 }, async (request) => {
      const body = Buffer.isBuffer(request.body) ? request.body : null;
      try {
        const s = owner(request);
        const ticket = request.headers["x-hearth-ticket"];
        if (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{20,64}$/.test(ticket))
          throw new InvalidRequestError("Tap your passkey first.");
        // The question of Ember's the owner is answering (they came from its Yes), if any.
        const ask = request.headers["x-hearth-ask"];
        return await rights.apply(
          s.id,
          ticket,
          body && body.length ? body : null,
          typeof ask === "string" && /^[A-Za-z0-9_-]{6,40}$/.test(ask) ? ask : undefined,
        );
      } finally {
        body?.fill(0);
      }
    });
  });
  // Off is never held up: no passkey, no password, at once.
  app.post("/api/admin/rights/off", async (request) => {
    owner(request);
    return rights.switchOff();
  });
  // The answer is "done", nothing more: the page reads the list again, and nothing the request
  // named or Ember wrote is sent back in this reply.
  app.post<{ Params: { id: string } }>(
    "/api/admin/rights/requests/:id/decline",
    async (request, reply) => {
      owner(request);
      await rights.decline(requestId(request.params.id));
      return reply.code(204).send();
    },
  );
  // A granted question's conversation carries on, once (whichever page asks first).
  app.post<{ Params: { id: string } }>(
    "/api/admin/rights/requests/:id/continue",
    async (request) => {
      owner(request);
      const body = z
        .object({ pressed: z.boolean().optional() })
        .strict()
        .parse(request.body ?? {});
      const go = await rights.claimContinue(requestId(request.params.id), body.pressed === true);
      return { go };
    },
  );
}
