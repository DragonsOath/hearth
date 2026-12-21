import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";

/**
 * Security checklist F5: a strict Content Security Policy for Hearth's own pages, with a fresh
 * nonce per response and no 'unsafe-inline' (docs/design/STRICT_CSP.md). Step one sends it as
 * Content-Security-Policy-Report-Only: browsers report what it would block and block nothing, so
 * one release shows what still needs moving before it is enforced together with the Premium update.
 */

const nonces = new WeakMap<FastifyRequest, string>();

/** This response's nonce: 16 random bytes, made once per request. */
export function cspNonce(request: FastifyRequest): string {
  let n = nonces.get(request);
  if (!n) {
    n = randomBytes(16).toString("base64");
    nonces.set(request, n);
  }
  return n;
}

/** The policy from STRICT_CSP.md, with this response's nonce. */
export function strictCsp(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'`,
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'none'",
    "img-src 'self' data: blob: http: https:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "frame-src 'self' http: https: https://www.youtube-nocookie.com https://www.youtube.com",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "report-uri /api/csp-report",
  ].join("; ");
}

export interface CspReport {
  directive: string;
  /** Where the blocked thing came from: "inline", "eval", "blob", "data", or an origin. Never a path or query. */
  blocked: string;
  /** The Hearth page it happened on (its path only). */
  page: string;
  count: number;
  lastAt: string;
}

/** What browsers reported, grouped (the owner reviews it before the policy is enforced). */
export class CspReports {
  private readonly byKey = new Map<string, CspReport>();

  add(raw: unknown, now = new Date()): void {
    const r = (raw as { "csp-report"?: Record<string, unknown> })?.["csp-report"];
    if (!r) return;
    const directive = String(r["effective-directive"] ?? r["violated-directive"] ?? "?").slice(
      0,
      60,
    );
    const blockedRaw = String(r["blocked-uri"] ?? "");
    const blocked = (() => {
      if (!/^https?:/.test(blockedRaw)) return blockedRaw.split(":")[0]!.slice(0, 20) || "inline";
      try {
        return new URL(blockedRaw).origin;
      } catch {
        return "unreadable";
      }
    })();
    const page = (() => {
      try {
        return new URL(String(r["document-uri"] ?? "")).pathname.slice(0, 120);
      } catch {
        return "?";
      }
    })();
    const key = `${directive}|${blocked}|${page}`;
    const had = this.byKey.get(key);
    if (had) {
      had.count++;
      had.lastAt = now.toISOString();
      return;
    }
    if (this.byKey.size >= 200) return; // a flood can't grow memory
    this.byKey.set(key, { directive, blocked, page, count: 1, lastAt: now.toISOString() });
  }

  list(): CspReport[] {
    return [...this.byKey.values()].sort((a, b) => b.count - a.count);
  }
}

/**
 * Browsers post reports without a session (they can't add one), so the route is public, small
 * (16 KB), limited per address, and keeps only the grouped facts above. The owner reads them.
 */
export function registerCspReports(app: FastifyInstance, reports: CspReports): void {
  app.addContentTypeParser(
    ["application/csp-report", "application/reports+json"],
    { parseAs: "string", bodyLimit: 16 * 1024 },
    (_req, body, done) => {
      try {
        done(null, JSON.parse(String(body)));
      } catch {
        done(null, {});
      }
    },
  );
  const seen = new Map<string, { at: number; n: number }>();
  app.post("/api/csp-report", { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const who = request.ip;
    const now = Date.now();
    const s = seen.get(who);
    if (s && now - s.at < 60_000 && s.n >= 60) return reply.code(204).send();
    seen.set(who, s && now - s.at < 60_000 ? { at: s.at, n: s.n + 1 } : { at: now, n: 1 });
    if (seen.size > 1000) seen.clear();
    reports.add(request.body);
    return reply.code(204).send();
  });
  app.get("/api/security/csp-reports", async (request) => {
    if (!request.session) throw new Error("Sign in to do this.");
    return { mode: "report-only", reports: reports.list() };
  });
}
