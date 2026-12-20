# Security checklist

Where Hearth stands on each security promise, and the proof. Every item is **PASS** (with the
code and the test that proves it), **FIXED** (with the pull request), or **GAP** (with a plan).
Nothing is marked PASS on judgement alone: it needs a test or a scanner run.

Sections 1 and 2 were checked first (2026-12-20, PR #88); the owner reviewed them the same day.
Sections 3 to 9 follow in the same pull request.

From section 1's scanner results on, the owner asked for diagnosis first: findings are written
down here with a plan, and fixed together in a later round. The few fixes already in #88 were made
before that.

## 1. CI scanners

All in `.github/workflows/security.yml`: on every pull request, every push to main, and every
Monday. Each fails the build on a high or critical finding; lower ones are printed in the job's
log (CodeQL and Semgrep also in the repository's Security tab). Actions are pinned to commits and
scanner images to their digests.

| Item | Status | Where, and the proof |
| --- | --- | --- |
| CodeQL (javascript-typescript) | FIXED (#88) | `codeql` job, security-extended queries, gate `.github/scripts/sarif-gate.py` (security severity 7.0 or more fails). First run: **81 findings, 80 rated high** (triaged below; most are not exploitable, a few need fixing). The job stays red until they are fixed or dismissed with a reason |
| Semgrep: default, OWASP, Node.js rules | FIXED (#88) | `semgrep` job (`p/default`, `p/owasp-top-ten`, `p/nodejs`), same gate. Tests, stand-in apps and built files are left out (`.semgrepignore`). First run: **82 findings, 14 high** (triaged below) |
| OSV-Scanner or npm audit | FIXED (#88) | `dependencies` job: `pnpm audit --audit-level high`. Passes. See "Dependency findings" below |
| Dependabot | PASS | `.github/dependabot.yml`: npm and Actions weekly; #88 adds the Docker base image. GAP: Dependabot **security updates** and **secret scanning with push protection** are off in the repository settings (owner to turn on, see below) |
| gitleaks on the full history | FIXED (#88) | `secrets` job, `fetch-depth: 0`, `--redact`. First run: 20 findings, all made-up values in tests and stand-in apps (repeating hex, "e2e-...-key", a "not a key at all" placeholder). Checked one by one and listed by fingerprint in `.gitleaksignore`, so any new one still fails. **No real key, token or password in the history** |
| Trivy on the install script and images | FIXED (#88) | `trivy` job: the repository (installers, Dockerfile, compose files, lockfile; vulnerabilities, secrets, misconfigurations) and the built Docker image. First run: 25 high in the voice pack's own lockfile (sharp and tar), and the Dockerfile has no `USER` line. Neither is reachable (below); both are scoped to their file in `.trivyignore.yaml`. Second run: the repository passes; the image scan now runs and fails on the bundled Docker command line (F14). Debian packages and Node modules in the image: none |
| OWASP ZAP baseline + API scan | Baseline FIXED (#88); API scan GAP, **section 1 stays open until it runs** (owner, 12-20) | `zap` job: a throwaway test copy with sample data, claimed with its own setup code so ZAP scans signed in; gate `.github/scripts/zap-gate.py` (a high-risk alert fails). First run: passes, no high-risk alert. Medium: the Content Security Policy allows inline scripts and styles and has a wildcard directive. Low: no Permissions-Policy or cross-origin isolation headers, one private address shown. ZAP reached only 11 addresses (the app is one page that loads its views with scripts), so this scan is thin; section 3 covers headers properly. GAP: ZAP's API scan needs an OpenAPI description, which Hearth does not have. Plan: generate one from the server's route list (`app.apiRoutes`) in a build step, then run `zap-api-scan.py` against it |
| Fix every current finding or write down why not | In progress | Triaged under "Findings to fix" below. In the fix round each CodeQL finding is dismissed **one at a time** with its written reason here; no whole rule or path is turned off (owner, 12-20) |
| Ignore files hold single findings or test paths only | PASS | `.gitleaksignore`: one fingerprint per line, each with why. `.trivyignore.yaml`: one advisory per entry, scoped to the one file, each with a statement. `.semgrepignore`: only unit tests and `tests/`, each with why (the stand-in apps, `docs/`, `dist/` and `node_modules/` were dropped on 12-20: the stand-in apps also run in demo mode, and the others hold no scanned code) |

### Dependency findings (pnpm audit, 2026-12-20)

Before: 27 advisories (2 high, 20 moderate, 5 low). After #88's scoped overrides
(`pnpm-workspace.yaml`): 6 moderate, none reachable:

| Package | Why it does not apply |
| --- | --- |
| glob 13.0.6 (3 advisories) | Only `@fastify/static`, registered with `wildcard: false`: it lists Hearth's own web folder once at start, with no ignore patterns, no root from a request, and no abort signal. The fix is glob 14, which needs `@fastify/static` 11 (a major update, on the dependency-majors branch) |
| minimatch 10.2.6 (2 advisories) | The same `@fastify/static` path, fixed patterns only |
| esbuild 0.18.20 | Under drizzle-kit, a build tool run by developers; the advisory is about esbuild's development server, which Hearth never starts |

### Settings the owner turns on (GitHub, Settings, Code security)

Changing repository settings is the owner's call, so these are listed, not done:

- Dependabot security updates (pull requests for vulnerable dependencies as soon as an advisory
  appears, not only weekly).
- Secret scanning, and push protection (a push containing a key is refused).
- Branch protection on main: require the Security workflow's jobs, as `check` is required now.

## 2. Logins, sessions, tokens

Hearth has one owner account. It signs in with a password (and an optional sign-in name) or a
passkey; devices pair with one-time codes. There are no TOTP codes: the second factor is a passkey
(WebAuthn, user verification required), and protected secrets need it or the password again.

| Item | Status | Where, and the proof |
| --- | --- | --- |
| Passwords hashed with argon2 or bcrypt, no name+password joining | PASS (scrypt), with a GAP on cost | `auth/crypto.ts` `hashSecret`: scrypt with a 16-byte random salt, the password alone. scrypt is on OWASP's list alongside argon2id and bcrypt. Test: `auth/crypto.test.ts` "hashes a password alone with scrypt...". GAP: the cost is N=2^15, r=8, p=1; OWASP's minimum for scrypt is N=2^17 (or 2^15 with p=3). The same cost derives the key that unlocks the vault, so it can't simply be raised. Plan: store the cost beside each hash and wrapped key, and re-hash and re-wrap at the higher cost on the next successful sign-in |
| Login and 2FA rate limited, with lockout | PASS | `auth/service.ts` `Throttle`: 5 tries, then 30 seconds doubling to 15 minutes; from the internet, per address plus a cap of 30 an hour, so strangers can't lock you out at home. Covers password, passkey, recovery key, setup code, pairing codes, TV codes and the Hearth API key. Tests: `app.test.ts` "security checklist: wrong passwords lock sign-in for a while", "can only be claimed with the setup code, once, and slows down guessing", "guessing from the internet slows that address down and never locks you out at home" |
| 2FA codes single-use and expiring | PASS (passkeys; no TOTP) | Passkey challenges: `auth/service.ts` `remember`/`consume`, deleted on first use, 5 minutes. One-time codes: used once, 10 or 30 minutes. Tests: "security checklist: a passkey challenge works once, and only for five minutes", "Add a device: a one-time code signs a device in, once", "a TV: ... it signs in once" |
| Session tokens: one algorithm, no "none", expiry, revoked on logout and password change | PASS | Not JWTs: a session is 32 random bytes, stored only as its SHA-256, so there is no algorithm field to forge. `auth/service.ts` `session()` refuses and deletes an expired one; `signOut` deletes it. Tests: "expires sessions and refuses requests from other sites", "claims, signs out, and signs in with the password", "not remembered: the cookie ends with the browser and the sign-in after 12 hours" |
| Tokens, codes, join links, reset links use crypto randomness | PASS | `auth/crypto.ts`: `randomBytes` for every token, code and recovery key (32-letter alphabet, so no bias). Tests: `auth/crypto.test.ts` "makes tokens and codes from the system's random source", and "no Math.random where a secret is made" (scans the server; the five uses left only name or shuffle things, each listed with why) |
| Constant-time comparison for secrets | FIXED (#88) | `auth/crypto.ts` `sameSecret` (both sides hashed, then `timingSafeEqual`), now used for the setup code, the Hearth API key, a PC's link token (`pcs/hub.ts`) and the Crucible webhook key (`app.ts`). Passwords and recovery keys already used `timingSafeEqual`. Test: `auth/crypto.test.ts` "compares secrets in constant time" |
| Usernames normalized the same way at signup and login | PASS | Names are limited to plain letters, digits, space and `. @ - _` when set (`auth/service.ts` `setCredentials`), so a look-alike can't be created; sign-in compares trimmed and lower-cased. Test: "security checklist: sign-in names are plain letters, so a look-alike name never matches" (Cyrillic, full-width and zero-width look-alikes) |
| Cookies HttpOnly, Secure, SameSite | PASS | `auth/routes.ts` `setSession`: HttpOnly, SameSite Strict, Secure whenever Hearth is reached over https. Plain http at home (a local address) can't use Secure, or the browser would drop the cookie. Test: "claims, signs out, and signs in with the password" (HttpOnly, Strict). GAP (small): no test for Secure over https yet; it comes with section 3's proxy tests |
| Password change or user removal ends that user's sessions | PASS | `auth/service.ts` `setPassword`: a new password ends every other sign-in, keeping this one and paired screens (a TV or home tablet, which only reach their own screens); recovery with the recovery key ends everything, screens too. One owner, so there are no users to remove; removing a device signs it out. Tests: "a new password signs out other sign-ins; recovery signs out everything", "Add a device: ... removing it signs it out" |

Also fixed in #88: a one-time code is now claimed in one database step (as a TV's sign-in already
was), so two uses at the same moment can't both get in. The test setup could not make the old code
fail (the two requests never interleaved there), so this is hardening rather than a proven bug.
Test: "security checklist: a one-time code sent twice at the same moment signs in only once".

## 3. Network

Checked 2026-12-20, diagnosis only. Tests marked "new" were added in #88 to prove what already
worked; nothing in the product was changed for this section.

| Item | Status | Where, and the proof |
| --- | --- | --- |
| "Home network only" checks can't be fooled by X-Forwarded-For / X-Real-IP | PASS for a visitor's own headers; GAP F7, F8 | `auth/network.ts` `fromInternet`: the real connection's address comes first (Fastify is not told to trust proxies); X-Forwarded-For is believed only when that connection is a home, Tailscale or loopback address, and is read from the right, so an address the visitor wrote sits on the left and is never used. X-Real-IP is never read. A Cloudflare header, or anything unreadable, counts as the internet. Covers setup, pairing, TV sign-in, joining a PC, access keys, the AI tool endpoint and the internet sign-in limits. Tests: `auth/network.test.ts` "can't be fooled by an address the client wrote itself", "fails closed when it can't tell"; `app.test.ts` "behind anyone's reverse proxy (no Hearth header), the internet still can't set up, pair or use keys". GAP: there is no "my proxy is at" setting; any home address is trusted to say who it forwards for. Two ways that goes wrong are F7 and F8 |
| Every WebSocket checks Origin and needs a valid session | PASS; GAP F11 (Premium, outside this repository) | Three sockets, all checked before the upgrade (sockets skip Fastify's request hooks, so each checks itself). The War Room and terminals (`engine/service.ts`): same origin and a full session, or this Hearth's own in-process link key. Speakers (`apps/speaker-relay.ts`): same origin and signed in. A joined PC's link (`pcs/routes.ts` `/api/link`): that PC's own token, not a browser session. Tests: "a home tablet can't open the War Room's live connection or a terminal" (new: another site gets 403, nobody signed in gets 401, the owner's browser can't open a PC link), `apps/speaker-relay.test.ts` "refuses a page that is not signed in, or from another site" |
| CSRF protection on every state-changing route | PASS | `auth/routes.ts` request hook: any non-GET request whose `Origin` is not Hearth's own address is refused before its handler runs; the session cookie is SameSite Strict; bodies are JSON, which a plain cross-site form can't send. A scan of all 106 GET routes found none that change anything. Tests: "expires sessions and refuses requests from other sites", and new "security checklist: every route that changes something refuses a page on another site, even signed in" (walks every non-GET API route, over 100, signed in, and expects 403 for each) |
| CORS locked to Hearth's own origin | PASS | Hearth registers no CORS handler, so no other site is ever allowed to read a response or send a credentialed request. Test (new): "security checklist: no other site is given CORS access, for reads or a preflight" |
| Security headers: CSP, frame-ancestors, nosniff | PASS for framing and sniffing; GAP F5 (strict CSP) | `app.ts` onSend hook on every response: `X-Frame-Options: SAMEORIGIN`, `frame-ancestors 'self'`, `nosniff`, `Referrer-Policy: same-origin`, `object-src 'none'`, `base-uri 'self'`. App previews and file views get their own `sandbox` policy. Test: "every response says no other site may frame Hearth". GAP: no `script-src` or `style-src` yet, so the policy does not limit injected scripts (F5) |
| Node, Fastify and proxy patched (HTTP/2 Rapid Reset, request smuggling) | PASS today; GAP F12 (updates) | Fastify 5.12.8 (the `dependencies` job fails on any high advisory). Hearth speaks HTTP/1.1 only, so HTTP/2 Rapid Reset does not reach it; the proxy in front (Caddy and so on) is the owner's to keep patched. Node's strict HTTP parser is on (`insecureHTTPParser` is never set). Installers take the newest Node 24 and check its checksum; Docker builds on `node:24-bookworm-slim`, which Dependabot now watches. GAP: an installed Hearth never updates its own Node (F12) |
| No personal responses cacheable by shared caches | GAP F9 | Pictures, avatars and files say `private` or `no-store`, but API JSON (the workspace, the vault list, chats) is sent with no `Cache-Control` at all. Browsers and most proxies won't store it without one, but a CDN told to "cache everything" (a common Cloudflare page rule) could |
| Not internet-reachable by default; clear warning if exposed | PASS for the default; GAP F10 (warning) | Every installer listens on this PC only (`127.0.0.1`) unless the owner chooses the home network (`deploy/get.sh`, `deploy/linux/install.sh`; in the app, `OpenNetwork.tsx` needs "confirm it's you"). Docker uses the host's network but has no router port open. From the internet, home-only actions are refused (tests above). Test: `install-script.test.ts` "shows the settings, every command, and the service file, and changes nothing" (the Linux service defaults to `DC_HOST=127.0.0.1`); the one-line installers `get.sh` and `get.ps1` have no such test yet. GAP: Hearth never tells the owner when it **is** being reached from the internet (F10) |

## 4. Input handling

Checked 2026-12-20, diagnosis only. As in section 3, the new tests prove what already held.
CodeQL's security-extended queries (which include ReDoS, path, command and template injection,
XML external entities, zip slip and stack-trace exposure) found **none** of those in the server.

| Item | Status | Where, and the proof |
| --- | --- | --- |
| Schema validation on every route, extra fields rejected | PASS for nearly all; GAP F17 (17 routes) | 214 request bodies are parsed with zod schemas, 263 of them `.strict()` (an unknown field is a 400 through the error handler in `app.ts`). Tests: "rejects an empty name and unknown fields", and new "security checklist: an extra field is refused on the vault and access keys". GAP: 17 routes pick their fields by hand (`String(b.name ?? "")`) instead of a schema: nothing else in the body is used, but extra fields are not refused (list in F17) |
| No merging raw JSON into objects; `__proto__` / `constructor` blocked | PASS | Fastify's JSON parser refuses `__proto__` and `constructor.prototype` anywhere in a body (its defaults; Hearth never loosens them). The server has no recursive merge, only one-level copies; `packages/core` `pickField` reads own properties only and refuses `__proto__`, `constructor`, `prototype`. Test (new): "security checklist: a body carrying __proto__ or constructor.prototype is refused by every route" (every non-GET route, three payloads, then checks nothing was polluted) |
| Safe regex and input length caps (ReDoS) | GAP F15 | CodeQL found no ReDoS. Run-time patterns built from outside text escape it first (`escapeRe`, `escape`), except one: the AI's "find files by name" tool (`admin/host.ts` `search`) turns each `*` into `.*`. Measured: a pattern like `*a*a*a*a*a*b` against one 100-letter name took 21 seconds; one more `*` and it runs for minutes, freezing all of Hearth (Node has one thread). The tool is read-only, so it runs without approval; text that tricks Ember could freeze Hearth. String fields carry `.max()` caps in the schemas (the search pattern itself is capped at 200 characters, which does not help here) |
| No templates, shell commands or paths built from user text | PASS, with F3 open | No template engine. Commands are started with argument lists (`execFile`/`spawn` without a shell), except the Windows `.cmd` case in F3. CodeQL: no command, path or template injection. Paths from requests are checked against their folder: tests `engine.test.ts` "refuses files outside a project...", `elevated/executor.test.ts` "refuses paths outside the scope, in non-plain form, denied, or through a link", and one per app panel (`../` refused in Jellyfin, Plex, Immich, qBittorrent, Nextcloud and others) |
| Uploads and paths can't escape their folder | PASS | Uploads keep only the file's own name (`path.basename`, then `\ / : * ? " < > \|` replaced), under a dated folder, with a random prefix for chat attachments. Archives: only the signed Premium package is unpacked, after its signature and checksum are checked (`premium/package.ts`), by the system tar, which refuses `..` and absolute names. Test (new): `engine.test.ts` "security checklist: an uploaded file's name can't leave its folder" (`../../evil.txt`, `..`, `.`, backslashes, `/etc/passwd`) |
| XML parsing has external entities off | PASS (no XML parser) | The server parses no XML (no parser in its dependencies; app answers are JSON). CodeQL's XXE query found nothing |
| Errors never show stack traces, paths or secrets | PASS by code; GAP (test) | `app.ts` error handler: an unexpected error answers "Something went wrong inside Hearth. The details are in the server log." with no detail; expected ones (4xx) carry Hearth's own wording. No response includes `.stack`. Secrets are scrubbed from app errors (`credentials/broker.ts`) and from logs (`log-redact.ts`, tested in `log-redact.test.ts`); section 5 tests this end to end. GAP: no test makes a route fail unexpectedly and checks the answer. Plan: a test-only route behind the test flag that throws, then check the 500 body |
| Request size limits everywhere | PASS; GAP F16 (one socket) | Fastify's 1 MiB default applies to every route; the few larger ones set their own (pictures, voice 6 MB, Lab Blueprint 12 MB, jobs 7 MB, uploads 30 MB). Headers: Node's 16 KB default. Sockets: speakers 4 MB, PC links `MAX_BODY`. Test (new): "security checklist: a body over the size limit is refused before any route reads it" (413). GAP: the War Room socket sets no `maxPayload`, so it takes the `ws` default of 100 MiB per message |

## Findings to fix (diagnosed 2026-12-20, not yet fixed)

**Fix round order (owner, 12-20):** F1 (open once with `O_NOFOLLOW`, `fstat` the handle, check owner
and that the path is under the allowed root; a test that tries the swap), F2 (refuse uid 0 whatever
`PUID` says, with a plain-English error; tested), F3 (first report whether any text not from the
owner can reach that call: shared personas, imported panels, Lab Blueprint restore, app data; then
argument arrays, no shell), F5 (strict CSP plan), then F4 and F6 (F6: re-hash on the next sign-in
and re-wrap the vault key, nobody locked out). Findings from sections 3 onward are placed in that
order when the round starts.

Ranked by what matters. "Not exploitable" means read and judged; it is dismissed in the scanner
with that reason in the fix round, not silently.

### Worth fixing

| # | Finding | Where | Diagnosis | Plan |
| --- | --- | --- | --- | --- |
| F1 | File read after a check, as root (CodeQL `js/file-system-race`) | `elevated/executor.ts` `readRegular` and the backup restore (lines 390, 573) | The root helper checks a path with `lstat` (a regular file, not a link), then reads it by name. If Hearth's account can write in that folder, it could swap the file for a link between the two steps and have root read another file. Needs checking which folders the catalog allows | Open once with `O_NOFOLLOW`, then `fstat` and read the same handle. Add a test that swaps the file between the steps |
| F2 | Hearth can run as root in Docker | `deploy/docker/entrypoint.sh` (`PUID=0` keeps root) | Against the rule "Hearth never runs as root" (section 7). Trivy and Semgrep flag the missing `USER` line; the drop to PUID:PGID itself is sound and tested | Refuse `PUID=0` with a clear message, or keep it only behind an explicit, documented setting |
| F3 | Windows: arguments go through `cmd.exe` unquoted (Semgrep `spawn-shell-true`) | `engine/runners.ts` line 345, and the same pattern in `agent/providers.ts` line 1607 (`needsWindowsShell`) | Only when the AI program is a `.cmd` shim. The chat text goes on stdin, so a message can't reach the shell; owner-set values in the arguments (persona instruction, model name) can, and spaces or `&` in them would also break the run | Start the shim's own Node script directly instead of the `.cmd`, or quote each argument for `cmd.exe`; test with `&` and quotes in the persona |
| F4 | No general rate limit on expensive routes (CodeQL `js/missing-rate-limiting`, 29) | `engine/service.ts`, `memory/routes.ts`, `pcs/routes.ts`, `premieres`, `app.ts` | All sign-in routes are throttled by Hearth's own `Throttle` (CodeQL does not recognise it). The rest need a session, so the risk is a signed-in device or a leaked access key hammering heavy work | A per-session limit on the heavy routes (`@fastify/rate-limit`), tested; then dismiss the sign-in ones with the reason |
| F5 | Content Security Policy allows inline script and style (ZAP, medium) | the server's security headers | Weakens the browser's protection if any injection is ever found | A strict policy with a per-response nonce and no `unsafe-inline`, planned first with custom and shared panels in mind (they run in their own sandboxed frames and must keep working). Plan written before any change |
| F6 | Password hashing cost below OWASP's minimum | `auth/crypto.ts` | See section 2 | See section 2 |
| F7 | Hearth's Caddy panel hides every visitor's real address | `admin/caddy-panel.ts` `siteEdits` (line 213), enshrined by `caddy-site-edits.test.ts` | Each site it adds to a Caddyfile gets `header_up X-Forwarded-For 127.0.0.1` and `X-Real-IP 127.0.0.1`, copying the style of the Caddyfile it was built on. Behind such a site every internet visitor looks like this machine. If the site points at Hearth itself, Hearth's home-only checks are switched off for the internet: pairing, TV sign-in, joining a PC, access keys and the AI tool endpoint become reachable (each still needs its code or key), and the per-address sign-in limit becomes the home one, so a stranger's wrong guesses can lock the owner out for a while. Behind it, other apps lose their own brute-force protection the same way. The owner's own Hearth address does not use these lines | Write plain `reverse_proxy` blocks (Caddy already sends the real address); keep the old lines only when editing a site that already has them, and say what they do. Test: a site added by the panel has no `header_up` lines |
| F8 | A proxy or tunnel that adds no X-Forwarded-For makes the internet look like home | `auth/network.ts` | A request from a home address with no forwarding header counts as home. Proxies that pass traffic on without that header (some tunnels and port forwarders) would make internet visitors look local | When a request from a home address names a public domain in `Host` (not an IP, `localhost`, `.local`, `.lan`, `.home.arpa` or a Tailscale name) and carries no forwarding header, count it as the internet; optionally, a "my proxy is at" setting. Tests for both |
| F9 | API answers carry no `Cache-Control` | `app.ts` onSend hook | See section 3 | Add `Cache-Control: no-store` to every `/api/` answer that set none (pictures keep their `private` lifetimes). Test over the route list |
| F10 | No warning when Hearth is reached from the internet | `auth/routes.ts` | Hearth knows when a request comes from the internet but never tells the owner. A forgotten router port or UPnP rule would go unnoticed | The first time a request arrives straight from a public address (no proxy), raise a finding: "Hearth was reached from the internet at <time>; if you did not set that up, close port N on your router." Test |
| F11 | Premium's browser-to-PC socket gets a session check but no Origin check | `pcs/routes.ts` `socketSession` (the hook Premium uses; Premium's code is not in this repository) | Whether Premium checks Origin can't be proven from here | Check Origin inside `socketSession` itself, so every user of the hook gets it. Test |
| F12 | An installed Hearth never updates its own Node.js | `deploy/get.sh`, `deploy/get.ps1` | Node 24 is fetched only when missing. A later Node security release (request smuggling and the like) never reaches an existing install unless the owner reinstalls | Hearth's updater compares `process.versions.node` with the newest Node 24 and refreshes its own copy (checksum checked) on the next update, or says so in Check my setup. Section 7 looks at how downloads are verified |
| F13 | This Hearth's in-process link key is compared with `===` | `auth/routes.ts:323`, `engine/service.ts:1392`, `pcs/routes.ts:554` | A random key made at start and sent only over this machine's loopback; timing it from outside is not realistic. Low | Use `sameSecret` like every other secret, for consistency |
| F14 | The Docker image carries an old Docker command line | `deploy/docker/Dockerfile` line 11 (`docker:27.5.1-cli`) | Trivy's image scan (now reaching the image) finds 31 high or critical advisories in the bundled `docker` program and 68 in the `docker-compose` plugin (old Go and libraries: 3 critical in Go's standard library and gRPC). Both are clients that talk to the local Docker socket, so most advisories (server-side gRPC, containerd) don't reach Hearth, but they fail the build and are free to fix | Move to a current `docker:<version>-cli` pinned by digest; Dependabot (Docker, added in #88) keeps it current after that |
| F15 | One AI-supplied name pattern can freeze Hearth (ReDoS) | `admin/host.ts` `search`, reached by the AI's find-by-name tool (`agent/tools.ts`) | See section 4: 5 wildcards took 21 seconds on one name, 6 run for minutes. Read-only tools run without approval, so a prompt-injected Ember could stop Hearth (section 6) | Match wildcards with a linear matcher (Node's `path.matchesGlob`, or a hand-written two-pointer match), or cap wildcards at 3. Test: the hostile pattern finishes in milliseconds |
| F16 | The War Room socket accepts 100 MiB messages | `engine/service.ts` line 1379 (`new WebSocketServer({ noServer: true })`) | Needs the owner's full session, so only a signed-in browser or a leaked cookie could send them. Low | Set `maxPayload` to what the War Room sends (a few MB). Test |
| F17 | 17 routes read their body by hand, without a strict schema | `app.ts` (home rows and layouts, Crucible hook and suggestions, Caddy site, Tinyauth password, Claude sign-in, storage names, catalog settings, discovery adopt), `admin/index.ts` (scopes) | Each takes named fields and turns them into strings, so nothing unexpected is used, but extra fields are not refused and lengths are not capped at the route | A zod `.strict()` schema for each; the route-walking test then sends an extra field to every route |

### Low risk, fix for tidiness

| Finding | Where | Diagnosis |
| --- | --- | --- |
| Certificate checks off (CodeQL, Semgrep) | `monitor/probes.ts:107` | The "is it up" probe sends nothing and reads nothing back but the status, so a fake certificate gains nothing. Dismiss with that reason |
| Certificate checks off | `apps/local-tls.ts:46` | Not off: the certificate is compared against a pinned key before the socket is used. False positive |
| Unencrypted WebSocket (Semgrep) | `pcs/member.ts:472` | Connects to Hearth on the same machine (127.0.0.1). False positive |
| `wildcard postMessage` (Semgrep) | `web/.../home/Overview.tsx:454, 462` | Needs a look: what is posted and to which frame. If only to Hearth's own frames, give the exact origin |
| Strip-tags and double escaping (CodeQL, 6) | `wizarr-admin.ts`, `wizarr-designs.ts`, `WizarrSetup.tsx`, `ersatztv.ts`, `audiobookshelf.ts`, `fake-pihole.ts` | Text taken from an app's HTML to show as plain text (React escapes it). Not exploitable as written; replace the regex stripping with a parser where it is cheap |
| Unanchored host checks (CodeQL, 17) | `BlueprintSection.tsx`, `blueprint/store.ts`, `grab-sources.ts`, `servarr-panel.ts`, `app-api.ts:109`, others; 5 in tests | Used to label things (which cloud a backup goes to, which indexer a release came from, whether a value looks like a webhook), never to decide trust. Anchor them anyway |
| `user-controlled-bypass` (CodeQL, 2) | `auth/routes.ts:358`, `apps/home-pin.ts:42` | The header only chooses between two checks, each of which verifies. False positive |
| Biased random (CodeQL, 2) | `auth/crypto.ts` codes | 32 letters divide 256 evenly, so there is no bias (tested). False positive |
| File checked then used (CodeQL, the other 20) | `engine/projects.ts`, `backup/crypto.ts`, `auth/keyguard.ts`, `db/client.ts`, others | Hearth's own files in its own data folder, as Hearth's own account; nobody else can swap them. Low; tidy with single-open where simple |
| Shell in the licence service's setup script | `services/hearth-licence/setup.mjs` | A maintainer's one-off setup script, not shipped |
| Supply-chain settings (Semgrep) | `pnpm-workspace.yaml`, `dependabot.yml` | No minimum release age for new package versions, no trust policy, no Dependabot cooldown. Worth turning on: a hijacked package version would then wait days before Hearth could pick it up |
| Android exported activity, plain sockets | `apps/android` | To review with the Android app (section 8): the forwarder is a local relay |
