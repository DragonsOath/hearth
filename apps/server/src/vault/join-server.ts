import { randomBytes } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import qrcode from "qrcode-generator";
import { vaultDeviceOf, type VaultDevice, type VaultJoinInfo } from "@dragon-control/core";
import { VaultJoinRefused, type SharedVault } from "./service";

/**
 * The invite page, on its own small server. The tunnel reaches this and Immich, never Hearth
 * itself: this server has only the invite routes, so even a mistaken tunnel setting cannot open
 * the rest of Hearth. It listens on loopback only (the tunnel runs on the same machine).
 *
 * GET shows the page and never uses the invite up (messaging apps open links to preview them);
 * only the app's POST accepts it, once.
 */

/** The Android app's address inside a link the page opens once it is installed. */
export const HEARTH_CAMERA_SCHEME = "hearthcamera";
const ANDROID_PACKAGE = "com.dragonsoath.hearthcamera";
/** Immich's iPhone app (Get the photo app). */
const IMMICH_IOS = "https://apps.apple.com/app/immich/id1613945652";

export interface JoinServerOptions {
  /** The outside address invite links use (the tunnel's name), for the QR code and the app. */
  inviteBase: () => Promise<string | undefined>;
  /** Where Hearth Camera downloads from, once it is published. */
  androidApp?: () => Promise<string | undefined>;
  now?: () => number;
}

/** Requests per address in a window: generous for a person, useless for guessing. */
const LIMITS = { GET: 60, POST: 10 } as const;
const WINDOW_MS = 10 * 60_000;

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!,
  );

