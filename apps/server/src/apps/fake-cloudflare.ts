import type { Fetch } from "./http";

/**
 * A stand-in for Cloudflare's API (api.cloudflare.com, only with DC_FAKE_APPS=1, never in a real
 * install), with the routes, fields and envelopes of Cloudflare's v4 API: a token starting "e2e-"
 * sent as Bearer, one domain (example.com) in one account, an existing tunnel for another
 * computer, and addresses the owner already uses (www, and taken.example.com pointing elsewhere).
 * A tunnel's token is e2e-TUNNEL-SECRET-<id>: it may never reach a plan, a log or the panel.
 */

export interface FakeCloudflare {
  fetch: Fetch;
  reset(): void;
  /** Pretend the tunnel's connector started (a running cloudflared). */
  connect(tunnelId: string): void;
  tunnels(): { id: string; name: string; deleted: boolean; ingress: unknown[] }[];
  records(): { id: string; name: string; type: string; content: string }[];
}

const ACCOUNT = "acc0000000000000000000000000001";
const ZONE = "zone000000000000000000000000001";
export const FAKE_CF_ZONE = "example.com";

interface Tunnel {
  id: string;
  name: string;
  status: string;
  created_at: string;
  deleted_at: string | null;
  connections: { id: string }[];
  ingress: { hostname?: string; service: string }[];
}
interface Rec {
  id: string;
  type: string;
  name: string;
  content: string;
  proxied: boolean;
  comment?: string;
}

