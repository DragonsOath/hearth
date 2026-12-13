import {
  ACTIONS,
  isTorrentClient,
  PROTECTION_FRESH_MS,
  PROTECTION_RUN_FRESH_MS,
  protectionRefusal,
  type ActionKind,
  type JobStepInput,
  type StepParams,
} from "@dragon-control/core";
import { eq } from "drizzle-orm";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import type { JobOperations, PlannedStep, StepRun } from "../jobs/operations";
import { isArr, isSeerr, type TorrentProtection } from "./service";

/**
 * The torrent protection gate (12-10): every step Hearth plans or runs passes through here, so no
 * way of starting a download gets around it: Ember's plans, the panels' buttons, Automatic
 * Recovery, the TV app's requests, Compose installs (the guard and checkProject), and future steps
 * alike. What it asks:
 *
 * - a step that could make a torrent app download or upload more (add, resume, force start,
 *   reannounce, priorities, settings, a write through its API, a change in its own web page) needs
 *   that torrent app verified protected;
 * - starting or restarting a torrent app needs it protected, or disconnected but held in by its VPN
 *   (restarting is how it rejoins its VPN's network);
 * - a step that makes Radarr, Sonarr, Lidarr, Chaptarr or Prowlarr search or grab needs every
 *   torrent client that app sends to verified;
 * - a Seerr request or approval needs every Radarr-like app verified.
 *
 * Pausing, removing, rechecking, labels and categories, reading, and stopping are never held back:
 * they never send anything out.
 */

type Need = "client" | "restart" | "arr" | "seerr";

const SAFE_CLIENT = new Set<ActionKind>([
  "app-qbt-pause",
  "app-qbt-remove",
  "app-qbt-remove-with-data",
  "app-qbt-recheck",
  "app-qbt-set-category",
  "app-qbt-set-tags",
  "app-qbt-category",
  "app-qbt-manual-sort",
  "stop-container",
  "credential-import",
  "config-edit",
  "config-restore",
  "compose-update-image",
  "compose-remove",
]);
const SAFE_OPS = new Set([
  "pause",
  "remove",
  "remove-with-data",
  "recheck",
  "label",
  "label-create",
  "label-delete",
  "labels-on",
]);
const CONTROL_WITH_OPS = new Set<ActionKind>(["app-transmission-control", "app-deluge-control"]);

const ARR_ALWAYS = new Set<ActionKind>([
  "app-arr-search",
  "app-arr-grab",
  "app-sonarr-season-pack",
  "app-arr-add-collection",
  "app-crucible-apply",
]);
const ARR_GRAB_OPS = new Set(["grab", "request", "search", "search-missing", "replace-download"]);
const SEERR_KINDS = new Set<ActionKind>([
  "app-seerr-approve",
  "app-seerr-request",
  "app-seerr-retry",
  "app-seerr-search-on-add",
]);

const truthy = (v: unknown) => v === true || v === "true" || v === 1 || v === "1";
const str = (v: unknown) => (typeof v === "string" ? v : v === undefined ? "" : String(v));

/** What a step needs, given the service it acts on (undefined: nothing). */
export function needOf(
  kind: ActionKind,
  params: StepParams | undefined,
  service: { image?: string | null; name: string } | undefined,
): Need | undefined {
  const p = params ?? {};
  if (!service) return undefined;
  const method = str(p.method).toUpperCase();
  const path = str(p.path);
  if (isTorrentClient(service)) {
    if (SAFE_CLIENT.has(kind)) return undefined;
    if (kind === "start-container" || kind === "restart-container") return "restart";
    if (CONTROL_WITH_OPS.has(kind)) return SAFE_OPS.has(str(p.op)) ? undefined : "client";
    if (kind === "app-qbt-force-start" && (p.value === false || p.value === "false"))
      return undefined;
    if (kind === "app-api-call")
      return method && method !== "GET" && method !== "HEAD" ? "client" : undefined;
    return ACTIONS[kind]?.changes ? "client" : undefined;
  }
  if (isSeerr(service)) {
    if (SEERR_KINDS.has(kind)) {
      if (kind === "app-seerr-search-on-add" && !truthy(p.on)) return undefined;
      return "seerr";
    }
    if (kind === "browser-change") return "seerr";
    if (kind === "app-api-call" && method && method !== "GET" && /request/i.test(path))
      return "seerr";
    return undefined;
  }
  if (isArr(service)) {
    if (ARR_ALWAYS.has(kind)) return "arr";
    if (kind === "app-arr-create") {
      const r = str(p.resource);
      return !r || /^(movie|series|artist|author|book)$/i.test(r) ? "arr" : undefined;
    }
    if (kind === "app-arr-command")
      return /search|grab|rss/i.test(str(p.command)) ? "arr" : undefined;
    if (kind === "app-arr-queue-remove") return truthy(p.recover) ? "arr" : undefined;
    if (kind === "app-lidarr-control" || kind === "app-chaptarr-control")
      return ARR_GRAB_OPS.has(str(p.op)) ? "arr" : undefined;
    if (kind === "browser-change") return "arr";
    if (
      kind === "app-api-call" &&
      method &&
      method !== "GET" &&
      method !== "HEAD" &&
      /command|release|movie|series|artist|album|book|author|queue/i.test(path)
    )
      return "arr";
    return undefined;
  }
  return undefined;
}

