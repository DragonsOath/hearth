# Hearth on a TV

A small Hearth for the couch: open it on the TV, ask Ember what to watch with the remote's voice,
browse Curator picks and requests, then press Play and the movie starts in the player app you
use. It is not the full Hearth, only what you would use from the sofa, and every screen works
with a D-pad remote.

## Decisions (owner, 2026-12-01)

1. **Same Android app.** The Hearth Android app gains a TV entry (Android TV and Google TV
   launcher, banner, D-pad keys passed to the page) and opens `/tv`, a ten-foot layout inside the
   web app. No second codebase.
2. **The TV shows a code, your phone approves it.** Nothing is typed with the remote.

## Signing a TV in

The shape of the OAuth device grant (RFC 8628):

1. The TV calls `POST /api/auth/tv/start` and gets a long secret it keeps, a short code
   (`ABCD-1234`) and the approve address. It shows the code and a QR of that address.
2. The TV checks `POST /api/auth/tv/poll` every 3 seconds.
3. Your phone opens `/tv/approve?code=…` (signed in), sees which device asks, checks the code
   matches the TV, names it ("Living room TV") and taps Approve. Approving needs a fresh
   "it's you", as Add a device does. Not me turns it down.
4. The TV's next check gets a session (cookie), once.

Limits: a request lasts 10 minutes and works once; at most 5 wait at once; looking a code up is
throttled like a password; none of it works from the internet (home network or Tailscale only).
Every step is in the audit log. The TV shows in PCs and devices by its name and can be signed
out there. Only hashes of both codes are stored (`tv_links`).

## What a TV may do

A TV lives in a shared room, so its session (`method: "tv"`) reaches only `TV_ROUTES`
(`apps/server/src/auth/routes.ts`), an allowlist checked for every request, like the home
tablet's. Settings, the vault, plans, approvals and the rest of Hearth answer 403. Requests and
anything that changes a system are made as plans that wait for approval on your phone; a TV never
approves.

## Ask Ember on a TV

The TV's Ask Ember is Curator's search (`POST /api/recommend`): Ember picks titles and Hearth
checks each one against Seerr and your libraries. It has no tools and changes nothing, which is
why a TV may use it. Ideas (**Something funny**, **Family night**...) mean nothing has to be typed;
the box takes the TV's keyboard now and the remote's voice in M4. A Request is
`POST /api/tv/request`: only a Seerr request by catalogue id, made as a plan that always waits
for the owner (plans "you" make always wait), listed back to the TV by `GET /api/tv/requests`.

## Milestones

| # | What | Status |
|---|---|---|
| M1 | TV sign-in (code + QR, phone approves) | Built |
| M2 | `/tv` screens: Ask Ember (poster grid, never sideways), title page with Play and Request it, My requests | Built |
| M3 | Android TV entry (TV launcher, banner, no touch screen needed); on a TV the app asks only for your Hearth's address and opens `/tv`; Play hands the player's link (`plezy://play?...`) to that app; the remote's Back steps back through the TV screens | Written; not yet built or tried on a TV |
| M4 | Voice: on-screen Talk with the remote's mic (Android speech input), Ember speaks | Check on a real streamer first |
| M5 | Play on TV from the phone's Curator; a Hearth row on the Google TV home screen | |

## Voice: what the remote allows

The remote's Assistant button belongs to Google ("Talk to Google"); an app cannot take it over.
The Google TV Streamer's customisable (star) button can open a chosen app, so it can open Hearth.
Inside Hearth, Talk uses Android's speech input, which on Android TV listens through the remote's
microphone. To be confirmed on a real Google TV Streamer before M4 is built.
