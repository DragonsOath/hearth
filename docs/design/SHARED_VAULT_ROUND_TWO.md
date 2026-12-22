# Shared Vault, round two: one app to share and see, and the fixes from the first real test

Owner decisions, 2026-12-21, after testing 0.118.0 on real devices (the core worked end to end):

- **Hearth Camera becomes the camera and the viewer in one app** on Android. Install, Join, done:
  no second app, no server address, no password. It reads everything through the guest's own
  Immich access, so it sees only the folders that person is in.
- **The Immich app becomes optional on Android** (for people who want search, faces, the map).
- **iPhone guests use the Immich app as the viewer** until an iPhone Hearth Camera exists, with the
  sign-in made as easy as it can be.

Owner's model, in his words: "the camera is to share your photos and Immich is to view others
within the group". In one app, that is "Hearth Camera shares your photos and shows everyone's."

## Part A: the viewer in Hearth Camera (Android)

Built on Immich's API with the guest's own key (as uploads are today). No new server.

1. **Home: the folders.** Each folder the person is in, with its cover, name, how many photos and
   videos, and "**12 new**" since they last looked. The current "Saving to" camera stays one tap
   away (a camera button that is always visible).
2. **A folder: everyone's photos, by day.** Grouped by day ("Today", "Saturday", "Dec 15"), each
   tile showing who shared it (a small avatar). Newest first, scrolls smoothly over thousands of
   items (paged from the API, thumbnails cached). Filter chips: **Everyone / Only mine / one
   person / Videos**.
3. **Full screen.** Swipe between photos, pinch and double-tap to zoom, videos play (Immich's
   video stream), with who shared it and when. Actions:
   - **Save to my phone** (into Pictures, not into Hearth Shared, so it is never re-sent).
   - **Share** (Android's share sheet).
   - **Like** and **comments**, using Immich's album activity API (likes and comments on shared
     albums), shown to everyone in the folder and in Hearth's panel.
   - **Delete** only on the person's own photos (same as taking it out of the phone folder).
4. **New photos arrive on their own.** Refresh when the app opens and when the folder is opened;
   pull to refresh. Optional notification "3 new photos in Beach day" (off by default, one switch
   in the app's settings; never more than one per folder per hour).
5. **Look and feel:** the app's existing style; apply the high-craft-motion patterns where their
   moment exists (skeleton loading and reveal on the grid, like button, toast open and close,
   success check after Save to my phone, text state swaps on Send now).
6. **Open in Immich** stays as a small secondary entry (folder menu), for people who have it.

## Part B: iPhone guests (the Immich app is the viewer)

1. The invite page for iPhone: 1 Get the Immich app, 2 **Show my sign-in**, 3 sign in, 4 the album
   is there. Each value (server address, email, password) has a **Copy** button; the steps show
   progress. Check whether Immich's iOS app supports a faster sign-in (a link or QR with the
   server address) or a deep link to an album, and use it if it does; don't assume.
2. Their Immich account sees the folder (album) the moment they join, with everyone's photos, under
   Albums / Sharing.

## Part C: the fixes from the first real test

