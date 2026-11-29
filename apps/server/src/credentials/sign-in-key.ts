import type { SignInKeyApp } from "@dragon-control/core";
import type { Fetch } from "../apps/http";
import type { SocketFactory, SocketLike } from "../apps/homeassistant";
import { makeMediaKey, MediaSignInError } from "./media-key";

/**
 * Sign in once, and Hearth makes its own key (11-29). For each app below, Hearth signs in with
 * the login you type, asks the app for a key or token of its own, signs that session out where
 * the app has a sign-out, and returns only the key. The login is never stored. Each recipe follows
 * the app's own source (checked 11-29):
 * - Immich: POST /api/auth/login {email,password} -> accessToken; POST /api/api-keys
 *   {name, permissions:["all"]} -> secret (server/src/controllers/api-key.controller.ts).
 * - Kavita: POST /api/Account/login {username,password} -> apiKey (AccountController.cs).
 * - Paperless-ngx: POST /api/token/ {username,password} -> token (src/paperless/urls.py).
 * - Gitea: POST /api/v1/users/{user}/tokens with basic auth, {name, scopes:["all"]} -> sha1.
 * - Mealie: POST /api/auth/token (form) -> access_token; POST /api/users/api-tokens {name} -> token.
 * - Portainer: POST /api/auth -> jwt; GET /api/users/me; POST /api/users/{id}/tokens
 *   {description,password} -> rawAPIKey (api/http/handler/users).
 * - Proxmox VE: POST /api2/json/access/ticket -> ticket + CSRF; POST
 *   /api2/json/access/users/{user}/token/{id} privsep=0 -> full-tokenid + value (API2/User.pm).
 * - Komga: POST /api/v2/users/me/api-keys {comment} with basic auth -> key (UserController.kt).
 * - Audiobookshelf: POST /login -> user; POST /api/api-keys {name,userId,isActive} -> apiKey.apiKey
 *   (2.26+, ApiKeyController.js); older servers: the user's own token.
 * - Home Assistant: its login flow (auth/login_flow) -> code -> /auth/token, then the WebSocket
 *   command auth/long_lived_access_token.
 * - Jellyfin and Emby: media-key.ts.
 */

export const SignInError = MediaSignInError;

const NAME: Record<SignInKeyApp, string> = {
  jellyfin: "Jellyfin",
  emby: "Emby",
  immich: "Immich",
  kavita: "Kavita",
  paperless: "Paperless-ngx",
  gitea: "Gitea",
  mealie: "Mealie",
  portainer: "Portainer",
  proxmox: "Proxmox",
  komga: "Komga",
  audiobookshelf: "Audiobookshelf",
  homeassistant: "Home Assistant",
};

/** A name each app accepts for a new key, different each time (some refuse a repeated name). */
const stamp = (now = new Date()) =>
  `hearth-${now.toISOString().slice(0, 16).replace(/[-:T]/g, "")}`;

interface Answer {
  ok: boolean;
  status: number;
  body: unknown;
}

export interface SignInDeps {
  fetch: Fetch;
  socket?: SocketFactory;
  now?: Date;
}

