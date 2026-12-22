# Shared Vault: what faces the internet, and why it is safe enough

For the security checklist (sections 3 and 8) and the pull request. Written 2026-12-21 after an
independent read-only review of the invite server, the tunnel and the keys.

## What the tunnel reaches

Only two things, on the owner's own Cloudflare account. Hearth itself is never one of them.

- **The invite server.** A separate small Fastify server on 127.0.0.1
  (apps/server/src/vault/join-server.ts), with only the routes below.
- **Immich**, at the photos address. Phones upload there, so Immich's own web app is on the
  internet too (accepted: owners keep Immich updated).

| Route | Who | Limit |
|---|---|---|
| GET /join/:token | anyone with the link (page, or JSON for Hearth Camera) | 60 per 10 min per client |
| POST /join/:token/accept | Hearth Camera, once per invite | 10 per 10 min per client (all non-GET) |
| POST /join/:token/iphone | the invite page's own form, once per invite | as above |
| GET, POST /vault/folders | Hearth Camera, Bearer app key | as above; 10 folders a day per person |
| GET, PUT /vault/folders/:album/people | the person who made that folder | as above |

**Client** is cf-connecting-ip only when the Host is the tunnel's own name, otherwise the socket
address. IPv6 is counted by its /64. The limiter stops taking new clients past 50,000 in a window.

**Host check:** only the invite address the owner set up, from Hearth's own settings (DNS
rebinding).

**Every page** is sent with `no-store`, `no-referrer`, `nosniff`, `DENY` framing and a nonce CSP.
The iPhone sign-in page is the only one with a script (the Copy buttons).

## Secrets

- **Invite tokens:** 32 random bytes, kept as SHA-256, shape-checked before lookup, single use.
  The use is re-checked once the join holds the invite.
- **Hearth Camera's app key:** 32 random bytes, kept as SHA-256 (vault_app_keys). It is not an
  Immich key.
- **Phone Immich keys:**
  - Android: VAULT_APP_PERMISSIONS, held only by the phone (keystore-encrypted).
  - iPhone: Hearth keeps a VAULT_IPHONE_PERMISSIONS key (read albums, add to them) in its secret
    store.
- **Joining again** (a new or lost phone) cancels the older key of the same kind, in Immich and in
  Hearth.
- **Removing a person** first cancels every key Hearth made for them (a fresh random password,
  sign in once, delete, sign out), then deletes the account. If the cancel fails, nothing is
  removed and the plan says so.
- **Passwords:** random and never kept. On an iPhone the person's own Immich password is shown
  to them once. They have a full Immich account; the page says so.
- **Errors:** only Hearth's own fixed refusals reach the internet. The rest go to Hearth's log
  without the address, which carries the token.

## What a person can do through the folder routes

- See the folders they are in.
- Make a folder from one they are in. It is shared with the same people, and names are cleaned
  of control and direction characters.
- For folders they made: choose people from those they already share a folder with. They stay in
  themselves.

Album ids from a request reach Immich only after matching a folder Hearth recorded. Hearth's admin
key never acts on an id a caller chose.

"Who can see this" changes only people in Shared Vault. Anyone else in the folder (someone the
owner added in Immich itself) is shown as fixed and always kept.

### An exception to "approvals are never bypassed" (confirmed by the owner on 2026-12-21)

The camera's **+** and **Who can see this** change Immich straight from the internet, with no plan
for the owner to approve. Every other Shared Vault change in Immich is a plan the owner approves.

Why this is allowed:

- **The owner already said yes.** They invited this person into Shared Vault, and the spec lets
  anyone in the vault start an event folder. Asking the owner to approve each new folder from a
  phone at a party would make the camera unusable.
- **It can only share among people who already share.** A new folder copies the people of a
  folder the person is in. "Who can see this" works only on folders that person made, and only
  with people they already share a folder with. Nobody new gets in, and nothing of the owner's is
  touched.
- **It adds, never deletes.** No photo, album or account is removed. Taking someone out of a
  folder the person made only stops them seeing it; their own photos stay in their library.
- **It is capped and recorded.** 10 new folders a day per person, one at a time, and each change
  is in the audit log with who did it from Hearth Camera.

If the owner wants these to wait for approval instead, they would become plans the owner approves
in Hearth, and the camera would show "waiting for the owner".

## What the owner's plans may touch

Folder plans (rename, cover, delete, people in or out) act only on a folder Hearth recorded for
that Immich. Space and removal act only on someone who joined Shared Vault and wasn't removed.
Both are checked when the plan is made and again when it runs, so an approved plan never reaches
the owner's other albums or another account on the same Immich.

Copies for Studio and the TV never replace a file already on the drive. A name already there,
written by Hearth or not, gets the next free name.

## Invites and outside access

- **An invite needs outside access first.** The token is never kept, so an invite made before its
  address existed could never show its link. Hearth refuses to make one until then.
- **Setting up outside access** records what it made on Cloudflare before any step that can fail.
  A setup that stops part way is kept as "partly set up". Invite links stay off, and **Turn off**
  removes what was made.
- **Turning it off** forgets the tunnel only once Cloudflare no longer lists it. Otherwise it stays
  "partly set up", so trying again finishes the job.
- **The invite page's own errors** go to Hearth's log. The internet only sees a fixed message.

## Accepted risks and known limits

- A local program that fakes both the Host and cf-connecting-ip can dodge the rate limit. Tokens
  are 256-bit.
- Someone who takes over the owner's Cloudflare account could route a name to Hearth's main
  server. It still counts as the internet (cf-connecting-ip, or the public X-Forwarded-For), so
  PRIVATE_ONLY holds.
- A folder name a person can't see can be probed by trying it (409 against a new folder). Names
  only.

## Still to check on a real Immich

- That a key cancelled this way gets 401 at once. Removal no longer relies on Immich's soft delete
  for this.
- Immich's album sync on a real iPhone.
