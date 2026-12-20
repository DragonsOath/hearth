# Security checklist

Where Hearth stands on each security promise, and the proof. Every item is **PASS** (with the
code and the test that proves it), **FIXED** (with the pull request), or **GAP** (with a plan).
Nothing is marked PASS on judgement alone: it needs a test or a scanner run.

Sections 1 and 2 were checked first (2026-12-20, PR #88). Sections 3 to 9 follow.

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
| Trivy on the install script and images | FIXED (#88) | `trivy` job: the repository (installers, Dockerfile, compose files, lockfile; vulnerabilities, secrets, misconfigurations) and the built Docker image. First run: 25 high in the voice pack's own lockfile (sharp and tar), and the Dockerfile has no `USER` line. Neither is reachable (below); both are scoped to their file in `.trivyignore.yaml` |
| OWASP ZAP baseline + API scan | FIXED (#88), API scan GAP | `zap` job: a throwaway test copy with sample data, claimed with its own setup code so ZAP scans signed in; gate `.github/scripts/zap-gate.py` (a high-risk alert fails). First run: passes, no high-risk alert. Medium: the Content Security Policy allows inline scripts and styles and has a wildcard directive. Low: no Permissions-Policy or cross-origin isolation headers, one private address shown. ZAP reached only 11 addresses (the app is one page that loads its views with scripts), so this scan is thin; section 3 covers headers properly. GAP: ZAP's API scan needs an OpenAPI description, which Hearth does not have. Plan: generate one from the server's route list (`app.apiRoutes`) in a build step, then run `zap-api-scan.py` against it |
| Fix every current finding or write down why not | See below | |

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

## Scanner findings to fix (diagnosed 2026-12-20, not yet fixed)

Ranked by what matters. "Not exploitable" means read and judged; it is dismissed in the scanner
with that reason in the fix round, not silently.

### Worth fixing

| # | Finding | Where | Diagnosis | Plan |
| --- | --- | --- | --- | --- |
| F1 | File read after a check, as root (CodeQL `js/file-system-race`) | `elevated/executor.ts` `readRegular` and the backup restore (lines 390, 573) | The root helper checks a path with `lstat` (a regular file, not a link), then reads it by name. If Hearth's account can write in that folder, it could swap the file for a link between the two steps and have root read another file. Needs checking which folders the catalog allows | Open once with `O_NOFOLLOW`, then `fstat` and read the same handle. Add a test that swaps the file between the steps |
| F2 | Hearth can run as root in Docker | `deploy/docker/entrypoint.sh` (`PUID=0` keeps root) | Against the rule "Hearth never runs as root" (section 7). Trivy and Semgrep flag the missing `USER` line; the drop to PUID:PGID itself is sound and tested | Refuse `PUID=0` with a clear message, or keep it only behind an explicit, documented setting |
| F3 | Windows: arguments go through `cmd.exe` unquoted (Semgrep `spawn-shell-true`) | `engine/runners.ts` line 345 | Only when the AI program is a `.cmd` shim. The chat text goes on stdin, so a message can't reach the shell; owner-set values in the arguments (persona instruction, model name) can, and spaces or `&` in them would also break the run | Start the shim's own Node script directly instead of the `.cmd`, or quote each argument for `cmd.exe`; test with `&` and quotes in the persona |
| F4 | No general rate limit on expensive routes (CodeQL `js/missing-rate-limiting`, 29) | `engine/service.ts`, `memory/routes.ts`, `pcs/routes.ts`, `premieres`, `app.ts` | All sign-in routes are throttled by Hearth's own `Throttle` (CodeQL does not recognise it). The rest need a session, so the risk is a signed-in device or a leaked access key hammering heavy work | A per-session limit on the heavy routes (`@fastify/rate-limit`), tested; then dismiss the sign-in ones with the reason |
| F5 | Content Security Policy allows inline script and style (ZAP, medium) | the server's security headers | Weakens the browser's protection if any injection is ever found | Section 3: move inline scripts to files or hashes, drop the wildcard |
| F6 | Password hashing cost below OWASP's minimum | `auth/crypto.ts` | See section 2 | See section 2 |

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