1. **Address already in use.** The setup form resolves each chosen name over public DNS; if it
   already answers (a wildcard record, or a record elsewhere), it says so in plain words ("photos.
   example.com already reaches something at your home: choose another name, or continue only
   if that is Immich") and suggests names that don't resolve yet (vault., vault-photos.).
2. **Long videos and the 100 MB tunnel limit.** Cloudflare's free tunnel caps an upload at 100 MB.
   Check what happens with a bigger video from Hearth Camera; fix it (chunked or resumable upload
   if Immich supports it; otherwise big videos go only on home Wi-Fi to the home address), and say
   it plainly in the app and the manual.
3. **New Folder dialog stays open** after the plan is approved. Close it once the plan is made,
   show the folder (or "waiting for your approval"), and refuse a duplicate name. Also check why a
   second "Set up outside access" plan was made seconds after the first.
4. **Hearth Camera download link** used releases/latest, which 404'd while the camera was only on
   the fast release. Build it from the running Hearth's own version; the release workflow fails if
   hearth-camera.apk isn't attached. (Worked around on the night by attaching the APK to the stable release.)
5. **No pasting the invite.** The invite page's Download button copies the invite link; on first
   open the app reads the clipboard once and goes straight to the who-invited-you screen with
   Join; a **Scan the invite's QR code** button for people who scanned a QR (they have no link);
   paste stays only as a fallback. After the install, the page shows **Open Hearth Camera** first.
6. **Counts out of date.** The Hearth panel kept showing 2 photos after the phone deleted them
   (Immich had 0). Refresh folder counts when photos are removed, and while the panel is open.

## Part D: a full camera (owner, 12-21: "all the options the standard phone camera has, zoom, filters, etc.")

Hearth Camera should feel like the phone's own camera, not a basic capture screen. Built on
CameraX; each feature appears only where the phone supports it (never a button that does nothing).

- **Zoom:** pinch, plus quick lens buttons (0.5x / 1x / 2x / 3x...) that switch to the phone's
  ultra-wide and telephoto lenses where CameraX exposes them; a zoom level readout while pinching.
- **Front and back**, with a flip button and double-tap to flip; mirrored selfies as an option.
- **Flash:** off / auto / on, and a torch for video; front "screen flash" for selfies.
- **Tap to focus and exposure**, with a brightness slider after tapping; long-press locks AE/AF.
- **Modes** (via CameraX Extensions where the maker allows): **Photo, Video, Night, Portrait
  (background blur), HDR**, and **Face retouch** if offered. Video with sound, pause/resume, the
  phone's best resolution and frame rate choices (1080p/4K, 30/60) where supported, stabilisation.
- **Filters:** a row of live filters before taking (a handful of tasteful looks: Natural, Warm,
  Cool, Vivid, Mono, Film), applied to the saved photo; the original is what's shared unless a
  filter was chosen.
- **Timer** (off / 3 s / 10 s), **grid**, **aspect ratio** (4:3, 16:9, 1:1, full), **shutter by
  volume buttons**, a burst on long-press if the phone supports it, **location tag** on/off.
- **The last photo** as a thumbnail by the shutter, opening the viewer (Part A).
- Settings remembered between uses. Camera opens fast (under a second on a mid-range phone).
- Accessibility: every control labelled, large touch targets, works one-handed.
- Motion: the high-craft-motion patterns where they fit (shutter press, icon swap on flash and
  flip, mode switch text swap, a short success tick when a photo is saved and queued to share).

If something the owner expects isn't available to third-party apps on his phone (some maker-only
modes are), list it plainly in the report rather than faking it.

## Part E: Ember sets it up with you (owner, 12-21: "The user should be able to tell Ember 'can you set up the shared vault for me' and it should")

Asked to set up Shared Vault (any wording), Ember runs the whole setup as a conversation, doing
every step it can and handing the owner only what must be theirs: approving plans (as always) and
pasting the Cloudflare token (the AI never sees secrets).

1. **Ember checks where things stand** (a read tool, e.g. `vault_setup_status`): Immich found?
   connected with an administrator key? Cloudflare connected? outside access on, partly set up, or
   off? any folders? anyone invited? the Immich version (long videos need 4.0+)? The answer is a
   short checklist Ember can read back in plain words, with the next step.
2. **Immich missing or not connected:** Ember offers to install Immich (the existing install plan)
   or to connect it, opening the panel's connect step where the owner pastes the admin key.
3. **Outside access:** Ember explains it in two sentences (a free tunnel on the owner's own
   Cloudflare account; no ports opened; Hearth itself stays private), opens **Make a token on
   Cloudflare** for the owner, and waits while they paste it into the secure field (Ember is told
   when it's added, never sees it). Then Ember picks the domain with them, checks the two names
   with Part C1's check, suggests free ones, and prepares the **Set up outside access** plan for
   the owner to approve. Ember follows the job and says when it's done, or what went wrong.
4. **The first folder:** Ember asks what it's for (family everyday, or an event), prepares the New
   Folder plan, and the owner approves.
5. **The first invite:** Ember asks who, prepares it with `draft_vault_invite`, and the owner taps
   **Make the invite** (only the owner ever sees the link). Ember explains what the person will see
   on Android and iPhone.
6. **Resumable:** if the owner stops halfway, "where were we with Shared Vault?" picks up from the
   status check. The panel also offers **Set it up with Ember** on its empty state.
7. Ember never changes anything without a plan the owner approves, never handles the token or the
   invite link, and stays in the owner's per-area ask level (security settings apply).

Tests: a scripted conversation (the fake AI) from "set up the shared vault for me" through status,
outside access (token added by the test as the owner), a folder and an invite, asserting every
change went through an approved plan and the token and link never reached the AI.
HEARTH_FOR_AI.md gets the flow in a few lines, under its 12,000-character limit.

## Done when

- Unit and browser tests for each part; Android unit tests, lint, a Paparazzi screen for each new
  screen; the shared-vault browser spec passes.
- The manual, HEARTH_FOR_AI.md (under 12,000 characters), features.ts and
  docs/design/SHARED_VAULT_SECURITY.md say how it works now.
- Then Dragon's Control reviews it, merges, and releases it to the fast channel. Not stable until
  the owner tests it.
