# Strict Content Security Policy (checklist F5)

Status: plan only. Nothing here is built yet. It is the design for the fix round's F5 item in
`docs/SECURITY_CHECKLIST.md`: a Content Security Policy with per-response nonces and no
`'unsafe-inline'`, rolled out in report-only mode first.

## Why

Today Hearth's own pages carry only a minimal policy, set in the `onSend` security-headers hook in
`apps/server/src/app.ts`:

```
frame-ancestors 'self'; object-src 'none'; base-uri 'self'
```

That stops framing by other sites and plugins, but sets no `script-src`. If any HTML from outside
ever reached the page (an app's name, a markdown answer, a shared panel), the browser would run
it as Hearth, with the owner's session. A strict `script-src` is the second wall behind React's
escaping and the markdown renderer: even if markup gets in, its scripts do not run.

## What runs inline today

Surveyed on `main` at 4d5d6d0 (source and the production build of `apps/web`).

### Server responses

| Where | What | Under a strict policy |
| --- | --- | --- |
| `apps/web/index.html` (built) | No inline script or style. One module script, one modulepreload, one stylesheet, all under `/assets/`. | Needs a nonce on the module script (see "Nonces" below). |
| `GET /api/home/music-assistant/back` (`app.ts`, Music Assistant sign-in return) | An inline `<script>` (posts a message to the opener, closes the window) and an inline `style=` on `<body>`. | Blocked. Give this response its own policy with a nonce on the script, and move the body style into a nonced `<style>`. |
| `/api/files/...` view (`app.ts`, images inline, everything else as a download) | Sets its own `sandbox; default-src 'none'`. | Unchanged. The hook already keeps a policy a route set itself. |
| `/api/engine/projects/:slug/file`, `/api/engine/claude-artifacts/file` (`engine/service.ts`) | Own policy `sandbox; default-src 'none'`. | Unchanged. |
| `/engine-preview/:key/*` (War Room previews, `engine/service.ts`) | Own policy `sandbox allow-scripts allow-forms allow-modals allow-popups`: the owner's project pages run, in an opaque origin. | Unchanged. These pages are the owner's own work and keep their inline scripts; the sandbox is what isolates them. |
| `/addons/<name>/` (add-on web parts, `app.ts`) | Static JavaScript and CSS, imported by the web app. No HTML page today. | Allowed through the importing module's nonce (see below). |

### The web app

| Where | What | Under a strict policy |
| --- | --- | --- |
| React `style={{...}}` props (many) | Set through the CSSOM (`element.style`), not the `style` attribute. | Allowed. CSP does not govern CSSOM writes. |
| `lib/capture.ts` (screen capture) | `setAttribute("style", ...)` on cloned nodes and a `<style>` element, all inside a detached copy that is serialised into an SVG image. | Probably fine (never attached to the page), but `setAttribute("style")` can still be reported. Switch those calls to `el.style.cssText = ...` (CSSOM), which is allowed either way. |
| `lib/clipboard.ts` | `ta.style.cssText = ...` | Allowed (CSSOM). |
| `components/ember/Terminal.tsx` (xterm.js) | xterm's DOM renderer and its scrollbar create `<style>` elements and call `setAttribute("style")`. The installed `@xterm/xterm` has no nonce option. | Blocked. See "The terminal" below. |
| `components/ember/voice.ts` (microphone) | An AudioWorklet loaded from a `blob:` URL built from an inline string. | Blocked unless `blob:` is allowed for scripts. Move the worklet into its own file under `/assets/` and load that URL instead. |
| `components/dashboards/wizarr/designs.tsx` (Wizarr design preview) | `<iframe srcdoc sandbox="">` holding the owner's Wizarr HTML, with `style=` on its body and whatever inline `<style>` the design has. | Blocked: a `srcdoc` frame inherits the page's policy. See "Frames" below. |
| Premium `CodePanel.tsx` (custom code panels, closed package) | `<iframe srcdoc sandbox="allow-scripts">` whose page carries a meta policy with `'unsafe-inline'`, an inline `<style>` (theme), an inline `<script>` (the `window.hearth` bridge) and the panel's own code. | Blocked: it inherits the page's policy too, and a meta policy can only add restrictions. See "Frames". |
| `dangerouslySetInnerHTML` (Ember chat, Artifacts, GitHub panel, feature help) | HTML from `md()` in `components/ember/engine.ts`. It emits no `style=` or event attributes. | Allowed. This is exactly what the policy protects: any `<script>` or `onerror=` that slipped through would not run. |
| Workers | Harper grammar checker (a module worker from a `blob:` URL), onnxruntime (a module worker from `/assets/`), MediaPipe (`importScripts` inside its worker). | Need `worker-src 'self' blob:`. MediaPipe's `importScripts` must be checked in report-only mode. |
| WebAssembly | Harper, onnxruntime, MediaPipe, the Opus decoder. | Need `'wasm-unsafe-eval'` in `script-src`. This allows compiling WebAssembly only, not `eval` of JavaScript. |
| Outside frames | YouTube (Seerr trailers, the home music video), and app panels (each app's own address, any host and port the owner runs). | `frame-src` must list YouTube's hosts and allow `http:` and `https:` for app panels. |
| Sockets | Ember, the terminal and "Speaker here" all connect to Hearth's own host. | `connect-src 'self'` covers `ws:` and `wss:` to the same host. |

No `eval`, `new Function`, inline event handlers or `javascript:` URLs were found in the build.

## The policy

One policy for Hearth's own pages, built per response with a fresh nonce:

```
default-src 'self';
script-src 'nonce-{N}' 'strict-dynamic' 'wasm-unsafe-eval';
style-src 'self' 'nonce-{N}';
style-src-attr 'none';
img-src 'self' data: blob: http: https:;
media-src 'self' blob:;
font-src 'self' data:;
connect-src 'self';
worker-src 'self' blob:;
frame-src 'self' http: https:;
manifest-src 'self';
object-src 'none';
base-uri 'none';
form-action 'self';
frame-ancestors 'self';
report-to csp; report-uri /api/csp-report
```

Notes on the choices:

- **`script-src` is nonce plus `'strict-dynamic'`, not `'self'`.** Hearth serves files the owner
  and Ember write from its own origin (War Room previews, project files, artifacts), some of them
  JavaScript. With `'self'`, injected markup could load one of those as a script and run it as
  Hearth. With a nonce, only the script tag Hearth wrote this response runs. Everything that
  script imports (the lazy-loaded screens and `/addons/<name>/index.js`) inherits its nonce, so
  code splitting and add-ons keep working. `'strict-dynamic'` makes browsers ignore any host
  lists, and lets scripts the app itself creates load.
- **`style-src` keeps `'self'`.** Stylesheets under `/assets/` and `/addons/` load as files; only
  `<style>` elements need the nonce.
- **`style-src-attr 'none'`** blocks `style=` attributes in markup. React's `style` prop is not
  affected (it uses the CSSOM).
- **`img-src` and `frame-src` stay wide.** Posters and app panels come from whatever addresses
  the owner's apps live at, which Hearth cannot list in advance. Images cannot run code, and app
  panels already pass Hearth's embed check and run in a sandboxed frame.
- **No `'unsafe-inline'` and no `'unsafe-eval'`** anywhere in Hearth's own policy.
- `x-frame-options`, `x-content-type-options` and `referrer-policy` stay as they are.

### Nonces

- `onRequest` makes a nonce for each request: 16 random bytes from `crypto.randomBytes`, base64.
- The `onSend` hook writes the policy with that nonce on every response that has not set its own.
- `index.html` is built with Vite's `html.cspNonce` set to a placeholder, which puts
  `nonce="..."` on Vite's script, modulepreload and stylesheet tags and adds
  `<meta property="csp-nonce">`. The server reads the built file once, and for each response
  replaces the placeholder with that response's nonce. Today the not-found handler uses
  `sendFile("index.html")`; it moves to the templated copy, `@fastify/static` gets `index: false`,
  and a direct request for `/index.html` goes through the same handler.
- `index.html` is sent with `cache-control: no-store`, so a cached page never carries an old nonce.
  It is small, so it is not precompressed today and nothing changes there.
- Browsers hide the `nonce` attribute from the DOM, so markdown or panel code in the page cannot
  read it back.

### The terminal

xterm.js creates `<style>` elements and sets `style` attributes and has no nonce option in the
installed version. In order of preference:

1. Check a newer `@xterm/xterm` for a nonce option, and use it if there is one.
2. Use `@xterm/addon-webgl`, which draws on a canvas, and see what is still reported.
3. Wrap only the terminal's mount: the terminal component reads the nonce from
   `<meta property="csp-nonce">` and gives each `<style>` element created inside its container
   that nonce before it is attached.

The remaining `setAttribute("style")` calls inside xterm would be reported by `style-src-attr`.
If they cannot be removed, the fallback is `style-src-attr 'unsafe-hashes'` with the exact
hashes, never `'unsafe-inline'`. Report-only mode settles this before anything is enforced.

## Frames: panels, previews and add-ons

A `srcdoc` (or `about:blank` or `blob:`) frame inherits the policy of the page that made it. That
is the one thing a strict policy breaks for panels, so it gets its own design.

**A sealed frame route.** Core adds one fixed page, `GET /frame/sealed`, served from Hearth's
origin with its own policy header:

```
sandbox allow-scripts; default-src 'none'; script-src 'sha256-{shell}' {mode};
style-src 'unsafe-inline'; img-src blob: data:; font-src data:; media-src blob:
```

The page holds a short, fixed script (the shell, allowed by its hash) that waits for one
`postMessage` from the parent with the HTML to show and writes it into the document. Because
the response sets `sandbox` without `allow-same-origin`, the page runs in an opaque origin: no
Hearth cookies, no storage, no Hearth API. Because it is a real response, it does not inherit
Hearth's page policy; it has its own, which is Hearth's to write. `{mode}` is:

- **look-only** (Wizarr design previews): nothing added. The design's own scripts have no hash, so
  they do not run, which is what `sandbox=""` gives today.
- **code** (Premium custom code panels): `'unsafe-inline'`, so the panel's own code and the
  `window.hearth` bridge run, exactly as today, with no network (`default-src 'none'`).

This is the only place `'unsafe-inline'` appears, and it is deliberate: it is the inside of a
sealed box built to run untrusted panel code, not Hearth's page. **Owner decision:** keep it for
code panels, or require panels to ship as files with hashes (a much bigger change for Panel
Builder).

What changes for each kind of frame:

- **Custom code panels (Premium) and shared code panels.** `CodePanel.tsx` swaps
  `srcDoc={page}` for `src="/frame/sealed?mode=code"` and posts `page` once the frame says it is
  ready. The meta policy inside the page stays as an extra restriction. The snapshot event used
  by screen capture (`data-hearth-snapshot`) works as now, over the same `postMessage` channel.
  This needs a matching Premium package release.
- **Basic custom panels and shared panels from Panel Builder.** Drawn by Hearth's own React
  components from a checked spec. Nothing to change.
- **Wizarr design previews.** `designs.tsx` uses `/frame/sealed?mode=look`. Its `style=` on
  `<body>` moves into a `<style>` in the posted HTML.
- **Add-on screens under `/addons/<name>/`.** These are ES modules imported by the web app, so
  they inherit the nonce through the import. Add-on CSS loads under `style-src 'self'`. Rule for
  add-on authors (in the add-on docs): no inline `<style>` or `style=` strings; use
  stylesheets or the `style` prop. An add-on that later serves its own HTML page sets its own
  policy on that response, as the file views do.
- **War Room previews (`/engine-preview/`).** Already served with their own sandboxing policy;
  the hook keeps it. The War Room's frames load them by URL, not `srcdoc`, so nothing inherits.
- **Artifacts panel (`ArtifactsPanel.tsx`).** HTML artifacts load from `/engine-preview/` URLs
  (above); PDFs and images from the file routes with their own policy. Nothing to change.
- **App panels (`AppView.tsx`).** Each app's own page in a sandboxed frame from the app's own
  address. The app's page follows its own policy, not Hearth's. Needs `frame-src http: https:`.
- **YouTube frames.** Covered by `frame-src https:`.

## Reports

- A new route, `POST /api/csp-report`, takes both report formats (`application/csp-report` and
  `application/reports+json`). Browsers send reports without the sign-in cookie, so the route has
  to be listed in the auth hook's public routes, with a reason. That is the sign-in owner's file,
  so this is agreed with them before it is built.
- It keeps only: the directive, the blocked URL cut down to its scheme and host (or `inline`,
  `eval`, `wasm-eval`), the page path without its query string, and a count. Never full URLs,
  query strings or script samples, which can hold tokens.
- Size limit 8 KB per report, rate limited per address, kept in memory as a small counted list
  (no database table), shown to the owner under Settings, Security as "Blocked by the page
  policy", with a copy button for bug reports.
- Header: `Reporting-Endpoints: csp="/api/csp-report"`.

## Rollout

1. **Groundwork release** (nothing enforced yet): nonce plumbing, templated `index.html`, the
   sealed frame route, the worklet moved to a file, the terminal fix, `capture.ts` on the CSSOM,
   the Music Assistant page's own policy, and the report route. The current minimal policy stays
   enforced.
2. **Report-only release**, on the fast channel: send the full policy as
   `Content-Security-Policy-Report-Only` next to the enforced minimal one. Use Hearth normally for a
   week across every screen in the test list below, with the matching Premium release installed.
   Fix every report that is Hearth's own; note any that come from a browser extension and ignore
   them.
3. **Enforce on fast**: move the policy to `Content-Security-Policy`. Keep sending the same
   policy plus one stricter idea (for example `require-trusted-types-for 'script'`) as
   report-only, to learn what the next tightening would break.
4. **Enforce on stable** after a fast release with no new reports.
5. **Way back**: an environment setting, `HEARTH_CSP=report-only`, puts the full policy back into
   report-only mode for one install, documented in the manual's troubleshooting section. No switch
   in the UI: turning the wall off should take deliberate effort.

## Tests that prove it

Server (Vitest, next to `app.ts`):

- Every HTML response from Hearth's own pages carries the policy; it contains a nonce and no
  `'unsafe-inline'` or `'unsafe-eval'`.
- Two requests get different nonces, and the nonce in the header matches every `nonce="..."` in
  the served `index.html`. `/`, a client route like `/settings`, and `/index.html` all behave the
  same.
- `index.html` is `no-store`.
- Routes with their own policy keep it: the file view, project files, Claude artifacts,
  `/engine-preview/`, `/frame/sealed` (both modes, and the shell hash matches the shell's script).
- The Music Assistant return page carries a nonce on its script and no inline `style=`.
- `/api/csp-report` takes both formats, drops query strings and samples, refuses bodies over the
  limit, and is rate limited.
- With `HEARTH_CSP=report-only`, the header name changes and nothing else does.

Browser (Playwright, one spec, `e2e/csp.spec.ts`): a fixture fails the test on any
`securitypolicyviolation` event or CSP console error while it walks:

- sign-in, the home dashboard (with the music video), Settings
- Ember's chat with a markdown answer, the terminal view (Claude Code and Codex themes), the
  microphone worklet, the grammar checker
- the War Room with an HTML preview, and the Artifacts panel (HTML, image, PDF)
- an app panel frame, a Seerr trailer, the Wizarr design preview
- Premieres face detection (onnxruntime and MediaPipe)
- a screen capture
- in the Premium package's own e2e (`code-panel.spec`): a custom code panel drawing, reading,
  acting through the bridge, and its snapshot

Negative tests (the policy must stop these):

- markdown with `<img src=x onerror=...>` in an Ember answer: no script runs, one report
- a `<script src="/engine-preview/<key>/x.js">` injected into the page: blocked
- an `<iframe srcdoc="<script>...">` injected into the page: blocked by inheritance
- a code panel trying `fetch("/api/workspace")`: blocked (opaque origin and `default-src 'none'`)
- a Wizarr design with a `<script>`: does not run in look-only mode

ZAP's baseline scan (section 1) also checks the header on every page it visits.

## Open questions for the owner

- `'unsafe-inline'` inside the sealed frame's code mode (above): keep it, or move code panels to
  files with hashes later.
- Whether the "Blocked by the page policy" list in Settings is worth showing to every owner, or
  only in a diagnostics view.