export function qrSvg(text: string): string {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const m = 4;
  let d = "";
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + m} ${r + m}h1v1h-1z`;
  const span = n + m * 2;
  return `<svg role="img" aria-label="QR code for this invite" viewBox="0 0 ${span} ${span}" width="220" height="220" shape-rendering="crispEdges"><rect width="${span}" height="${span}" fill="#fff"/><path fill="#000" d="${d}"/></svg>`;
}

const DEVICES: { id: VaultDevice; label: string }[] = [
  { id: "android", label: "Android" },
  { id: "iphone", label: "iPhone" },
  { id: "computer", label: "Computer" },
];

export function joinPage(p: {
  info: VaultJoinInfo | undefined;
  device: VaultDevice;
  token: string;
  link?: string;
  androidApp?: string;
  nonce: string;
}): string {
  const { info, device, token, nonce } = p;
  let body: string;
  if (!info) {
    body = `<h1>This link isn't an invite</h1><p>Check you have the whole link, or ask for a new one.</p>`;
  } else if (info.status !== "ready") {
    const why = {
      used: "This invite was already used. If that wasn't you, or you're setting up another phone, ask for a new one.",
      expired: "This invite has expired. Ask for a new one.",
      cancelled: "This invite was cancelled.",
    }[info.status];
    body = `<h1>${esc(info.owner)}'s shared photos</h1><p>${esc(why)}</p>`;
  } else {
    const switcher = `<p class="switch">Not your phone? Switch: ${DEVICES.filter(
      (d) => d.id !== device,
    )
      .map((d) => `<a href="?as=${d.id}" data-device="${d.id}">${d.label}</a>`)
      .join(" · ")}</p>`;
    const head = `<h1>${esc(info.owner)} invited you to ${esc(info.folder)}</h1><p class="lead">Hi ${esc(info.person)}. Photos and videos you put in one folder on your phone are shared with everyone in ${esc(info.folder)}.</p>`;
    let steps: string;
    if (device === "android") {
      const open = `intent://join/${token}#Intent;scheme=${HEARTH_CAMERA_SCHEME};package=${ANDROID_PACKAGE};end`;
      steps = `<ol class="steps">
<li><h2>Get the Hearth Camera app</h2>${
        p.androidApp
          ? `<a class="button" href="${esc(p.androidApp)}" data-testid="join-get-app">Get the Hearth Camera app</a>`
          : `<p class="soon" data-testid="join-app-soon">The Hearth Camera app is almost ready. Keep this link: it works for 7 days.</p>`
      }</li>
<li><h2>Allow it to install</h2><p>If your phone asks, turn on <b>Allow from this source</b> for your browser, then tap <b>Install</b>.</p></li>
<li><h2>Open it from here</h2><a class="button" href="${esc(open)}" data-testid="join-open-app">Open Hearth Camera</a><p>Your invite goes straight into the app. There's nothing to type.</p></li>
</ol>`;
    } else if (device === "iphone") {
      steps = `<ol class="steps">
<li><h2>Set up sharing</h2><p class="soon" data-testid="join-shortcut-soon">The iPhone shortcut is almost ready. Keep this link: it works for 7 days.</p></li>
<li><h2>Get the photo app</h2><a class="button" href="${IMMICH_IOS}" data-testid="join-get-immich">Get the photo app</a><p>It's called Immich. It only backs up the Hearth Shared album, nothing else on your phone.</p></li>
</ol>`;
    } else {
      steps = p.link
        ? `<div class="qr" data-testid="join-qr">${qrSvg(p.link)}<p><b>Scan this with your phone.</b> Joining happens on the phone you take photos with.</p></div>`
        : `<p>Open this link on the phone you take photos with.</p>`;
    }
    body = `${head}${steps}${switcher}`;
  }
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${info ? `${esc(info.owner)}'s shared photos` : "Invite"}</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;--bg:#16110e;--card:#211a15;--ink:#f3ebe3;--soft:#c3b5a8;--accent:#e8843c}
@media (prefers-color-scheme:light){:root{--bg:#f6f1ec;--card:#fff;--ink:#231a13;--soft:#6c5d50}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:34rem;margin:0 auto;padding:2.5rem 1.25rem 3rem}h1{font-size:1.6rem;line-height:1.25;margin:0 0 .75rem}
h2{font-size:1.05rem;margin:0 0 .4rem}.lead,p{color:var(--soft)}b{color:var(--ink)}
.steps{list-style:none;padding:0;margin:1.75rem 0;counter-reset:s}.steps li{background:var(--card);border-radius:14px;padding:1rem 1.1rem 1rem 3.4rem;margin:0 0 .8rem;position:relative;counter-increment:s}
.steps li::before{content:counter(s);position:absolute;left:1.1rem;top:1rem;width:1.6rem;height:1.6rem;border-radius:50%;background:var(--accent);color:#1b120b;font-weight:700;display:grid;place-items:center;font-size:.9rem}
.button{display:inline-block;background:var(--accent);color:#1b120b;font-weight:600;text-decoration:none;padding:.7rem 1.1rem;border-radius:10px;margin:.25rem 0}
.soon{font-style:italic}.qr{background:var(--card);border-radius:14px;padding:1.25rem;text-align:center;margin:1.5rem 0}.qr svg{border-radius:8px;max-width:100%;height:auto}
.switch{font-size:.9rem;margin-top:1.5rem}.switch a{color:var(--accent)}footer{color:var(--soft);font-size:.8rem;margin-top:2.5rem}
</style></head><body><main data-device="${device}">${body}<footer>Shared through Hearth, on ${info ? `${esc(info.owner)}'s` : "a"} own computer at home.</footer></main></body></html>`;
}

/** The address a request came from: Cloudflare's header when it came through the tunnel. */
function clientOf(request: FastifyRequest): string {
  const cf = request.headers["cf-connecting-ip"];
  return (Array.isArray(cf) ? cf[0] : cf) ?? request.ip;
}

export function buildJoinServer(vault: SharedVault, opts: JoinServerOptions): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 1024, trustProxy: false });
  const now = opts.now ?? Date.now;
  const seen = new Map<string, { at: number; n: number }>();

  const limit = (request: FastifyRequest, reply: FastifyReply) => {
    const kind = request.method === "POST" ? "POST" : "GET";
    const key = `${kind} ${clientOf(request)}`;
    const t = now();
    const s = seen.get(key);
    if (!s || t - s.at > WINDOW_MS) seen.set(key, { at: t, n: 1 });
    else if (++s.n > LIMITS[kind]) {
      void reply
        .code(429)
        .header("retry-after", "600")
        .send({ message: "Too many tries. Wait a few minutes." });
      return false;
    }
    if (seen.size > 10_000) for (const [k, v] of seen) if (t - v.at > WINDOW_MS) seen.delete(k);
    return true;
  };

  app.addHook("onSend", async (_request, reply, payload) => {
    // The token is in the address: it never goes to another site, a cache or a search engine.
    reply.header("referrer-policy", "no-referrer");
    reply.header("cache-control", "no-store");
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-robots-tag", "noindex, nofollow");
    reply.header("x-frame-options", "DENY");
    if (!reply.getHeader("content-security-policy"))
      reply.header(
        "content-security-policy",
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
    return payload;
  });

  app.get<{ Params: { token: string }; Querystring: { as?: string } }>(
    "/join/:token",
    async (request, reply) => {
      if (!limit(request, reply)) return reply;
      const { token } = request.params;
      const info = await vault.joinInfo(token);
      const as = request.query.as;
      const device: VaultDevice =
        as === "android" || as === "iphone" || as === "computer"
          ? as
          : vaultDeviceOf(request.headers["user-agent"]);
      const base = await opts.inviteBase();
      const nonce = randomBytes(16).toString("base64");
      const html = joinPage({
        info,
        device,
        token,
        nonce,
        ...(base ? { link: `${base.replace(/\/+$/, "")}/join/${token}` } : {}),
        ...((await opts.androidApp?.()) ? { androidApp: (await opts.androidApp!())! } : {}),
      });
      return reply
        .code(info ? 200 : 404)
        .header(
          "content-security-policy",
          `default-src 'none'; style-src 'nonce-${nonce}'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
        )
        .type("text/html; charset=utf-8")
        .send(html);
    },
  );

  // The app accepts the invite: the person's Immich account and their app's key, once.
  app.post<{ Params: { token: string } }>("/join/:token/accept", async (request, reply) => {
    if (!limit(request, reply)) return reply;
    try {
      return await vault.redeem(request.params.token);
    } catch (error) {
      // Only Hearth's own refusals are shown as written; Immich's and the vault's words stay in
      // Hearth's log, never on the internet.
      if (error instanceof VaultJoinRefused)
        return reply.code(error.statusCode).send({ message: error.message });
      request.server.log.warn({ err: error }, "Shared Vault join failed");
      return reply
        .code(502)
        .send({ message: "Joining didn't work just now. Try again in a minute." });
    }
  });

  // Everything else: nothing here.
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).type("text/plain; charset=utf-8").send("Not found"),
  );
  return app;
}
