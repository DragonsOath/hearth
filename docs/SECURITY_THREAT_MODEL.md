# Hearth threat model

What Hearth protects, from whom, what stops each attacker, and the test that proves it. Written
2026-12-20 with the security checklist (`docs/SECURITY_CHECKLIST.md`); open problems are named by
their number there (F1 to F27). Where a defence is an instruction to the AI rather than something
Hearth enforces, this page says so, as `docs/TRUST.md` does for owners.

## What is worth protecting

| Asset | Where it lives | Why it matters |
| --- | --- | --- |
| Apps' keys and passwords | Secure Vault: sealed with AES-256-GCM in Hearth's database; the key sealed by DPAPI (Windows) or in `vault.key`, owner-only (Linux, macOS) | Whoever has them controls the owner's apps |
| The owner's sign-in | Password (scrypt) or passkey; sessions as SHA-256 hashes; recovery key | Sign-in is control of Hearth, and through it the homelab |
| The homelab itself | Containers, Compose files, app settings, drives, reached through Hearth's tools and, on most installs, the Docker socket | Docker access is, in effect, control of the machine |
| Root | The optional admin helper (Linux), a fixed catalog of operations | Root is the whole machine |
| Backups and Lab Blueprint | Local backups; offsite backups (AES-256-GCM, `backup.key`); Lab Blueprint (age, recovery key shown once) | A stolen backup must not open the vault |
| Personal data | Media libraries, photos, who watches what, the home's addresses and names | Privacy, and what a shared panel or a public repository could leak |
| Hearth's own releases | GitHub releases, the Docker image, the installers | A forged update runs as the owner's account on every install |

## Who might attack, and what stops them

### 1. Someone on the internet

Can reach Hearth only if the owner put it behind a reverse proxy, tunnel or port forward.

