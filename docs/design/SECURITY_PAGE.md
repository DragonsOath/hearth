# One Security page (Settings > Security)

Status: design (owner's brief 12-21). Follows docs/design/NATIVE_PANELS_UX.md. Free core feature.

## Shape

1. **The dial** at the top: **Relaxed**, **Balanced** (default), **Strict**. One tap sets every row
   below. Changing any single row shows **Custom** (the dial remembers which preset it started from).
2. **One row per setting**: what it is now, one plain line on what that means, a **Recommended**
   tag on the Balanced choice, and the control. Settings that live elsewhere today move here; their
   old places link to this page instead of keeping a second copy.
3. **Always on**: protections that can't be turned off, each with a one-line reason.
4. **Guardrails**: any change needs the passkey or password again (recently verified) and is written
   to the audit trail. Ember can explain a row and recommend a change in chat, but its tools can
   never change one (`/api/security/*` is on Ember's never list): an AI never decides its own
   permissions. Status colours keep their meaning; plain English; no em-dashes.

## Rows and what each preset sets

| Row | Today | Relaxed | Balanced | Strict |
| --- | --- | --- | --- | --- |
| **Updates** | Update now (manual), stable channel, attestation checked (F24) | Easy: checked, update on tap | Easy | Careful: a release is offered only 3 days after it is out, with what changed shown first |
| **What Ember does on its own**, per area (containers, media servers, downloads, storage...) | `autonomy_default` and per-area autonomy | Fix small things | Ask before fixing (today's default) | Diagnose only |
| **Ember's commands** (F20) | the "asks" level | Risky steps only | Every change (today's default) | Every change |
| **Full access** | Free level, no timer | Allowed, turns itself off after 8 hours | Allowed, off after 1 hour | Not allowed |
| **Sign-in: passkey** | Optional | Optional | Optional | Required (password sign-in only with the recovery key) |
| **Sign-in: lockout** | 5 wrong tries, then a pause | Standard | Standard | Strong (3 tries, longer pause) |
| **Sign-in: stay signed in** (a remembered device, extended while used) | 90 days (`REMEMBER_DAYS`) | 90 days | 90 days | 7 days |
| **Remote access** | Home network or this machine (installer question), Tailscale when joined | Home and Tailscale | Home and Tailscale | Home only |
| **Invite links** (Shared Vault joins, once that branch lands) | fixed per feature | 7 days | 24 hours | 1 hour |
| **Vault: what Hearth may use on its own** | app keys yes; protected entries need unlocking | App keys and logins | App keys; logins need unlocking | Only the keys monitoring needs; everything else needs unlocking |
| **Names used at home / My proxy's address** (F8) | new | not set by presets (facts about the network, not a strength) | | |
| **Browser protection** (F5) | strict policy reported | Reported | Reported | Reported (enforced for everyone in step two; then it moves to Always on) |

Sign-in codes for a device (10 minutes) and a new PC (30 minutes) stay as they are at every preset: they are already shorter than any invite choice.

Internet access is never set by a preset: choosing it is its own row action with a clear warning.

## Always on (can't be lowered)

From the brief:
- **Every update is checked** against GitHub's build attestation before it runs (F24).
- **Ember's own account**: Ember's commands run as an account that can't read Hearth's keys or use
  Docker directly (F20 part B, once built).
- **The AI never sees secrets**: vault values never reach any AI.
- **Protected systems** need the owner's confirmation.
- **Approvals are never bypassed.**

Recommended additions (already true in code, worth stating):
- **Administrator steps need your passkey** (F31), on top of your approval.
- **Ember's commands are checked by Hearth** (F20 part A): the level is a row, the check itself isn't.
- **Hearth's own files are off limits to Ember**: its data, keys and backups, at every level.
- **Hearth never runs as root** (F2).
- **The audit trail can't be turned off or edited** from Hearth.
- **Passwords are stored at OWASP's recommended cost** (F6).

## Build order

1. Server: one `security` settings object (defaults = Balanced), `GET /api/security` (rows, current
   values, which preset they match), `PUT /api/security` (one row or a preset), both behind recent
   verification, audited, refused for access keys and Ember. Each row's enforcement where it lives
   (updater, autonomy, the command gate, sign-in, invite codes, the vault).
2. Web: the page per NATIVE_PANELS_UX.md, the old settings spots linking here.
3. Tests: each preset sets the right values; one change shows Custom; re-verification required;
   Ember's tools can't change a row; Always-on items can't be lowered; an e2e for the page.
4. HEARTH_FOR_AI.md (under 12,000 characters), HEARTH_MANUAL.md, features.ts.
