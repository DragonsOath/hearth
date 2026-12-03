# Engineering notes

How Hearth is built, why, and what we know is not right yet. Written for a developer who wants to
install it, read the code, or argue with a decision. Disagreement is welcome: open a discussion or
an issue. Where a weakness is known, it is listed here with what we're doing about it, rather than
left for you to find.

Hearth is built by one self-taught developer with a lot of help from AI agents (Claude Code and
Codex). [CLAUDE.md](../CLAUDE.md) holds the rules those agents work under, and every change goes
through the same checks as anyone's: type checks, lint, unit tests, a build, and browser tests.

- [Production-readiness review, 2026-12-01](#production-readiness-review-2026-12-01)
- [Decisions and their trade-offs](#decisions-and-their-trade-offs)
- [Known technical debt](#known-technical-debt)
- [Open investigations](#open-investigations)
- Related: [TRUST.md](TRUST.md) (what the AI can and can't do), [RESTORE.md](RESTORE.md)
  (backups and recovery), [DEVELOPMENT.md](DEVELOPMENT.md) (running it, tests),
  [SECURITY.md](../SECURITY.md) (reporting a vulnerability).

## Production-readiness review, 2026-12-01

A review of security, reliability, maintainability and documentation, done by reading the code
end to end in parallel passes and then checking every claim before acting on it. **Verified**
means the code path was read in full or the behaviour reproduced (usually as a failing test that
the fix then passes); **suspected** means the pattern looks risky but wasn't confirmed.

### Fixed

| Area | Finding | Evidence |
|---|---|---|
| Security | Behind any reverse proxy other than the developer's own Caddy, internet requests looked local: first-time setup, pairing, access keys and the AI tool endpoint were reachable from the internet. Now fails closed: a request is from the internet unless every address it passed through is home, Tailscale or loopback (`auth/network.ts`). | Verified; tests for Nginx Proxy Manager style, spoofed and Cloudflare tunnel requests |
| Security | A paired home tablet's session could open the War Room's live connection and its terminals: WebSocket upgrades skip the request hook that limits tablets. Socket handlers now require a full session (`auth/limited.ts`). | Verified; test opens real sockets |
| Security | Claude Code could read Hearth's own database, keys and backups (it runs as the same user). Deny rules now cover them in every mode, Full access included. | Verified by reading; enforcement is Claude Code's (documented: deny rules apply in every mode) |
| Security | Changing or recovering the password signed nobody out. Now other sign-ins end; recovery ends every session. | Verified; test |
| Security | War Room previews served `.env` and other secrets inside a project, followed symlinks out of it, and answered from the internet. | Verified; test |
| Security | No clickjacking protection; sibling apps on the same domain could frame Hearth. Standard security headers added. | Verified; test |
| Security | 1 critical and 9 high dependency advisories (`pnpm audit`); the reachable ones (`ws`, the MCP SDK, `zod`) included. All high and critical cleared. | Verified by `pnpm audit --prod` |
| Reliability | Updates changed the database one way only: a failed update put the old app back on a database it might not read. A copy is now taken before migrating and restored with the app. | Verified; test |
| Reliability | A plan step that threw (rather than failing) left the job "running" forever and never undid earlier steps. | Verified; test |
| Reliability | A failed readable export failed the whole backup; hourly retries then piled full copies onto the disk with nothing pruned. Retention also counted files, so repeated "Back up now" deleted the daily history. | Verified; test |
| Reliability | A failed second backup copy was never raised. | Verified |
| Reliability | `/api/health` answers 200 with `"down"` in its body when the database fails; installers and Docker only looked at the code, so a broken update counted as healthy. | Verified; checked against a real and a simulated response |
| Reliability | The manual-download sorter's minute runs could overlap; a missing update launcher crashed the process; Windows overwrote its logs on every start. | Verified |
| Recovery | No end-to-end restore procedure, and no test that secrets open again after a restore. [RESTORE.md](RESTORE.md) and a test. | Verified |
| Docs | The README claimed the AI gets "never a raw shell" and Hearth "never has admin rights"; neither was accurate. [TRUST.md](TRUST.md) now says what is enforced, what is only asked of the AI, and what can't be stopped. | Verified |
| Supply chain | Actions pinned by tag; no dependency updates. Now pinned by commit, with Dependabot. | Verified |
| CI | Browser tests, Windows and upgrades were never tested in CI. Now nightly. | Verified |

### Accepted, with the reason

| Finding | Why it stays |
|---|---|
| Codex isn't covered by the secret-folder deny rules (its read-only sandbox blocks changes, not reads). | Codex has no per-path read rule to use. Said plainly in TRUST.md; the vault still never gives the AI a secret's value. |
| A script the AI writes and runs can read anything your account can. | That's what running as your account means. The fix is a separate OS account for Hearth, which is in debt below. |
| Ember's browser can be pointed at home-network addresses (and DNS rebinding could get past its private-address check, suspected). | Reaching your own apps is its job, and in Full access the AI already has a shell. The check matters only in look-only mode. |
| On Windows, `shell: true` runs Claude Code's `.cmd` shim with the owner's persona text in its arguments (suspected injection). | Only the owner can set that text, on their own machine. Listed under investigations to remove anyway. |
| The setup code in the PC-join routes isn't throttled. | 40-bit code, before setup only, home network only. |
| 16 moderate and 5 low advisories remain, all inside the MCP SDK's Express and Hono helpers (`ip-address`, `qs`, `hono`, `@hono/node-server`), `@fastify/static`'s `glob`/`minimatch`, and `fast-uri`. | None of the affected functions are called with outside input. Dependabot will pick up fixes as they're released. |

## Decisions and their trade-offs

**One process, SQLite.** Hearth is one Node.js process with an SQLite database (Node's built-in
`node:sqlite`, so no native modules: the same build runs on Linux, Windows, x64 and arm64). A homelab
has one owner and a handful of devices; a database server would be more to install, back up and
break. The cost: database calls are synchronous on the main thread, so a very slow query blocks
everything. Transactions are run one at a time through a queue (`db/tx.ts`), so two requests can't
interleave inside one, and backups use `VACUUM INTO`, which doesn't stop the app.

**Hearth listens on 127.0.0.1 by default.** Reaching it from other devices is a choice the owner
makes (the installer asks, or a reverse proxy, or Tailscale). Anything from the internet can only
sign in; setup, pairing and keys are home-network only.

**The AI is the real Claude Code, Codex or Ollama, not a restricted copy.** The owner's decision:
limits come from what Hearth controls (the vault, plans, the admin helper, deny rules, the kill
switch), not from crippling the AI. [TRUST.md](TRUST.md) is the honest account of what that means.

**Root only through a fixed list.** The optional admin helper runs as root and accepts only typed
operations with a single-use, 15-minute approval signed by Hearth, and has no shell
([ELEVATED_EXECUTOR.md](ELEVATED_EXECUTOR.md)). Hearth itself never runs as root.

**Secrets in tiers.** Protected secrets open only with the owner's password or passkey;
background ("automation") secrets open unattended with a key kept beside the data (`vault.key` on
Linux and Docker, Windows DPAPI for the account on Windows). Unattended use is the point of a
homelab admin; the trade-off is that a stolen data folder *with* its key folder opens background
secrets, which is why the key folder can live elsewhere (`DC_KEY_DIR`).

**User-level services, Linux first.** The Linux installer makes a systemd user service, the
Windows one a sign-in task; neither needs administrator rights. Linux is the main target and is
what the developer runs every day; Windows installs and runs, but building a homelab from scratch
there only plans. Docker and Unraid are supported through an image and a template.

**Stand-ins for every app, shipped in the bundle.** Tests talk to hand-written stand-ins
(`apps/server/src/apps/fake-*.ts`, about 18,000 lines) so the whole suite runs in minutes with
nothing installed, and the browser tests run against the real built server with `DC_FAKE_*`
switches. That is why they ship: the browser tests exercise the bundle users get. They do nothing
unless those test switches are set. Stand-ins encode beliefs about each app's API, so 40
real-app tests exist to check them against real instances; they run by hand ([DEVELOPMENT.md](DEVELOPMENT.md)).

**Licence: free for home use, source available (PolyForm Noncommercial).** The developer wants the
community to use and read it freely and doesn't want others selling it. It isn't OSI open source
and isn't described as such. One paid package (Premium) adds multi-PC linking and extras.

**Public history starts at the public release.** The repository went public as a fresh history
(the earlier commits carried personal details). The reasoning from before then is kept in
[docs/history](history) and [docs/design](design).

**Names.** Hearth was first called Dragon Control. Settings keep the `DC_` prefix, the database is
still `dragon-control.db` and the workspace packages are `@dragon-control/*`, because renaming
them would break every existing installation for no user benefit.

## Known technical debt

Listed so it is a choice, not an accident. Roughly in the order we'd tackle it.

| Debt | Why it's like this | What fixing costs |
|---|---|---|
| `apps/server/src/app.ts` is about 7,700 lines: `buildApp` registers some 210 routes in one function. `agent/tools.ts` (about 5,800) holds tool definitions with prompt text up to 18,000 characters on one line. | One closure gives every route the shared services without wiring, which made fast iteration easy. | Mechanical: move routes into `register*Routes(app, deps)` modules per area (seven already exist), and prompts into template files. Low risk, because the HTTP layer is covered by `app.test.ts`; many small pull requests. |
| About 425 places swallow an error (`.catch(() => undefined)`), and lint doesn't check for promises nobody awaits. | Most are deliberate best-effort reads (a service that's down shouldn't break a page). | Add a small `logAndIgnore(where)` helper and type-aware lint rules, then go through them. |
| No way to download logs and diagnostics for a bug report. | Not built yet. | A "Download diagnostics" button: recent log, versions, health, migration state, backup status, secrets left out. |
| Off-machine backups aren't on by default and can't be set up from the UI (only `DC_OFFSITE_NAME`), and the only fetch script is for Windows. In Docker, keys, data and backups share one volume. | Built first for the developer's own two machines. | Set up from Settings, a Linux fetch script, and a standing "no copy off this machine" notice. |
| Windows: Hearth isn't restarted if it crashes, doesn't run when nobody is signed in, and the control script is only written on first install (so fixes to it don't reach existing installs). | A sign-in task needs no administrator rights; a true service does. | A watchdog with a "stopped on purpose" marker so it never races an update, and rewriting the control script on update. Needs testing on real Windows machines first. |
| Windows: background secrets are sealed to the account (DPAPI) and can't be moved to another machine. | DPAPI is the standard place for an unattended key on Windows. | A one-time export of the key after confirming it's you, and an import that re-seals it. |
| If `vault.key` is missing at start, Hearth makes a new one without saying so (a restore without the key then loses background secrets quietly). | Created on first run by the same code. | Only create it on a new database; otherwise refuse to start background work and say the key is missing. |
| The recovery key stays valid after it's used. | Showing a new one needs a screen for it. | Rotate it after a recovery and show the new one once. |
| Default port: 7400 for the server, Docker and development; 7600 for the one-line installers. Layout copy assumes 7600 when no port is typed. | Historical; the installers moved off the development port. | Pick one in the next breaking release, or always ask for the port. |
| Small helpers (`gb`, `num`, `ago`...) are written more than ten times each, some with different units. | Each integration was written on its own. | Move them to `packages/core` and use them everywhere. |
| E2E projects use long hand-written lists of spec names, so a new spec missing from a list would never run. | Splits desktop, mobile and special servers. | Invert to exclude lists, or a check that every spec belongs to a project. |
| No test coverage numbers. | Not set up. | Vitest coverage in the nightly job. |

## Browser tests failing on main

A full browser run of unchanged `main` on 2026-12-01 (Windows, one worker): 905 passed, 12 failed,
100 skipped. These failed before the readiness work and still fail after it; nothing in that work
added a failure (one it did add, a test leaving an AI connected, was found and fixed). They are
known, not accepted: browser tests only run nightly, which is how they went unnoticed.

| Test | Cause | Basis |
|---|---|---|
| Onboarding walks all seven steps (desktop, mobile) | Counts this machine's real drives in the PC step, so the expected number depends on the computer running it. | Verified (expected 10, found 11) |
| Premium: access, codes, redeem (desktop, mobile) | The launch-price text depends on today's date, and the date has moved past the one the test was written for. | Verified (text differs) |
| Seeding rules; Seerr Discover season packs (desktop) | Pass alone, fail in the full run: an earlier test leaves a service the later one expects missing ("No such service"). | Verified as order-dependent; the test responsible isn't found yet |
| Workspace plans (desktop, mobile) | Fails alone too: the plan ends "Not allowed" instead of running. | Verified failing; cause not investigated |
| Chat pictures and Settings (mobile) | Fails alone too, mobile only. | Verified failing; cause not investigated |
| Curator: Ember suggests, mark it watched, Players (mobile) | Pass alone; fail when run after the other Jellyfin, Plex and Emby specs. Same result on `seerr-quality` without the First-Watch Quality branch. | Verified as order-dependent (2026-12-02); the test responsible isn't found yet |
| Command center closes back to the hub (desktop) | The address keeps an empty `?panels=` after closing; either the app or the test's expectation is out of date. | Suspected |
| Vault renders accessibly, calm and attention (mobile) | Times out on mobile only. | Suspected (slow page, or a check waiting for something that never appears) |

The fix is to run the browser suite on every pull request that touches the web app, once these
pass, so it can't drift again.

## Open investigations

Things that look wrong but need confirming before changing:

- First-Watch Quality (the Crucible, 12-02) is tested against stand-ins built from Radarr's,
  Plex's, Jellyfin's and Seerr's documented APIs, not yet against real ones. To confirm before
  release: that `ManualImport` with `importMode: auto` puts a smaller copy in place over a bigger one
  (Radarr's manual import builds its decision without the upgrade check, so it should); that a
  download turned down only as "not an upgrade" shows as `importBlocked`; and that Plex history's
  `accountID` matches `/accounts` on a server with shared users. The bigger copy is removed by Radarr
  at import, into its recycle bin, before Hearth's after-import check (quality, size, sound, running
  time); so automatic shrinks need a recycle bin, and without one each shrink waits for approval.
  People are matched across Plex, Jellyfin and Seerr by name; different names for the same person
  count as different people (the safe direction: a movie is kept longer, never shrunk early).
- `get.sh`: a failure after the service stops but before the health check (a full disk while
  writing the unit file) may leave Hearth stopped; a `trap` that restores the previous version is
  the likely fix.
- Ember's browser: check the address Chrome actually connected to, not only the one looked up first
  (DNS rebinding).
- Run Claude Code's `.cmd` shim on Windows without `shell: true`.
- File manager: apply the secret-name and inside-the-drive checks to the resolved path of a symlink,
  not only the name requested.
- Passkeys: the WebAuthn origin is taken from the request; store the origin a passkey was made on and
  compare against that.
- Config edits: a file whose owner can't be kept (`chown` failing) is written anyway; it should
  warn in the step's result.
