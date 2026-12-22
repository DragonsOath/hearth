import { randomBytes } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import qrcode from "qrcode-generator";
import {
  VAULT_IPHONE_ALBUM,
  vaultDeviceOf,
  type VaultDevice,
  type VaultIphoneJoined,
  type VaultJoinInfo,
} from "@dragon-control/core";
import { isIP } from "node:net";
import { hostName, trustedHost } from "../auth/network";
import { VaultJoinRefused, type SharedVault } from "./service";

/**
 * The invite page, on its own small server. The tunnel reaches this and Immich, never Hearth
 * itself: this server has only the invite routes, so even a mistaken tunnel setting cannot open
 * the rest of Hearth. It listens on loopback only (the tunnel runs on the same machine).
 *
 * GET shows the page and never uses the invite up (messaging apps open links to preview them);
 * only the app's POST accepts it, once. Hearth Camera's folder routes (/vault/folders) answer only
 * to the app key it got then.
 */

/** The Android app's address inside a link the page opens once it is installed. */
export const HEARTH_CAMERA_SCHEME = "hearthcamera";
const ANDROID_PACKAGE = "com.dragonsoath.hearthcamera";
/**
 * The iPhone shortcut's iCloud link (Set up sharing), published from Dragon's Oath's own Apple ID
 * (docs/SHARED_VAULT_IPHONE.md). Until there is one, the page says how to make the album in
 * Photos by hand, which is all the shortcut does besides opening the camera.
 */
export const HEARTH_IPHONE_SHORTCUT: string | undefined = undefined;
/** Immich's iPhone app (Get the photo app). */
const IMMICH_IOS = "https://apps.apple.com/app/immich/id1613945652";

