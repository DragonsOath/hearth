import type { FastifyReply, FastifyRequest } from "fastify";

/**
 * Security checklist F4: limits on the routes that start heavy work, per signed-in device (its
 * session, or its access key), so a device left running a loop or a leaked access key can't
 * keep the machine busy. Sign-in has its own throttle (auth/service.ts). The limits are far
 * above anything a person does in the app; reaching one says plainly to wait.
 */

export interface Limit {
  /** Requests allowed in each window. */
  max: number;
  ms: number;
}

const MINUTE = 60_000;

/** Work that scans, runs an AI or a program, imports, backs up or sends: by matched route. */
const HEAVY =
  /^POST \/api\/(discovery\/(scan|scan-remote|find-machines|adopt)|plan\/scan|pcs\/setup-scan|monitor\/run|findings\/refresh|backups\/(run|keys)|blueprint\/(import\/(open|apply)|test-key)|memory\/imports|importer\/(import|setup|retry-failed|retry-review|ytdlp\/update|sources\/:id\/sync)|engine\/(skills\/:id\/run|usage\/refresh)|agent\/providers\/:id\/test|notifications\/channels\/:id\/test|media-announce\/test|briefs\/:id\/send|admin\/capabilities\/detect|services\/web-addresses\/detect|storage\/disks\/refresh|storage-center\/added\/refresh|vault\/hearth-key\/refresh)$/;
/** Searches over everything Hearth keeps. */
const SEARCH =
  /^GET \/api\/(files\/search|memory\/search|agent\/conversations\/search|forge\/request-search|premieres\/videos\/:id\/scan)$/;
/** Reads that reach the drives themselves (Drive Health's SMART): counted as heavy work. */
const DRIVES = /^GET \/api\/storage-center\/(drive-health|smart)$/;

/**
 * Admin rights for Ember: each step that can end in sudo (a passkey request, its check, the
 * password itself) is heavy work, and the reads that look at the admin helper count like searches.
 */
const RIGHTS_STEPS = /^POST \/api\/admin\/rights\/(begin|confirm|apply)$/;
const RIGHTS_READS = /^GET \/api\/admin\/(rights|elevation)$/;

export const LIMITS = {
  heavy: { max: 30, ms: MINUTE },
  search: { max: 60, ms: MINUTE },
  change: { max: 600, ms: MINUTE },
} satisfies Record<string, Limit>;

/** Which limit a request falls under (by the route it matched), or none. */
export function limitFor(
  method: string,
  route: string | undefined,
): keyof typeof LIMITS | undefined {
  if (!route?.startsWith("/api/") || route.startsWith("/api/test/")) return undefined;
  const key = `${method === "HEAD" ? "GET" : method} ${route}`;
  if (HEAVY.test(key) || DRIVES.test(key) || RIGHTS_STEPS.test(key)) return "heavy";
  if (SEARCH.test(key) || RIGHTS_READS.test(key)) return "search";
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") return "change";
  return undefined;
}

export class RateLimiter {
  private readonly seen = new Map<string, { at: number; n: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  /** Counts this request; the seconds to wait when it is over the limit. */
  take(who: string, kind: keyof typeof LIMITS, route: string): number | undefined {
    const limit = LIMITS[kind];
    const key = `${who} ${kind === "change" ? "change" : route}`;
    const t = this.now();
    const s = this.seen.get(key);
    if (!s || t - s.at >= limit.ms) {
      this.seen.set(key, { at: t, n: 1 });
      if (this.seen.size > 20_000)
        for (const [k, v] of this.seen) if (t - v.at >= MINUTE) this.seen.delete(k);
      return undefined;
    }
    if (++s.n <= limit.max) return undefined;
    return Math.max(1, Math.ceil((s.at + limit.ms - t) / 1000));
  }
}

/** The onRequest check, after sign-in has said who is asking. */
export function rateLimitHook(limiter: RateLimiter) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const route = request.routeOptions.url;
    const kind = limitFor(request.method, route);
    if (!kind) return;
    const who =
      (request as { session?: { id?: string } }).session?.id ??
      (request as { key?: { id?: string } | null }).key?.id ??
      `ip ${request.ip}`;
    const wait = limiter.take(who, kind, `${request.method} ${route}`);
    if (wait === undefined) return;
    return reply
      .code(429)
      .header("retry-after", String(wait))
      .send({
        error: "TooManyRequests",
        message:
          kind === "heavy"
            ? `That has been asked for many times in the last minute, so Hearth is letting the work already started finish. Try again in ${wait} seconds.`
            : `Too many requests from this device in the last minute. Try again in ${wait} seconds.`,
      });
  };
}