export class TorrentGate {
  constructor(
    private readonly handle: DbHandle,
    private readonly protection: TorrentProtection,
  ) {}

  private async service(id: string) {
    return this.handle.db.select().from(t.services).where(eq(t.services.id, id)).get();
  }

  /** Whether this step may go ahead now; the plain reason when it may not. */
  async check(
    kind: ActionKind,
    serviceId: string,
    params: StepParams | undefined,
    maxAgeMs: number,
  ): Promise<string | undefined> {
    const s = await this.service(serviceId);
    const need = needOf(kind, params, s ?? undefined);
    if (!need || !s) return undefined;
    if (need === "client") {
      const a = await this.protection.authorizeClient(serviceId, maxAgeMs);
      return a.ok ? undefined : a.reason;
    }
    if (need === "restart") {
      const r = await this.protection.verify(serviceId);
      return r.state === "protected" || r.state === "disconnected"
        ? undefined
        : protectionRefusal(r);
    }
    if (need === "arr") {
      const a = await this.protection.authorizeArr(serviceId, maxAgeMs);
      return a.ok ? undefined : a.reason;
    }
    // A movie only reaches Radarr and a show only Sonarr; an approval without a kind checks both.
    const mediaType =
      params?.mediaType === "movie" || params?.mediaType === "tv" ? params.mediaType : undefined;
    const a = await this.protection.authorizeSeerr(maxAgeMs, mediaType);
    return a.ok ? undefined : a.reason;
  }

  /** Wraps a job's operations so every plan and run passes the check. */
  wrap(inner: JobOperations): JobOperations {
    const refused = async (step: JobStepInput, reason: string): Promise<PlannedStep> => {
      const s = await this.service(step.serviceId);
      return {
        label: ACTIONS[step.kind].describe(s?.name ?? step.serviceId),
        serviceName: s?.name ?? step.serviceId,
        changes: ACTIONS[step.kind].changes,
        policy: "refuse",
        policyReason: reason,
      };
    };
    const wrapped: JobOperations = {
      plan: async (step, requestedBy) => {
        const why = await this.check(step.kind, step.serviceId, step.params, PROTECTION_FRESH_MS);
        if (why) return refused(step, why);
        return inner.plan(step, requestedBy);
      },
      run: async (step: StepRun) => {
        const why = await this.check(
          step.kind,
          step.serviceId,
          step.params,
          PROTECTION_RUN_FRESH_MS,
        );
        if (why) return { ok: false, result: why };
        return inner.run(step);
      },
    };
    if (inner.undo)
      wrapped.undo = async (step: StepRun) => {
        // Undoing a pause resumes: that is a step that starts traffic.
        const s = await this.service(step.serviceId);
        const resumes =
          step.kind === "app-qbt-pause" ||
          (CONTROL_WITH_OPS.has(step.kind) && str(step.params?.op) === "pause");
        if (resumes && s && isTorrentClient(s)) {
          const a = await this.protection.authorizeClient(step.serviceId, PROTECTION_RUN_FRESH_MS);
          if (!a.ok) return { ok: false, result: a.reason };
        }
        return inner.undo!(step);
      };
    return wrapped;
  }
}