export interface JoinServerOptions {
  /** The outside address invite links use (the tunnel's name), for the QR code and the app. */
  inviteBase: () => Promise<string | undefined>;
  /**
   * The names this page answers at besides addresses and the machine's own names: the invite
   * address the owner set up (from Hearth's own tunnel settings, never from a request), against
   * DNS rebinding. Nothing is ever learned from a request here.
   */
  hosts: () => Promise<readonly string[]>;
  /** Where Hearth Camera downloads from, once it is published. */
  androidApp?: () => Promise<string | undefined>;
  /** The iPhone shortcut's iCloud link (Dragon's Oath publishes it), once there is one. */
  iphoneShortcut?: () => Promise<string | undefined>;
  /** Hearth's log, for what went wrong (never the address: it carries the token). */
  warn?: (err: unknown, what: string) => void;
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

/** Hearth's mark on the page: a flame in a photo frame (a shared photo, kept at home). */
const MARK = `<svg viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="hv-ember" x1="10" y1="56" x2="54" y2="8" gradientUnits="userSpaceOnUse"><stop stop-color="#d9622b"/><stop offset=".55" stop-color="#f08a3c"/><stop offset="1" stop-color="#ffc56b"/></linearGradient></defs><rect x="7" y="11" width="50" height="42" rx="11" fill="none" stroke="url(#hv-ember)" stroke-width="4.5"/><path d="M32 22c5 5.5 9 9.6 9 15a9 9 0 0 1-18 0c0-3.4 1.6-6.2 4-8.4.3 2.6 1.6 4.3 3.4 4.9C29.2 29.6 29.7 25.6 32 22Z" fill="url(#hv-ember)"/></svg>`;

const STYLE = `
:root{color-scheme:dark;--bg:#0b0f1a;--card:rgba(20,26,42,.84);--card-strong:rgba(28,35,56,.95);--ember:#f08a3c;--ember-deep:#c9541f;--brass:#ffc56b;--cream:#f6ead9;--text:#f3f1ec;--muted:#b9bfcc;--border:rgba(240,138,60,.22);--cool:rgba(84,132,214,.22)}
*{box-sizing:border-box}
html{min-height:100%;background:var(--bg)}
body{margin:0;min-height:100vh;color:var(--text);font:16px/1.62 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;background:radial-gradient(circle at 85% 0%,rgba(84,132,214,.20),transparent 38%),radial-gradient(circle at 8% 4%,rgba(240,138,60,.20),transparent 40%),linear-gradient(160deg,#111729 0%,var(--bg) 60%,#0d1220 100%);padding:clamp(.9rem,4vw,2.5rem) clamp(.75rem,3vw,1.5rem)}
.shell{position:relative;overflow:hidden;margin:0 auto;max-width:680px;padding:clamp(1.15rem,3.5vw,2.25rem);border:1px solid var(--border);border-radius:clamp(1.15rem,3vw,1.8rem);background:radial-gradient(circle at 88% 4%,var(--cool),transparent 30%),radial-gradient(circle at 6% 0%,rgba(240,138,60,.22),transparent 36%),linear-gradient(150deg,#151c30 0%,#0e1322 58%,#111627 100%);box-shadow:0 28px 70px rgba(2,4,10,.5),inset 0 1px 0 rgba(255,255,255,.05)}
.shell::before{content:"";position:absolute;inset:0;pointer-events:none;opacity:.26;background-image:linear-gradient(rgba(255,255,255,.025) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.025) 1px,transparent 1px);background-size:32px 32px;-webkit-mask-image:linear-gradient(to bottom,#000,transparent 72%);mask-image:linear-gradient(to bottom,#000,transparent 72%)}
.content{position:relative;z-index:1}
.hero{text-align:center;padding:.35rem 0 1.2rem}
.mark{display:grid;place-items:center;width:76px;height:76px;margin:0 auto 1rem;border-radius:22px;background:linear-gradient(145deg,rgba(240,138,60,.22),rgba(84,132,214,.16));border:1px solid rgba(255,197,107,.32);box-shadow:0 14px 35px rgba(201,84,31,.26)}
.mark svg{width:48px;height:48px;display:block}
.eyebrow{margin:0 0 .35rem;color:var(--brass);font-size:.76rem;font-weight:800;letter-spacing:.16em;text-transform:uppercase}
h1{margin:0;color:#fff;font-size:clamp(1.7rem,5vw,2.45rem);line-height:1.1;letter-spacing:-.03em;text-wrap:balance}
.lead{max-width:540px;margin:.8rem auto 0;color:var(--muted);font-size:clamp(1rem,2.2vw,1.08rem);text-wrap:pretty}
.progress{display:grid;gap:.55rem;margin:.4rem 0 1.25rem}
.progress.p2{grid-template-columns:repeat(2,1fr)}.progress.p3{grid-template-columns:repeat(3,1fr)}.progress.p4{grid-template-columns:repeat(4,1fr)}
.progress span{transition:background .26s cubic-bezier(.2,.8,.2,1)}
.done-btn{margin-top:.7rem;background:transparent;border:1px solid rgba(255,255,255,.18);color:inherit;border-radius:10px;padding:.5rem .9rem;font:inherit;cursor:pointer}
.is-done .num{background:linear-gradient(145deg,#3ddc97,#1f9e6a)}.is-done .done-btn{opacity:.6}
@media (prefers-reduced-motion:reduce){.progress span{transition:none}}
.progress span{min-height:5px;border-radius:999px;background:rgba(255,255,255,.10)}
.progress .on{background:linear-gradient(90deg,var(--ember-deep),var(--brass));box-shadow:0 0 18px rgba(240,138,60,.34)}
.panel{position:relative;margin:.9rem 0;padding:clamp(1rem,3vw,1.35rem);border:1px solid var(--border);border-radius:1.1rem;background:linear-gradient(145deg,var(--card-strong),var(--card));box-shadow:inset 0 1px 0 rgba(255,255,255,.035)}
.panel.featured{border-color:rgba(255,197,107,.42);background:linear-gradient(150deg,rgba(201,84,31,.24),rgba(20,26,42,.92))}
.panel.calm{border-color:rgba(84,132,214,.34);background:linear-gradient(145deg,rgba(84,132,214,.12),rgba(28,35,56,.9))}
.panel h2{margin:0 0 .35rem;color:var(--cream);font-size:1.14rem;line-height:1.25}
.panel p{margin:.3rem 0;color:var(--muted)}
.panel b{color:#fff}
.step{display:grid;grid-template-columns:auto 1fr;gap:.9rem;align-items:start}
.num{display:grid;place-items:center;width:36px;height:36px;border-radius:11px;color:#fff;font-weight:850;background:linear-gradient(145deg,rgba(240,138,60,.85),rgba(201,84,31,.75));border:1px solid rgba(255,255,255,.16)}
.badge{display:inline-block;margin-bottom:.55rem;padding:.24rem .58rem;border-radius:999px;color:var(--cream);background:rgba(240,138,60,.16);border:1px solid rgba(255,197,107,.26);font-size:.68rem;font-weight:850;letter-spacing:.08em;text-transform:uppercase}
.soon{color:var(--brass)!important;font-weight:650}
.list{margin:.5rem 0 0;padding:0;list-style:none;color:var(--muted)}
.list li{position:relative;padding:.3rem 0 .3rem 1.25rem}
.list li::before{content:"";position:absolute;left:.1rem;top:.85rem;width:6px;height:6px;border-radius:50%;background:linear-gradient(135deg,var(--brass),var(--ember));box-shadow:0 0 8px rgba(240,138,60,.45)}
.actions{display:flex;flex-wrap:wrap;gap:.65rem;margin-top:.9rem}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:.72rem 1.1rem;border-radius:.85rem;color:#1a0d05!important;font-weight:800;text-align:center;text-decoration:none!important;background:linear-gradient(135deg,var(--ember-deep),var(--ember) 55%,var(--brass));border:1px solid rgba(255,255,255,.16);box-shadow:0 10px 26px rgba(201,84,31,.32);transition:transform .2s ease,filter .2s ease,box-shadow .2s ease}
.btn.secondary{color:var(--cream)!important;background:rgba(255,255,255,.055);border-color:rgba(255,197,107,.26);box-shadow:none}
button.btn{font:inherit;font-weight:800;cursor:pointer}
.field{display:grid;grid-template-columns:1fr auto;gap:.5rem;align-items:center;margin:.45rem 0;padding:.55rem .55rem .55rem .85rem;border-radius:.8rem;background:rgba(0,0,0,.28);border:1px solid rgba(255,197,107,.22)}
.field small{display:block;color:var(--muted);font-size:.74rem;letter-spacing:.06em;text-transform:uppercase}
.field code{display:block;color:#fff;font:600 1rem/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all;user-select:all;-webkit-user-select:all}
.copy{min-height:40px;padding:.4rem .8rem;border-radius:.65rem;color:var(--cream);background:rgba(240,138,60,.16);border:1px solid rgba(255,197,107,.3);font:inherit;font-weight:700;cursor:pointer}
.btn:hover{transform:translateY(-2px);filter:brightness(1.08);box-shadow:0 14px 32px rgba(201,84,31,.4)}
.btn:focus-visible,.switch a:focus-visible{outline:3px solid var(--brass);outline-offset:3px}
.qr{display:grid;justify-items:center;gap:.9rem;text-align:center}
.qr .tile{padding:12px;border-radius:18px;background:#fff;box-shadow:0 18px 40px rgba(0,0,0,.35)}
.qr svg{display:block;width:min(220px,60vw);height:auto;border-radius:6px}
.switch{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:.45rem;margin:1.2rem 0 0;color:var(--muted);font-size:.9rem}
.switch a{padding:.3rem .75rem;border-radius:999px;color:var(--cream);text-decoration:none;background:rgba(255,255,255,.05);border:1px solid rgba(255,197,107,.22)}
.switch a:hover{background:rgba(240,138,60,.14)}
.foot{margin:1.1rem .2rem 0;color:#8f97a8;font-size:.86rem;text-align:center;text-wrap:balance}
@media (max-width:560px){.actions{flex-direction:column}.btn{width:100%}.switch .label{flex-basis:100%;text-align:center}}
@media (prefers-reduced-motion:reduce){.btn{transition:none}.btn:hover{transform:none}}
`;

function step(n: number, title: string, inner: string, featured = false, id = ""): string {
  return `<section class="panel${featured ? " featured" : ""}"${id ? ` id="${id}"` : ""}><div class="step"><span class="num" aria-hidden="true">${n}</span><div><h2>${title}</h2>${inner}</div></div></section>`;
}

export function joinPage(p: {
  info: VaultJoinInfo | undefined;
  device: VaultDevice;
  token: string;
  link?: string;
  /** This invite page's own address (https://join.example.com): the app accepts the invite here. */
  origin: string;
  androidApp?: string;
  iphoneShortcut?: string;
  nonce: string;
}): string {
  const { info, device, token, nonce } = p;
  let eyebrow = "Shared photos";
  let title: string;
  let lead: string;
  let main = "";
  let progress = 0;
  let script = "";
  if (!info) {
    title = "This link isn't an invite";
    lead = "Check you have the whole link, or ask for a new one.";
  } else if (info.status !== "ready") {
    eyebrow = "Invite";
    title = `${esc(info.owner)}'s shared photos`;
    lead = {
      used: "This invite was already used. If that wasn't you, or you're setting up another phone, ask for a new one.",
      expired: "This invite has expired. Ask for a new one.",
      cancelled: "This invite was cancelled.",
    }[info.status];
  } else {
    eyebrow = "You're invited";
    title = `${esc(info.owner)} invited you to ${esc(info.folder)}`;
    lead = `Hi ${esc(info.person)}. Photos and videos you put in one folder on your phone are shared with everyone in ${esc(info.folder)}.`;
    if (device === "android") {
      progress = 3;
      // hearthcamera://<this page's address>/join/<token>: the app accepts it at the same address.
      const open = `intent://${new URL(p.origin).host}/join/${token}#Intent;scheme=${HEARTH_CAMERA_SCHEME};package=${ANDROID_PACKAGE};end`;
      main =
        step(
          1,
          "Get the Hearth Camera app",
          p.androidApp
            ? `<p>Hearth Camera shares your photos and shows everyone's. Free, no account, no ads.</p><div class="actions"><a class="btn" href="${esc(p.androidApp)}" id="join-get-app" data-testid="join-get-app">Download Hearth Camera</a></div><p class="soon" id="join-copied" data-testid="join-copied" hidden>Your invite is copied. Open the app after it installs: it finds the invite by itself.</p>`
            : `<p class="soon" data-testid="join-app-soon">The Hearth Camera app is almost ready. Keep this link: it works for 7 days.</p>`,
          true,
        ) +
        step(
          2,
          "Allow it to install",
          `<p>If your phone asks, turn on <b>Allow from this source</b> for your browser, then tap <b>Install</b>.</p>`,
        ) +
        step(
          3,
          "Open it from here",
          `<p>Your invite goes straight into the app. There's nothing to type.</p><div class="actions"><a class="btn" href="${esc(open)}" data-testid="join-open-app">Open Hearth Camera</a></div>`,
          false,
          "join-step-open",
        );
      // Download also copies the invite (12-21: after installing, the app opened with nothing to
      // paste), and coming back from the install brings Open Hearth Camera into view.
      const invite = `${p.origin}/join/${token}`;
      script = `<script nonce="${nonce}">(function(){var got=document.getElementById("join-get-app"),away=false;if(!got)return;got.addEventListener("click",function(){away=true;var t=${JSON.stringify(invite).replace(/</g, "\\u003c")};if(navigator.clipboard)navigator.clipboard.writeText(t).then(function(){document.getElementById("join-copied").hidden=false},function(){});});document.addEventListener("visibilitychange",function(){if(away&&document.visibilityState==="visible"){var s=document.getElementById("join-step-open");s.classList.add("featured");s.scrollIntoView({behavior:"smooth",block:"center"});}});})();</script>`;
    } else if (device === "iphone") {
      progress = 3;
      main =
        step(
          1,
          "Set up sharing",
          p.iphoneShortcut
            ? `<p>Adds <b>Hearth Camera</b> to your home screen: photos you take with it go into a <b>${VAULT_IPHONE_ALBUM}</b> album on your phone.</p><div class="actions"><a class="btn" href="${esc(p.iphoneShortcut)}" data-testid="join-get-shortcut">Set up sharing</a></div>`
            : `<p data-testid="join-make-album">In <b>Photos</b>, tap <b>Albums</b>, then <b>+</b>, then <b>New Album</b>, and call it <b>${VAULT_IPHONE_ALBUM}</b>. Photos and videos you put in it are shared.</p>`,
          true,
        ) +
        step(
          2,
          "Get the photo app",
          `<p>It's called Immich. It only sends the <b>${VAULT_IPHONE_ALBUM}</b> album, nothing else on your phone.</p><div class="actions"><a class="btn" href="${IMMICH_IOS}" data-testid="join-get-immich">Get the photo app</a></div>`,
        ) +
        step(
          3,
          "Sign in to it",
          `<p>Your own account on ${esc(info.owner)}'s photo app. Its sign-in is shown once, with buttons to copy each part.</p><form method="post" action="/join/${encodeURIComponent(token)}/iphone" class="actions"><button class="btn" type="submit" data-testid="join-iphone-signin">Show my sign-in</button></form>`,
        );
    } else {
      main = p.link
        ? `<section class="panel featured qr" data-testid="join-qr"><span class="badge">On your phone</span><div class="tile">${qrSvg(p.link)}</div><h2>Scan this with your phone.</h2><p>Joining happens on the phone you take photos with. Point its camera at the code and tap the link.</p></section>`
        : `<section class="panel featured"><h2>Open this on your phone</h2><p>Joining happens on the phone you take photos with.</p></section>`;
    }
    main += `<section class="panel calm"><h2>How it works</h2><ul class="list"><li>Only what you put in the <b>Hearth Shared</b> folder is shared. Nothing else on your phone is read.</li><li>${device === "iphone" ? `Delete something in the photo app and it's gone from ${esc(info.folder)} too.` : `Take something out of the folder and it's gone from ${esc(info.folder)} too.`}</li>${device === "iphone" ? `<li>Very long videos (over 100 MB, about a minute of 4K) can't be sent from the Immich app through this link. Hearth Camera on Android sends them in pieces.</li>` : ""}<li>The photos are kept on ${esc(info.owner)}'s own computer at home, not in a company's cloud.</li></ul></section>`;
    main += `<nav class="switch" aria-label="Choose your device"><span class="label">Not your phone? Switch:</span> ${DEVICES.filter(
      (d) => d.id !== device,
    )
      .map((d) => `<a href="?as=${d.id}" data-device="${d.id}">${d.label}</a>`)
      .join("")}</nav>`;
  }
  const bars = progress
    ? `<div class="progress p${progress}" aria-hidden="true"><span class="on"></span>${"<span></span>".repeat(progress - 1)}</div>`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta name="theme-color" content="#0b0f1a"><title>${info ? `${esc(info.owner)}'s shared photos` : "Invite"}</title>
<style nonce="${nonce}">${STYLE}</style></head>
<body><main class="shell" data-device="${device}"><div class="content"><header class="hero"><div class="mark">${MARK}</div><p class="eyebrow">${eyebrow}</p><h1>${title}</h1><p class="lead">${lead}</p></header>${bars}${main}<p class="foot">Shared through Hearth, on ${info ? `${esc(info.owner)}'s` : "a"} own computer at home.${info?.status === "ready" ? " Please don't pass this link on: it's just for you." : ""}</p></div></main>${script}</body></html>`;
}

/** After an iPhone accepts: the Immich sign-in, shown once, and what to turn on in the app. */
export function iphoneSignInPage(j: VaultIphoneJoined, nonce: string): string {
  const field = (label: string, value: string, id: string) =>
    `<div class="field"><div><small>${label}</small><code id="${id}">${esc(value)}</code></div><button class="copy" type="button" data-copy="${id}">Copy</button></div>`;
  // Each step has a Done tick, and the bar fills as they are ticked (round two, B1: the person
  // knows where they are and when they're finished). Immich's app has no sign-in link, so Copy is
  // the quickest way in; once in, immich://album opens the folder (Immich handles that link).
  const done = (n: number) =>
    `<button class="done-btn" type="button" data-done="${n}" data-testid="iphone-done-${n}">Done</button>`;
  const main =
    `<div class="progress p4" aria-hidden="true" data-testid="iphone-progress"><span></span><span></span><span></span><span></span></div>` +
    `<section class="panel featured" data-step="1" data-testid="iphone-signin"><span class="badge">Shown once</span><div class="step"><span class="num" aria-hidden="true">1</span><div><h2>Sign in to Immich</h2><p>Open <b>Immich</b>, tap <b>Copy</b> and paste each part where it asks, then tap <b>Login</b>.</p>` +
    field("Server address", j.server, "f-server") +
    field("Email", j.email, "f-email") +
    field("Password", j.password, "f-password") +
    `<p>Keep this page open until you're signed in. If it closes first, ask for a new invite.</p>${done(1)}</div></div></section>` +
    `<section class="panel" data-step="2"><div class="step"><span class="num" aria-hidden="true">2</span><div><h2>See everyone's photos</h2><p>${esc(j.folder.name)} is already in your Immich, under <b>Albums</b>, with everyone's photos. This opens it:</p><div class="actions"><a class="btn" href="immich://album?id=${encodeURIComponent(j.folder.albumId)}" data-testid="iphone-open-album">Open ${esc(j.folder.name)} in Immich</a></div>${done(2)}</div></div></section>` +
    `<section class="panel" data-step="3"><div class="step"><span class="num" aria-hidden="true">3</span><div><h2>Choose what to share</h2><p>In Immich, tap the <b>cloud</b> at the top, then <b>Select albums</b>, and choose only <b>${VAULT_IPHONE_ALBUM}</b>.</p>${done(3)}</div></div></section>` +
    `<section class="panel" data-step="4"><div class="step"><span class="num" aria-hidden="true">4</span><div><h2>Turn on Sync albums</h2><p>Still there, tap the <b>cog</b> and turn on <b>Sync albums</b>, then turn on <b>Backup</b>. That's it: what you put in ${VAULT_IPHONE_ALBUM} goes to ${esc(j.folder.name)}.</p>${done(4)}</div></div></section>` +
    `<p class="lead" id="all-done" data-testid="iphone-all-done" hidden>All done. Immich shows everyone's photos, and what you put in ${VAULT_IPHONE_ALBUM} is shared.</p>` +
    `<section class="panel calm"><h2>Your account</h2><p>This is your own account on the photo app: you see the shared folders you're in there too. Hearth itself only ever reads your ${VAULT_IPHONE_ALBUM} album.</p></section><section class="panel calm"><h2>Taking something back</h2><p>Delete it in the Immich app and it leaves ${esc(j.folder.name)} for everyone. Removing it from the album on your phone keeps it shared.</p></section>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta name="theme-color" content="#0b0f1a"><title>Your sign-in</title>
<style nonce="${nonce}">${STYLE}</style></head>
<body><main class="shell" data-device="iphone"><div class="content"><header class="hero"><div class="mark">${MARK}</div><p class="eyebrow">You're in</p><h1>${esc(j.folder.name)}</h1><p class="lead">Hi ${esc(j.name)}. One more thing: sign in to the photo app.</p></header>${main}<p class="foot">Shared through Hearth. Please don't pass this page on: it's your own sign-in.</p></div></main>
<script nonce="${nonce}">document.querySelectorAll("[data-copy]").forEach(function(b){b.addEventListener("click",function(){var t=document.getElementById(b.getAttribute("data-copy")).textContent;navigator.clipboard.writeText(t).then(function(){b.textContent="Copied";setTimeout(function(){b.textContent="Copy"},1600)})})});(function(){var bars=document.querySelectorAll(".progress span");document.querySelectorAll("[data-done]").forEach(function(b){b.addEventListener("click",function(){var s=b.closest("[data-step]");var on=!s.classList.contains("is-done");s.classList.toggle("is-done",on);b.textContent=on?"Done ✓":"Done";var n=document.querySelectorAll("[data-step].is-done").length;bars.forEach(function(x,i){x.classList.toggle("on",i<n)});document.getElementById("all-done").hidden=n<4;if(on){var next=document.querySelector('[data-step="'+(Number(s.getAttribute("data-step"))+1)+'"]');if(next)next.scrollIntoView({behavior:"smooth",block:"center"});}});});})();</script></body></html>`;
}

/**
 * Who is asking, for the rate limit. Cloudflare's cf-connecting-ip is believed only on a request
 * to the tunnel's own invite address (what cloudflared sends); anything else, such as another
 * program on this machine writing that header itself, counts as the address it really came from.
 */
/** One person's address for the limit: an IPv6 address by its /64 (a home gets a whole one). */
function clientKey(address: string): string {
  if (isIP(address) !== 6) return address;
  const full = address.includes("::")
    ? (() => {
        const [a, b] = address.split("::");
        const left = a ? a.split(":") : [];
        const right = b ? b.split(":") : [];
        return [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
      })()
    : address.split(":");
  return `${full.slice(0, 4).join(":")}::/64`;
}

function clientOf(request: FastifyRequest, tunnelNames: ReadonlySet<string>): string {
  const host = hostName(request.headers.host);
  const viaTunnel = Boolean(host) && !isIP(host) && host !== "localhost" && tunnelNames.has(host);
  const cf = request.headers["cf-connecting-ip"];
  const said = Array.isArray(cf) ? cf[0] : cf;
  return viaTunnel && said ? said : request.ip;
}

export function buildJoinServer(vault: SharedVault, opts: JoinServerOptions): FastifyInstance {
  // Small bodies only: an accept has none, a folder's people are a short list of ids.
  const app = Fastify({ logger: false, bodyLimit: 4096, trustProxy: false });
  const now = opts.now ?? Date.now;
  const warn = opts.warn ?? (() => undefined);
  const seen = new Map<string, { at: number; n: number }>();

  // Anything a route didn't handle itself (the database, a bad invite address): logged in Hearth,
  // and only a fixed message reaches the internet. Fastify's own refusals (a body too big, bad
  // JSON) keep their status, still without their words.
  app.setErrorHandler((error: { statusCode?: number }, _request, reply) => {
    const code = error.statusCode;
    if (code && code >= 400 && code < 500)
      return reply.code(code).send({ message: "That isn't something this page answers." });
    warn(error, "Shared Vault invite page failed");
    return reply.code(500).send({ message: "Something went wrong. Try again in a minute." });
  });

  const names = async () =>
    new Set((await opts.hosts()).map((h) => h.trim().toLowerCase()).filter(Boolean));

  const limit = async (request: FastifyRequest, reply: FastifyReply) => {
    const kind = request.method === "GET" ? "GET" : "POST";
    const key = `${kind} ${clientKey(clientOf(request, await names()))}`;
    const t = now();
    if (seen.size > 10_000) for (const [k, v] of seen) if (t - v.at > WINDOW_MS) seen.delete(k);
    // A flood from very many addresses: new ones wait until the window clears.
    if (seen.size > 50_000 && !seen.has(key)) {
      void reply
        .code(429)
        .header("retry-after", "600")
        .send({ message: "Too many tries. Wait a few minutes." });
      return false;
    }
    const s = seen.get(key);
    if (!s || t - s.at > WINDOW_MS) seen.set(key, { at: t, n: 1 });
    else if (++s.n > LIMITS[kind]) {
      void reply
        .code(429)
        .header("retry-after", "600")
        .send({ message: "Too many tries. Wait a few minutes." });
      return false;
    }
    return true;
  };

  // DNS rebinding: a page on someone else's domain that resolves to this machine reaches only a
  // refusal. The tunnel always sends the invite address the owner chose.
  app.addHook("onRequest", async (request, reply) => {
    if (!trustedHost(request.headers.host, await names()))
      return reply.code(403).type("text/plain; charset=utf-8").send("Not this address.");
  });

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
      if (!(await limit(request, reply))) return reply;
      const { token } = request.params;
      const info = await vault.joinInfo(token);
      // Hearth Camera asks first, to show who is inviting the person before they accept.
      if (/application\/json/.test(request.headers.accept ?? ""))
        return info
          ? reply.send(info)
          : reply.code(404).send({ message: "This invite link doesn't work." });
      const as = request.query.as;
      const device: VaultDevice =
        as === "android" || as === "iphone" || as === "computer"
          ? as
          : vaultDeviceOf(request.headers["user-agent"]);
      const base = await opts.inviteBase();
      const androidApp = await opts.androidApp?.().catch(() => undefined);
      const nonce = randomBytes(16).toString("base64");
      const origin = base
        ? new URL(base).origin
        : `https://${hostName(request.headers.host) || "localhost"}`;
      const html = joinPage({
        info,
        device,
        token,
        nonce,
        origin,
        ...(base ? { link: `${base.replace(/\/+$/, "")}/join/${token}` } : {}),
        ...(androidApp ? { androidApp } : {}),
        ...((await opts.iphoneShortcut?.())
          ? { iphoneShortcut: (await opts.iphoneShortcut!())! }
          : {}),
      });
      return reply
        .code(info ? 200 : 404)
        .header(
          "content-security-policy",
          // A script only on the Android page (copy the invite on Download), and only its own.
          `default-src 'none'; style-src 'nonce-${nonce}';${html.includes(`<script nonce="${nonce}">`) ? ` script-src 'nonce-${nonce}';` : ""} img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
        )
        .type("text/html; charset=utf-8")
        .send(html);
    },
  );

  // The app accepts the invite: the person's Immich account and their app's key, once.
  app.post<{ Params: { token: string } }>("/join/:token/accept", async (request, reply) => {
    if (!(await limit(request, reply))) return reply;
    try {
      return await vault.redeem(request.params.token);
    } catch (error) {
      // Only Hearth's own refusals are shown as written; Immich's and the vault's words stay in
      // Hearth's log, never on the internet.
      if (error instanceof VaultJoinRefused)
        return reply.code(error.statusCode).send({ message: error.message });
      warn(error, "Shared Vault join failed");
      return reply
        .code(502)
        .send({ message: "Joining didn't work just now. Try again in a minute." });
    }
  });

  // The invite page's own form (an iPhone's "Show my sign-in") sends no fields.
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, _body, done) => done(null, {}),
  );

  // An iPhone accepts the invite: its Immich sign-in, shown once.
  app.post<{ Params: { token: string } }>("/join/:token/iphone", async (request, reply) => {
    if (!(await limit(request, reply))) return reply;
    const nonce = randomBytes(16).toString("base64");
    // The sign-in page runs its Copy buttons and posts nowhere. The page shown after a problem is
    // the invite page again, whose "Show my sign-in" form must post back here to try again.
    const page = (code: number, html: string, signIn: boolean) =>
      reply
        .code(code)
        .header(
          "content-security-policy",
          signIn
            ? `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
            : `default-src 'none'; style-src 'nonce-${nonce}'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
        )
        .type("text/html; charset=utf-8")
        .send(html);
    try {
      return page(
        200,
        iphoneSignInPage(await vault.redeemIphone(request.params.token), nonce),
        true,
      );
    } catch (error) {
      const said =
        error instanceof VaultJoinRefused
          ? error.message
          : "Joining didn't work just now. Try again in a minute.";
      if (!(error instanceof VaultJoinRefused)) warn(error, "Shared Vault iPhone join failed");
      const info = await vault.joinInfo(request.params.token).catch(() => undefined);
      return page(
        error instanceof VaultJoinRefused ? error.statusCode : 502,
        joinPage({
          info: info ? { ...info, status: info.status } : undefined,
          device: "iphone",
          token: request.params.token,
          nonce,
          origin: "https://localhost",
        }).replace(
          '<p class="lead">',
          `<p class="lead soon" data-testid="iphone-problem">${esc(said)}</p><p class="lead">`,
        ),
        false,
      );
    }
  });

  /* Hearth Camera's folder routes: the app's own key (given once, when it accepted the invite). */

  const refused = (request: FastifyRequest, reply: FastifyReply, error: unknown) => {
    if (error instanceof VaultJoinRefused)
      return reply.code(error.statusCode).send({ message: error.message });
    warn(error, "Shared Vault app request failed");
    return reply.code(502).send({ message: "That didn't work just now. Try again in a minute." });
  };

  const who = async (request: FastifyRequest) => {
    const auth = request.headers.authorization ?? "";
    const person = await vault.appPerson(auth.startsWith("Bearer ") ? auth.slice(7) : undefined);
    if (!person) throw new VaultJoinRefused("This phone isn't in the vault any more.", 401);
    return person;
  };

  app.get("/vault/folders", async (request, reply) => {
    if (!(await limit(request, reply))) return reply;
    try {
      return { folders: await vault.appFolders(await who(request)) };
    } catch (error) {
      return refused(request, reply, error);
    }
  });

  app.post<{ Body: { name?: unknown; from?: unknown } }>(
    "/vault/folders",
    async (request, reply) => {
      if (!(await limit(request, reply))) return reply;
      try {
        const body = request.body ?? {};
        return await vault.appMakeFolder(await who(request), body.name, body.from);
      } catch (error) {
        return refused(request, reply, error);
      }
    },
  );

  app.get<{ Params: { album: string } }>("/vault/folders/:album/people", async (request, reply) => {
    if (!(await limit(request, reply))) return reply;
    try {
      return await vault.appPeople(await who(request), request.params.album);
    } catch (error) {
      return refused(request, reply, error);
    }
  });

  app.put<{ Params: { album: string }; Body: { userIds?: unknown } }>(
    "/vault/folders/:album/people",
    async (request, reply) => {
      if (!(await limit(request, reply))) return reply;
      try {
        return await vault.appSetPeople(
          await who(request),
          request.params.album,
          request.body?.userIds,
        );
      } catch (error) {
        return refused(request, reply, error);
      }
    },
  );

  // Everything else: nothing here.
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).type("text/plain; charset=utf-8").send("Not found"),
  );
  return app;
}
