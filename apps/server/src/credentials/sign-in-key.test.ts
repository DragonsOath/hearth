import { describe, expect, it } from "vitest";
import type { Fetch } from "../apps/http";
import type { SocketLike } from "../apps/homeassistant";
import { makeKeyBySignIn } from "./sign-in-key";

type Init = Parameters<Fetch>[1];
type Route = (init: Init, url: URL) => { status?: number; body?: unknown };

/** A stand-in app: "METHOD /path" answers, and every call it got. */
function app(routes: Record<string, Route>) {
  const calls: { key: string; init: Init }[] = [];
  const fetch: Fetch = async (url, init) => {
    const u = new URL(url);
    const key = `${init.method ?? "GET"} ${u.pathname}`;
    calls.push({ key, init });
    const r = routes[key]?.(init, u) ?? { status: 404 };
    const status = r.status ?? 200;
    return { ok: status < 400, status, json: async () => r.body ?? null };
  };
  return { fetch, calls };
}
const json = (init: Init) => JSON.parse(init.body ?? "{}") as Record<string, unknown>;
const form = (init: Init) => Object.fromEntries(new URLSearchParams(init.body ?? ""));
const login = { username: "admin", password: "pw" };
const now = new Date("2026-11-29T10:15:00Z");

describe("sign in once, Hearth makes its own key", () => {
  it("Immich: an all-permissions key, then signs out", async () => {
    const a = app({
      "POST /api/auth/login": (i) =>
        json(i).email === "admin" && json(i).password === "pw"
          ? { body: { accessToken: "sess", isAdmin: true } }
          : { status: 401 },
      "POST /api/api-keys": (i) => {
        expect(i.headers.Authorization).toBe("Bearer sess");
        expect(json(i)).toEqual({ name: "Hearth", permissions: ["all"] });
        return { status: 201, body: { secret: "immich-key" } };
      },
      "POST /api/auth/logout": () => ({ body: {} }),
    });
    expect(await makeKeyBySignIn("immich", a, "http://im:2283/", login)).toBe("immich-key");
    expect(a.calls.at(-1)!.key).toBe("POST /api/auth/logout");
    await expect(
      makeKeyBySignIn("immich", a, "http://im:2283", { username: "admin", password: "no" }),
    ).rejects.toThrow(/turned down that user name or password/);
  });

  it("Immich: a non-administrator is told plainly, and still signed out", async () => {
    const a = app({
      "POST /api/auth/login": () => ({ body: { accessToken: "s", isAdmin: false } }),
      "POST /api/auth/logout": () => ({ body: {} }),
    });
    await expect(makeKeyBySignIn("immich", a, "http://im", login)).rejects.toThrow(
      /isn't an administrator/,
    );
    expect(a.calls.map((c) => c.key)).toEqual(["POST /api/auth/login", "POST /api/auth/logout"]);
  });

  it("Kavita: the key comes with the sign-in", async () => {
    const a = app({
      "POST /api/Account/login": () => ({ body: { apiKey: "kav", roles: ["Admin"] } }),
    });
    expect(await makeKeyBySignIn("kavita", a, "http://k:5000", login)).toBe("kav");
    const b = app({ "POST /api/Account/login": () => ({ body: { apiKey: "k", roles: [] } }) });
    await expect(makeKeyBySignIn("kavita", b, "http://k", login)).rejects.toThrow(
      /isn't an administrator/,
    );
  });

  it("Paperless-ngx: its API token", async () => {
    const a = app({ "POST /api/token/": () => ({ body: { token: "pp" } }) });
    expect(await makeKeyBySignIn("paperless", a, "http://p:8000", login)).toBe("pp");
  });

  it("Gitea: an all-scopes token named for this moment, with basic auth", async () => {
    const a = app({
      "POST /api/v1/users/admin/tokens": (i) => {
        expect(i.headers.Authorization).toBe(`Basic ${Buffer.from("admin:pw").toString("base64")}`);
        expect(json(i)).toEqual({ name: "hearth-202611291015", scopes: ["all"] });
        return { status: 201, body: { sha1: "gt" } };
      },
    });
    expect(await makeKeyBySignIn("gitea", { ...a, now }, "http://g:3000", login)).toBe("gt");
    const otp = app({
      "POST /api/v1/users/admin/tokens": () => ({
        status: 401,
        body: { message: "OTP not provided" },
      }),
    });
    await expect(makeKeyBySignIn("gitea", otp, "http://g", login)).rejects.toThrow(/two-step/);
  });

  it("Mealie: signs in with a form, then makes a long-lived token", async () => {
    const a = app({
      "POST /api/auth/token": (i) => {
        expect(form(i)).toMatchObject({ username: "admin", password: "pw" });
        return { body: { access_token: "jwt" } };
      },
      "GET /api/users/self": () => ({ body: { admin: true } }),
      "POST /api/users/api-tokens": () => ({ status: 201, body: { token: "ml" } }),
    });
    expect(await makeKeyBySignIn("mealie", a, "http://m:9000", login)).toBe("ml");
  });

  it("Portainer: its own account's access token, then signs out", async () => {
    const a = app({
      "POST /api/auth": () => ({ body: { jwt: "j" } }),
      "GET /api/users/me": () => ({ body: { Id: 1, Role: 1 } }),
      "POST /api/users/1/tokens": (i) => {
        expect(json(i).password).toBe("pw");
        return { body: { rawAPIKey: "ptr_x" } };
      },
      "POST /api/auth/logout": () => ({ status: 204 }),
    });
    expect(await makeKeyBySignIn("portainer", a, "http://po:9000", login)).toBe("ptr_x");
    expect(a.calls.at(-1)!.key).toBe("POST /api/auth/logout");
  });

  it("Proxmox: a token with the account's permissions, in the form Hearth reads it with", async () => {
    const a = app({
      "POST /api2/json/access/ticket": (i) => {
        // A bare name is a Linux (PAM) account.
        expect(form(i).username).toBe("admin@pam");
        return {
          body: { data: { ticket: "PVE:t", CSRFPreventionToken: "c", username: "admin@pam" } },
        };
      },
      "POST /api2/json/access/users/admin%40pam/token/hearth-202611291015": (i) => {
        expect(i.headers.CSRFPreventionToken).toBe("c");
        expect(i.headers.Cookie).toBe("PVEAuthCookie=PVE%3At");
        expect(form(i).privsep).toBe("0");
        return {
          body: { data: { "full-tokenid": "admin@pam!hearth-202611291015", value: "uuid" } },
        };
      },
    });
    expect(await makeKeyBySignIn("proxmox", { ...a, now }, "https://px:8006", login)).toBe(
      "admin@pam!hearth-202611291015=uuid",
    );
    const tfa = app({
      "POST /api2/json/access/ticket": () => ({ body: { data: { ticket: "t", NeedTFA: 1 } } }),
    });
    await expect(makeKeyBySignIn("proxmox", tfa, "https://px", login)).rejects.toThrow(/two-step/);
  });

  it("Komga: an API key, and says when Komga is too old for one", async () => {
    const a = app({
      "GET /api/v2/users/me": () => ({ body: { roles: ["ADMIN", "USER"] } }),
      "POST /api/v2/users/me/api-keys": () => ({ body: { key: "kk" } }),
    });
    expect(await makeKeyBySignIn("komga", a, "http://ko:25600", login)).toBe("kk");
    const old = app({ "GET /api/v2/users/me": () => ({ body: { roles: ["ADMIN"] } }) });
    await expect(makeKeyBySignIn("komga", old, "http://ko", login)).rejects.toThrow(/older/);
  });

  it("Audiobookshelf: an API key, or on older servers the account's own token", async () => {
    const a = app({
      "POST /login": () => ({
        body: { user: { id: "u1", type: "root", token: "old", accessToken: "acc" } },
      }),
      "POST /api/api-keys": (i) => {
        expect(i.headers.Authorization).toBe("Bearer acc");
        expect(json(i)).toEqual({ name: "Hearth", userId: "u1", isActive: true });
        return { body: { apiKey: { apiKey: "abs-key" } } };
      },
    });
    expect(await makeKeyBySignIn("audiobookshelf", a, "http://abs", login)).toBe("abs-key");
    const old = app({
      "POST /login": () => ({ body: { user: { id: "u1", type: "admin", token: "old" } } }),
    });
    expect(await makeKeyBySignIn("audiobookshelf", old, "http://abs", login)).toBe("old");
  });

  it("Home Assistant: its login flow, then a long-lived token over its WebSocket", async () => {
    const a = app({
      "POST /auth/login_flow": (i) => {
        expect(json(i)).toEqual({
          client_id: "http://ha:8123/",
          handler: ["homeassistant", null],
          redirect_uri: "http://ha:8123/?auth_callback=1",
        });
        return { body: { flow_id: "f1", type: "form" } };
      },
      "POST /auth/login_flow/f1": (i) =>
        json(i).password === "pw"
          ? { body: { type: "create_entry", result: "code1" } }
          : { body: { type: "form", errors: { base: "invalid_auth" } } },
      "POST /auth/token": (i) => {
        expect(form(i)).toMatchObject({ grant_type: "authorization_code", code: "code1" });
        return { body: { access_token: "acc" } };
      },
    });
    const sent: unknown[] = [];
    const socket = (url: string): SocketLike => {
      expect(url).toBe("ws://ha:8123/api/websocket");
      const on: Record<string, (ev: { data?: unknown }) => void> = {};
      const emit = (m: unknown) => queueMicrotask(() => on.message?.({ data: JSON.stringify(m) }));
      queueMicrotask(() => emit({ type: "auth_required" }));
      return {
        addEventListener: (t, fn) => {
          on[t] = fn;
        },
        close: () => undefined,
        send: (d) => {
          const m = JSON.parse(d) as { type: string; id?: number; access_token?: string };
          sent.push(m);
          if (m.type === "auth")
            emit({ type: m.access_token === "acc" ? "auth_ok" : "auth_invalid" });
          if (m.type === "auth/long_lived_access_token")
            emit({ id: m.id, type: "result", success: true, result: "ha-token" });
        },
      };
    };
    expect(
      await makeKeyBySignIn("homeassistant", { ...a, socket, now }, "http://ha:8123", login),
    ).toBe("ha-token");
    expect(sent.at(-1)).toMatchObject({ client_name: "hearth-202611291015", lifespan: 3650 });
    await expect(
      makeKeyBySignIn("homeassistant", { ...a, socket }, "http://ha:8123", {
        username: "admin",
        password: "no",
      }),
    ).rejects.toThrow(/turned down/);
  });

  it("says when the app can't be reached", async () => {
    const down: Fetch = async () => {
      throw new Error("ECONNREFUSED");
    };
    await expect(makeKeyBySignIn("paperless", { fetch: down }, "http://p", login)).rejects.toThrow(
      /Couldn't reach Paperless-ngx/,
    );
  });
});
