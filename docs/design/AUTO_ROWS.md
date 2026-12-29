# Ember Automated Rows

Owner spec 12-28 ("Hearth Feature Specification: Ember Automated Rows"), built on Home Rows.
Code: `packages/core/src/auto-rows.ts` (ideas, rules, picker, checks), `apps/server/src/apps/auto-rows.ts`
(lifecycle, approval, refresh), `HomeRows.pool` and `HomeRows.publishManaged` (Plex),
`apps/web/src/components/homeRows/AutoRows.tsx` (Home rows card, Forge lineup).

## Decisions

- **Packaging (owner 12-28):** free: the Forge setup conversation, natural-language edits, Replace,
  Refresh titles, the idea pool and every schedule. Talking to Ember is never paywalled. Premium:
  only Ember inventing brand-new themes on a schedule by herself (not built yet).
- **Approval:** Approve & enable is a plan (`app-plex-control` `auto-rows-publish`) the owner
  approves. Like a seeding rule switched to live, it covers the refreshes it describes, on
  Hearth's own rows only. Any lineup change, a restore and taking the rows off are new plans.
  Resuming after a pause is the owner's alone (refused for Ember).
- **Hearth executes, Ember assists (spec 8):** refreshes are deterministic (idea pool, seeded
  exposure-aware picker); no AI call on a refresh. Ember edits the draft through hearth_api.
- **Replace without typing** draws from the idea pool (instant, free); new themes come from Ember.
- **Ownership by id:** rows are hand-picked Plex collections Hearth made, remembered by
  `rowId|libraryId -> collection ratingKey, hub id`; never found by title.

## Capability matrix

| Capability | Plex | Jellyfin | Emby |
|---|---|---|---|
| Discovery rows on Home | Yes: a hand-picked collection per row and library, promoted to Home and Library Recommended | Later: collection rows need the Home Screen Sections plugin | Later |
| Movies and shows in one row | No (one library per row): same-name row per library | | |
| Rename a row when its category rotates | Yes (collection title, locked) | | |
| Order among Home rows | Yes: after the library's other Home rows, in lineup order | | |
| Per-person rows | No: Home rows are server-wide; watched rules use the owner's account | Per person (later) | Per person (later) |
| Episode rows | Not built (unverified on Plex) | | |

## Lifecycle

Off -> Setup (draft in the Forge; nothing on Plex) -> Active (after the approved plan) <-> Paused;
Error (with the reason) when a publish placed nothing. Refresh check every 10 minutes; due once
a morning at 05:00 in the owner's time zone; a missed day runs once. A failed refresh keeps the
approved lineup and Plex as they were. The last 8 refreshes are kept with their lineups.

## Known limits

- Ideas use only genres, years, ratings, running time, watched state and dates. Themes that need
  judgement are Ember's curated rows (validated library ids only).
- A small library may have no idea with 5 or more titles: Surprise me says so and points to Ember.
- Not built yet: seasonal-window rows beyond the pool's seasonal ideas, Top 10 from Tautulli or
  Plex plays, scheduled AI themes (Premium), Jellyfin and Emby publishing, detecting the owner's
  own edits to a managed collection in Plex (the next refresh writes the row as Hearth has it).