| Defence | Proof |
| --- | --- |
| Home-only actions (setup, pairing, TV sign-in, joining PCs, access keys, the AI's tool endpoint) are refused unless the request provably comes from home, Tailscale or this machine; forwarding headers are believed only from a home address and read from the right | `auth/network.test.ts`; `app.test.ts` "behind anyone's reverse proxy ...", "security checklist: joining a PC, linking and pairing are refused from the internet, even signed in" |
| Sign-in is throttled per address from the internet, with a cap, so strangers can't lock the owner out at home | "guessing from the internet slows that address down and never locks you out at home" |
| Sessions are random, hashed, expiring, HttpOnly, SameSite Strict, Secure over https | Section 2 tests |
| Every route needs a session except health and the ways to sign in, decided by the matched route (default deny, #91) | "locks every API route except health and the ways to sign in", "an API address in another spelling gets the same checks as the plain one" (GHSA-rmh8-j68m-vf69, fixed in 0.116.1), "default deny: every route needs a session unless it is on the short public or keyed list" |
| No version of Hearth's dependencies with a known high advisory ships | `dependencies` job (`pnpm audit --audit-level high`), Trivy |

Open: F7 (Hearth's Caddy panel writes sites that make every visitor look local), F8 (a proxy
that adds no forwarding header), F10 (no warning when Hearth is reached from the internet), F12
(Node is never updated after install), F4 (no general rate limit for signed-in heavy routes).

### 2. Someone on the home network

Can reach Hearth's port directly if the owner opened it to the home network.

| Defence | Proof |
| --- | --- |
| The same sign-in, sessions and throttling; nothing is open without a session | Section 2 tests |
| Pairing and join codes are 40-bit, single-use (claimed in one database step), 10 or 30 minutes | "Add a device: a one-time code signs a device in, once", "a one-time code sent twice at the same moment signs in only once" |
| Secrets compared in constant time | `auth/crypto.test.ts` "compares secrets in constant time" |
| A forged `X-Forwarded-For` can only make a request look more like the internet, never less | `auth/network.test.ts` "can't be fooled by an address the client wrote itself" |

Open: F13 (one in-process key compared with `===`, low).

### 3. A malicious website the owner visits

Runs scripts in the owner's browser, which is signed in to Hearth.

| Defence | Proof |
| --- | --- |
| Every request that changes something must carry Hearth's own `Origin`; the session cookie is SameSite Strict; bodies are JSON | "security checklist: every route that changes something refuses a page on another site, even signed in" (over 100 routes) |
| No CORS access for any other site | "security checklist: no other site is given CORS access, for reads or a preflight" |
| WebSockets check `Origin` and the session | "a home tablet can't open the War Room's live connection or a terminal" (other site 403, no session 401), `speaker-relay.test.ts` |
| No other site may frame Hearth (clickjacking on approve buttons) | "every response says no other site may frame Hearth" |

Open: F5 (no strict Content Security Policy for scripts and styles), F11 (Premium's browser to PC
socket checks the session but not `Origin`), F9 (API answers carry no `Cache-Control`).

### 4. A malicious or careless panel

A custom panel the owner installs, or a shared design from someone else.

| Defence | Proof |
| --- | --- |
| A panel reads only through the broker, GET only, with Hearth adding the credential; it never sees a key | `panels/service.test.ts` "a code panel: its page, fixed reads for it, reads on demand and actions only as declared", "drafts with reads through the broker (GET only ...)" |
| A panel's actions are only those it declares, and each is a plan the owner approves | same file, "refuses placeholders and actions outside code panels ..." |
| Network and security apps and infrastructure can't be panel targets | "builds on Hearth's own app panels, but refuses network and security apps and infrastructure" |
| A shared design is checked for addresses, names, ids and keys, and the owner reviews the exact preview | `panel-contribution.test.ts`, "needs Premium and its agreement, and sends only on approval" |

Open: F26 (the code panel's page and its browser sandbox are in the Premium add-on, not provable
here).

### 5. A prompt-injected AI

Text Ember reads (a web page, an app's data, a log line, a file name, a shared panel, a torrent
name) tells it to do something the owner didn't ask for.

| Defence | Proof |
| --- | --- |
| Through Hearth's tools, every change is a plan the owner approves, bound to a fingerprint and re-checked at approval and when it runs | "never happens for the AI or an access key without a plan you approve", "a changed proposal needs a new approval", "re-checks the policy when you approve" |
| The AI's Hearth tool can never approve, reach the vault, sign-in, keys or its own permissions, even encoded or through another PC | "hearth_api: Ember uses Hearth itself ..., never sign-in, the vault or approvals", "hearth-api-call: ... never its own permissions", `ember-does-it.test.ts` |
| The AI never receives a vault value; the broker adds it on the way out | "security checklist: a vault value never reaches the log, an error, the AI or a screen" |
| app_api reaches only the app's own address | `app-api.test.ts`; Ember's browser refuses this machine and the home network (`browser/manager.test.ts`) |
| Protected systems need a fresh "it's you" | `build/service.test.ts` "Docker and Tailscale are protected steps ..." |
| "Look only" runs read only, enforced by the AI program's own tool list | "look only: 'don't change anything' refuses every plan and change, and runs read only" |

**Not enforced by Hearth today:** the AI's own shell. In the War Room and in Lair conversations
Claude Code and Codex run with their own shell, without permission prompts, as Hearth's account.
What they ask first is an instruction they follow, not a lock (`docs/TRUST.md` says so). An
injected AI could run commands, use Docker, read other apps' keys from their files, send data out,
and reach Hearth's own files through commands Claude Code's deny rules don't recognise. This is
the largest open risk: F20, with F21 (not every agent carries the same deny rules), F15 (one
AI-supplied pattern can freeze Hearth), F22 (the ask level is not audited) and F23 (reading tools
not proven read-only).

### 6. Someone with a copy of a backup or the database

| Defence | Proof |
| --- | --- |
| Vault values are sealed; the key is not in the database or any backup | "keeps secret values out of everything it shows or stores in the clear", "restores on a new machine from a backup and the saved vault key" |
| Offsite backups are encrypted and only the backup key opens them | "encrypts each backup for the other machine, and only the backup key opens it" |
| Passwords are scrypt hashes, sessions SHA-256 hashes | `auth/crypto.test.ts` |
| Files are owner-only on Linux and macOS | `security-files.test.ts` |

Open: F6 (scrypt cost below OWASP's minimum), F18 (GCM tag length not fixed).

### 7. Someone who controls a release or the update path

| Defence | Proof |
| --- | --- |
| Releases carry GitHub build provenance attestations | `release.yml` |
| Installers check checksums (Linux: Node and Hearth; Windows: Node) | `deploy/get.sh`, `deploy/get.ps1` |
| Premium packages are signature-checked before they are unpacked | `premium/package.ts`, `premium.test.ts` |
| Scanners on every pull request and every Monday | `.github/workflows/security.yml` |

Open: F24 (no signature check on Hearth's own installs and updates; the updater runs the main
branch's installer), F14 (the image's old Docker command line), no SBOM yet.

### 8. Hearth itself as root

| Defence | Proof |
| --- | --- |
| Installers refuse root; services run as the owner's account | `install-script.test.ts` "refuses to install for root, even as a dry run"; `docker-image.yml` checks uid 99 |
| Root work goes only through the admin helper's typed, signed, single-use operations | `elevated/executor.test.ts` |

Open: F1 (the helper's check-then-read race), F2 (`PUID=0` keeps Hearth root in Docker), F3
(Windows `.cmd` arguments through `cmd.exe`).

## What is out of scope

The apps Hearth manages (their own security is upstream's), the owner's reverse proxy and router,
and the AI's judgement inside a plan the owner approved.
