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
Two pages have a script, each only its own (the nonce): the iPhone sign-in page (the Copy
buttons), and the Android invite page, where **Download Hearth Camera** also copies the invite
link to the clipboard so the app finds it after installing. Every other page runs no script.

## Secrets

- **Invite tokens:** 32 random bytes, kept as SHA-256, shape-checked before lookup, single use.
  The use is re-checked once the join holds the invite.
- **Hearth Camera's app key:** 32 random bytes, kept as SHA-256 (vault_app_keys). It is not an
  Immich key.
- **Phone Immich keys:**
  - Android: VAULT_APP_PERMISSIONS, held only by the phone (keystore-encrypted). Since round two
    it also reads and writes the folder's activity (likes and comments: activity.read, .create,
    .delete, .statistics) and reads profile pictures (userProfileImage.read), for the viewer.
    Immich limits each of these to the albums the person is in. Older keys lack them; the app
    says a new invite turns likes and comments on.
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
- **Never taking an address already in use.** Cloudflare's own records are checked when the plan
  is made and again when it runs. A wildcard (`*.domain` to the home address) gives every name an
  answer without a record of its own, so each name is also looked up over public DNS (1.1.1.1 and
  8.8.8.8, never the home's own resolver) and asked over HTTPS what answers there (only a page
  title or server name is kept, at most 60 characters, shown only to the owner). A name that
  answers, or is covered by a wildcard, is shown in the setup form in plain words, and the plan
  uses it only if the owner ticks **Use <that name> anyway**. The suggested names are the first pair
  nothing uses (vault. and vault-photos., then others). The probe goes only to names under the
  owner's own domain.
- **The camera app's download** links to the release that matches the owner's Hearth
  (`releases/download/v<version>/hearth-camera.apk`), or the newest release that carries it, never
  `releases/latest`, which can be an older stable release without it. The release workflow fails
  if a release has no `hearth-camera.apk`.

## The viewer and the camera (Hearth Camera, round two)

- **Everything the viewer shows is read with the person's own key**, so they see only the folders
  they are in. Thumbnails are cached in the app's own cache folder (Android may clear it).
- **Save to my phone** writes the original into Pictures/Hearth Camera, never into Hearth Shared,
  so a saved photo is never sent back. **Share** copies it into the app's cache (cleared before
  each share) and hands it out through a FileProvider limited to that folder.
- **Delete** in the viewer is offered only on their own photos. With a copy in the phone's folder,
  Android's own confirmation deletes the copy and the next sync removes it for everyone; without
  one, Immich deletes it (to its trash) and it is never sent again from that phone.
- **The camera** asks for location only when the person turns on the location tag; the tag uses
  the phone's last known place, nothing more. Filters and 1:1 rewrite the photo on the phone and
  keep its date and place. The volume buttons act as a shutter only while the camera is open.

## Ember sets it up (round two, part E)

- `vault_setup_status` only reads (the panel's own GET routes). `open_vault_setup` only opens
  the panel; the owner pastes the Cloudflare token into the secure field, and Ember never sees it.
- Ember's hearth_api may POST to `/api/shared-vault/outside/names` and `/outside/steps` directly:
  the first only looks the names up (public DNS and HTTPS), the second only describes the steps.
  Setting up, turning off, folders and invites stay plans the owner approves, and the owner alone
  makes an invite's link (draft_vault_invite only fills in the dialog).
- Ember stays within the owner's per-area levels: with the photos' area at Diagnose, Hearth
  refuses Ember's folder plan, as it should.

## Accepted risks and known limits

- A local program that fakes both the Host and cf-connecting-ip can dodge the rate limit. Tokens
  are 256-bit.
- Someone who takes over the owner's Cloudflare account could route a name to Hearth's main
  server. It still counts as the internet (cf-connecting-ip, or the public X-Forwarded-For), so
  PRIVATE_ONLY holds.
- A folder name a person can't see can be probed by trying it (409 against a new folder). Names
  only.
- **Long videos and Cloudflare's 100 MB limit.** The free tunnel refuses a request over 100 MB.
  Hearth Camera sends anything over 90 MB in pieces of 64 MiB through Immich's resumable uploads
  (Immich 4.0 and later, `/api/uploads`), keeps the upload's address so a send that stopped picks
  up where it was, and the server checks the whole file's SHA-1 at the end. On an older Immich a
  long video waits on the phone with a plain note, and the rest of the folder still sends. The
  Immich app (iPhone) sends a file in one request, so its very long videos can't go through the
  tunnel; the invite page says so on the iPhone steps.

## Still to check on a real Immich

- That a key cancelled this way gets 401 at once. Removal no longer relies on Immich's soft delete
  for this.
- Immich's album sync on a real iPhone.
- The viewer, the camera's options and the notifications on a real Android phone (so far: unit
  tests against a stand-in Immich and screens drawn on a computer). Which of Night, Portrait,
  HDR and Retouch the owner's phone offers other apps is up to its maker.
- A long video (over 100 MB) from Hearth Camera through the real tunnel. Immich answers a
  resumable start with a 104 before its 201; Android's HTTP client may stop at the 104, which the
  app handles (it reads the address from either and never reuses that connection), but this is
  only tested against a stand-in so far.