export function fakeCloudflare(): FakeCloudflare {
  let tunnels: Tunnel[] = [];
  let records: Rec[] = [];
  let seq = 0;
  const id = (prefix: string) =>
    `${prefix}${String(++seq).padStart(4, "0")}-0000-4000-8000-000000000000`.slice(0, 36);
  const reset = () => {
    seq = 0;
    tunnels = [
      {
        id: "11111111-aaaa-4000-8000-000000000001",
        name: "home-pc",
        status: "healthy",
        created_at: "2026-06-01T10:00:00Z",
        deleted_at: null,
        connections: [{ id: "c1" }, { id: "c2" }],
        ingress: [
          { hostname: "pc.example.com", service: "ssh://localhost:22" },
          { service: "http_status:404" },
        ],
      },
    ];
    records = [
      { id: "rec-www", type: "A", name: "www.example.com", content: "203.0.113.7", proxied: true },
      {
        id: "rec-taken",
        type: "CNAME",
        name: "taken.example.com",
        content: "somewhere.example.net",
        proxied: true,
      },
    ];
  };
  reset();
  const ok = (result: unknown, status = 200) => ({
    ok: true,
    status,
    json: async () => ({ success: true, errors: [], result }),
    text: async () => JSON.stringify({ success: true, errors: [], result }),
  });
  const fail = (status: number, message: string, code = 1000) => ({
    ok: false,
    status,
    json: async () => ({ success: false, errors: [{ code, message }], result: null }),
    text: async () => JSON.stringify({ success: false, errors: [{ code, message }], result: null }),
  });

  const fetch: Fetch = async (url, init) => {
    const u = new URL(url);
    const p = u.pathname.replace(/^\/client\/v4/, "");
    const method = init.method ?? "GET";
    const auth = (init.headers ?? {})["Authorization"] ?? "";
    if (!/^Bearer e2e-/.test(auth)) return fail(401, "Invalid API Token", 1000) as never;
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

    if (p === "/user/tokens/verify") return ok({ id: "tok", status: "active" }) as never;
    if (p === "/zones" && method === "GET")
      return ok([
        { id: ZONE, name: FAKE_CF_ZONE, status: "active", account: { id: ACCOUNT, name: "Alex" } },
      ]) as never;

    const acc = new RegExp(
      `^/accounts/${ACCOUNT}/cfd_tunnel(?:/([^/]+))?(?:/(configurations|token|connections))?$`,
    ).exec(p);
    if (acc) {
      const [, tid, sub] = acc;
      const live = tunnels.filter((t) => !t.deleted_at);
      if (!tid && method === "GET") {
        const name = u.searchParams.get("name");
        return ok(live.filter((t) => !name || t.name === name)) as never;
      }
      if (!tid && method === "POST") {
        if (live.some((t) => t.name === body.name))
          return fail(409, "Tunnel with this name already exists", 1013) as never;
        const t: Tunnel = {
          id: id("22222222"),
          name: String(body.name),
          status: "inactive",
          created_at: new Date().toISOString(),
          deleted_at: null,
          connections: [],
          ingress: [],
        };
        tunnels.push(t);
        return ok({ id: t.id, name: t.name, status: t.status }) as never;
      }
      const t = live.find((x) => x.id === tid);
      if (!t) return fail(404, "Tunnel not found", 1003) as never;
      if (sub === "configurations" && method === "GET")
        return ok({ tunnel_id: t.id, config: { ingress: t.ingress } }) as never;
      if (sub === "configurations" && method === "PUT") {
        const ingress = ((body.config as { ingress?: Tunnel["ingress"] })?.ingress ??
          []) as Tunnel["ingress"];
        if (!ingress.length || ingress.at(-1)?.hostname)
          return fail(400, "The last ingress rule must match all addresses", 1055) as never;
        t.ingress = ingress;
        return ok({ tunnel_id: t.id, config: { ingress } }) as never;
      }
      if (sub === "token" && method === "GET") return ok(`e2e-TUNNEL-SECRET-${t.id}`) as never;
      if (sub === "connections" && method === "DELETE") {
        t.connections = [];
        t.status = "down";
        return ok(null) as never;
      }
      if (!sub && method === "DELETE") {
        if (t.connections.length)
          return fail(400, "Cannot delete a tunnel with active connections", 1022) as never;
        t.deleted_at = new Date().toISOString();
        return ok(t) as never;
      }
      if (!sub && method === "GET") return ok(t) as never;
    }

    const dns = new RegExp(`^/zones/${ZONE}/dns_records(?:/([^/]+))?$`).exec(p);
    if (dns) {
      const rid = dns[1];
      if (!rid && method === "GET") {
        const name = u.searchParams.get("name");
        return ok(records.filter((r) => !name || r.name === name)) as never;
      }
      if (!rid && method === "POST") {
        if (
          records.some((r) => r.name === body.name && (r.type === "CNAME" || body.type === "CNAME"))
        )
          return fail(400, "A CNAME record with that host already exists", 81053) as never;
        const r: Rec = {
          id: id("rec"),
          type: String(body.type),
          name: String(body.name),
          content: String(body.content),
          proxied: Boolean(body.proxied),
          ...(body.comment ? { comment: String(body.comment) } : {}),
        };
        records.push(r);
        return ok(r) as never;
      }
      const r = records.find((x) => x.id === rid);
      if (!r) return fail(404, "Record not found", 81044) as never;
      if (method === "GET") return ok(r) as never;
      if (method === "DELETE") {
        records = records.filter((x) => x.id !== rid);
        return ok({ id: rid }) as never;
      }
    }
    return fail(404, "No route for that URI", 7000) as never;
  };

  return {
    fetch,
    reset,
    connect: (tunnelId) => {
      const t = tunnels.find((x) => x.id === tunnelId && !x.deleted_at);
      if (t) {
        t.connections = [{ id: "c1" }, { id: "c2" }, { id: "c3" }, { id: "c4" }];
        t.status = "healthy";
      }
    },
    tunnels: () =>
      tunnels.map((t) => ({
        id: t.id,
        name: t.name,
        deleted: Boolean(t.deleted_at),
        ingress: t.ingress,
      })),
    records: () =>
      records.map((r) => ({ id: r.id, name: r.name, type: r.type, content: r.content })),
  };
}