export async function makeKeyBySignIn(
  app: SignInKeyApp,
  deps: SignInDeps,
  base: string,
  login: { username: string; password: string },
): Promise<string> {
  if (app === "jellyfin" || app === "emby") return makeMediaKey(deps.fetch, app, base, login);
  const name = NAME[app];
  const root = base.replace(/\/+$/, "");
  const fail = (why: string): never => {
    throw new SignInError(why);
  };
  const send = async (
    path: string,
    o: {
      method?: string;
      headers?: Record<string, string>;
      json?: unknown;
      form?: Record<string, string>;
    } = {},
  ): Promise<Answer> => {
    let res: Awaited<ReturnType<Fetch>>;
    try {
      res = await deps.fetch(`${root}${path}`, {
        method: o.method ?? (o.json !== undefined || o.form ? "POST" : "GET"),
        headers: {
          Accept: "application/json",
          ...(o.json !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(o.form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
          ...o.headers,
        },
        ...(o.json !== undefined ? { body: JSON.stringify(o.json) } : {}),
        ...(o.form ? { body: new URLSearchParams(o.form).toString() } : {}),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return fail(`Couldn't reach ${name} at ${root}. Is it running?`);
    }
    const body = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body };
  };
  /** The sign-in itself: a refused login says so, anything else says what the app answered. */
  const signedIn = (a: Answer, what = "the sign-in"): Answer => {
    if (a.status === 401 || a.status === 403)
      fail(`${name} turned down that user name or password.`);
    if (!a.ok) fail(`${name} answered ${a.status} to ${what}.`);
    return a;
  };
  const step = (a: Answer, what: string): Answer => {
    if (a.status === 401 || a.status === 403)
      fail(`${name} wouldn't let that account ${what}. Sign in with an administrator account.`);
    if (!a.ok) fail(`${name} answered ${a.status} when Hearth tried to ${what}.`);
    return a;
  };
  const got = (v: unknown): string | undefined =>
    typeof v === "string" && v.length > 0 ? v : undefined;
  const notAdmin = () =>
    fail(
      `That account isn't an administrator in ${name}. Only an administrator can make the key Hearth needs, so sign in with one.`,
    );
  const basic = `Basic ${Buffer.from(`${login.username}:${login.password}`).toString("base64")}`;
  const keyName = stamp(deps.now);

  switch (app) {
    case "immich": {
      const s = signedIn(
        await send("/api/auth/login", {
          json: { email: login.username, password: login.password },
        }),
      ).body as { accessToken?: string; isAdmin?: boolean };
      const token =
        got(s?.accessToken) ?? fail(`${name} accepted the sign-in but gave no session.`);
      const bearer = { Authorization: `Bearer ${token}` };
      try {
        if (s.isAdmin === false) notAdmin();
        const made = step(
          await send("/api/api-keys", {
            headers: bearer,
            json: { name: "Hearth", permissions: ["all"] },
          }),
          "make an API key",
        ).body as { secret?: string };
        return got(made?.secret) ?? fail(`${name} made no API key for Hearth.`);
      } finally {
        await send("/api/auth/logout", { method: "POST", headers: bearer }).catch(() => undefined);
      }
    }
    case "kavita": {
      const s = signedIn(
        await send("/api/Account/login", {
          json: { username: login.username, password: login.password },
        }),
      ).body as { apiKey?: string; roles?: string[] };
      if (Array.isArray(s?.roles) && !s.roles.includes("Admin")) notAdmin();
      return got(s?.apiKey) ?? fail(`${name} signed in but gave no API key.`);
    }
    case "paperless": {
      const s = signedIn(
        await send("/api/token/", {
          json: { username: login.username, password: login.password },
        }),
      ).body as { token?: string };
      return got(s?.token) ?? fail(`${name} signed in but gave no API token.`);
    }
    case "gitea": {
      const a = await send(`/api/v1/users/${encodeURIComponent(login.username)}/tokens`, {
        headers: { Authorization: basic },
        json: { name: keyName, scopes: ["all"] },
      });
      if (a.status === 401 && /otp/i.test(JSON.stringify(a.body)))
        fail(`${name} asks for a two-step login code for that account, so paste a token instead.`);
      const made = signedIn(a, "making the token").body as { sha1?: string };
      return got(made?.sha1) ?? fail(`${name} made no token for Hearth.`);
    }
    case "mealie": {
      const s = signedIn(
        await send("/api/auth/token", {
          form: { username: login.username, password: login.password },
        }),
      ).body as { access_token?: string };
      const token =
        got(s?.access_token) ?? fail(`${name} accepted the sign-in but gave no session.`);
      const bearer = { Authorization: `Bearer ${token}` };
      const me = (await send("/api/users/self", { headers: bearer })).body as {
        admin?: boolean;
      } | null;
      if (me?.admin === false) notAdmin();
      const made = step(
        await send("/api/users/api-tokens", { headers: bearer, json: { name: keyName } }),
        "make an API token",
      ).body as { token?: string };
      return got(made?.token) ?? fail(`${name} made no API token for Hearth.`);
    }
    case "portainer": {
      const s = signedIn(
        await send("/api/auth", {
          json: { username: login.username, password: login.password },
        }),
      ).body as { jwt?: string };
      const jwt = got(s?.jwt) ?? fail(`${name} accepted the sign-in but gave no session.`);
      const bearer = { Authorization: `Bearer ${jwt}` };
      try {
        const me = step(await send("/api/users/me", { headers: bearer }), "read its own account")
          .body as { Id?: number; Role?: number };
        // Portainer's roles: 1 administrator, 2 standard user.
        if (me?.Role !== undefined && me.Role !== 1) notAdmin();
        if (me?.Id === undefined) fail(`${name} didn't say which account signed in.`);
        const made = step(
          await send(`/api/users/${me.Id}/tokens`, {
            headers: bearer,
            json: { description: keyName, password: login.password },
          }),
          "make an access token",
        ).body as { rawAPIKey?: string };
        return got(made?.rawAPIKey) ?? fail(`${name} made no access token for Hearth.`);
      } finally {
        await send("/api/auth/logout", { method: "POST", headers: bearer }).catch(() => undefined);
      }
    }
    case "proxmox": {
      // Proxmox names users with their realm; a bare name is a Linux (PAM) account.
      const user = login.username.includes("@") ? login.username : `${login.username}@pam`;
      const t = signedIn(
        await send("/api2/json/access/ticket", {
          form: { username: user, password: login.password },
        }),
      ).body as {
        data?: {
          ticket?: string;
          CSRFPreventionToken?: string;
          username?: string;
          NeedTFA?: number;
        };
      } | null;
      if (t?.data?.NeedTFA)
        fail(`${name} asks for a two-step login code for that account, so paste a token instead.`);
      const ticket =
        got(t?.data?.ticket) ?? fail(`${name} turned down that user name or password.`);
      const who = t?.data?.username ?? user;
      const made = step(
        await send(
          `/api2/json/access/users/${encodeURIComponent(who)}/token/${encodeURIComponent(keyName)}`,
          {
            headers: {
              Cookie: `PVEAuthCookie=${encodeURIComponent(ticket)}`,
              CSRFPreventionToken: t?.data?.CSRFPreventionToken ?? "",
            },
            // privsep=0: the token has the account's own permissions, as its owner does.
            form: { privsep: "0", comment: "Hearth" },
          },
        ),
        "make an API token",
      ).body as { data?: { value?: string; "full-tokenid"?: string } } | null;
      const value = got(made?.data?.value);
      const id = got(made?.data?.["full-tokenid"]);
      if (!value || !id) fail(`${name} made no API token for Hearth.`);
      return `${id}=${value}`;
    }
    case "komga": {
      const auth = { Authorization: basic };
      const me = signedIn(await send("/api/v2/users/me", { headers: auth })).body as {
        roles?: string[];
      } | null;
      if (Array.isArray(me?.roles) && !me.roles.includes("ADMIN")) notAdmin();
      const a = await send("/api/v2/users/me/api-keys", {
        headers: auth,
        json: { comment: keyName },
      });
      if (a.status === 404)
        fail(`This ${name} is older than its API keys. Update it, or paste a key.`);
      const made = step(a, "make an API key").body as { key?: string };
      return got(made?.key) ?? fail(`${name} made no API key for Hearth.`);
    }
    case "audiobookshelf": {
      const s = signedIn(
        await send("/login", {
          headers: { "x-return-tokens": "true" },
          json: { username: login.username, password: login.password },
        }),
      ).body as {
        user?: { id?: string; type?: string; token?: string; accessToken?: string };
      } | null;
      const u = s?.user;
      if (u?.type && !["admin", "root"].includes(u.type)) notAdmin();
      const session = got(u?.accessToken) ?? got(u?.token);
      if (!session || !u?.id) return fail(`${name} accepted the sign-in but gave no session.`);
      const a = await send("/api/api-keys", {
        headers: { Authorization: `Bearer ${session}` },
        json: { name: "Hearth", userId: u.id, isActive: true },
      });
      // Before API keys (2.26), every account had one lasting token: that is the key.
      if (a.status === 404) return got(u.token) ?? fail(`${name} gave no token for Hearth.`);
      const made = step(a, "make an API key").body as { apiKey?: { apiKey?: string } };
      return got(made?.apiKey?.apiKey) ?? fail(`${name} made no API key for Hearth.`);
    }
    case "homeassistant": {
      // Home Assistant's own login, as its app does it: the client is Hearth's address for it.
      const client = `${root}/`;
      const flow = step(
        await send("/auth/login_flow", {
          json: {
            client_id: client,
            handler: ["homeassistant", null],
            redirect_uri: `${root}/?auth_callback=1`,
          },
        }),
        "start signing in",
      ).body as { flow_id?: string } | null;
      const id = got(flow?.flow_id) ?? fail(`${name} didn't start a sign-in.`);
      const r = (
        await send(`/auth/login_flow/${encodeURIComponent(id)}`, {
          json: { username: login.username, password: login.password, client_id: client },
        })
      ).body as { type?: string; result?: string; step_id?: string; errors?: { base?: string } };
      if (r?.type !== "create_entry") {
        if (r?.step_id === "mfa")
          fail(
            `${name} asks for a two-step login code for that account, so paste a token instead.`,
          );
        fail(`${name} turned down that user name or password.`);
      }
      const tok = signedIn(
        await send("/auth/token", {
          form: { grant_type: "authorization_code", code: r.result ?? "", client_id: client },
        }),
      ).body as { access_token?: string } | null;
      const access = got(tok?.access_token) ?? fail(`${name} gave no session.`);
      return haLongLivedToken(root, access, keyName, deps.socket);
    }
  }
}

const defaultSocket: SocketFactory = (url) =>
  new (globalThis as unknown as { WebSocket: new (u: string) => SocketLike }).WebSocket(url);

/** Home Assistant makes long-lived tokens only over its WebSocket. */
function haLongLivedToken(
  root: string,
  access: string,
  clientName: string,
  socket: SocketFactory = defaultSocket,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let ws: SocketLike;
    try {
      ws = socket(`${root.replace(/^http/, "ws")}/api/websocket`);
    } catch {
      reject(new SignInError("Home Assistant's live connection could not open."));
      return;
    }
    const timer = setTimeout(() => {
      ws.close();
      reject(new SignInError("Home Assistant didn't answer in time."));
    }, 15_000);
    const end = (fn: () => void) => {
      clearTimeout(timer);
      ws.close();
      fn();
    };
    ws.addEventListener("error", () =>
      end(() => reject(new SignInError("Home Assistant's live connection failed."))),
    );
    ws.addEventListener("message", (ev) => {
      let m: { type?: string; id?: number; success?: boolean; result?: unknown };
      try {
        m = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (m.type === "auth_required")
        ws.send(JSON.stringify({ type: "auth", access_token: access }));
      else if (m.type === "auth_invalid")
        end(() => reject(new SignInError("Home Assistant didn't accept the sign-in.")));
      else if (m.type === "auth_ok")
        ws.send(
          JSON.stringify({
            id: 1,
            type: "auth/long_lived_access_token",
            client_name: clientName,
            lifespan: 3650,
          }),
        );
      else if (m.type === "result" && m.id === 1)
        end(() =>
          m.success && typeof m.result === "string"
            ? resolve(m.result)
            : reject(new SignInError("Home Assistant made no access token for Hearth.")),
        );
    });
  });
}
