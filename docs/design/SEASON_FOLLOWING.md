# Season following: watch-driven new seasons and stale-show cleanup

Status (2026-12-29): part 1 built on branch `feat/season-followers`, not merged. Parts 2 and 3 are
the plan below, not built.

The owner keeps shows unmonitored in Sonarr to save space. That means a new season does not
arrive on its own, and nobody notices until someone asks. The feature closes that loop from what
people actually watch:

1. **Part 1 (built): followers.** Hearth reads each media-server account's watch history. An
   account that finishes a season of a show becomes a follower of that show.
2. **Part 2 (planned): new seasons.** A daily check of followed shows for a new season, an
   approval card for the owner that monitors that season in Sonarr and searches, and a "New
   seasons" row in Home rows so viewers see it on screen. No texts.
3. **Part 3 (planned): stale shows.** A Forge sheet of shows nobody is watching, for removal in
   one batch, only with the owner's approval.

No AI is involved in any routine check. Everything Hearth learns here stays in Hearth.

## Who counts

**Every account, the same way.** The server owner's own account (on Plex, account 1), Plex Home's
managed users, shared friends, and every Jellyfin or Emby user, administrators included. Nobody
is skipped: the owner finishing a season makes the owner a follower like anyone else.

## What the servers really provide

| Need | Where it comes from | Checked in |
| --- | --- | --- |
| Plex: every account's plays | `GET /status/sessions/history/all` with `sort=viewedAt:asc`, `viewedAt>=<seconds>` (sent as `viewedAt%3E=`), `X-Plex-Container-Start`, `X-Plex-Container-Size`. A row is added when a play counts as watched, for every account. Fields used: `type`, `accountID`, `viewedAt` (seconds), `grandparentKey` (`/library/metadata/<show>`), `grandparentTitle`, `parentIndex` (season), `index` (episode). `totalSize` on the container. | Hearth's own readers of the same endpoint (`plex-panel.ts` History, `crucible-watched.ts`, `recommend/for-you.ts`); python-plexapi `PlexServer.history()` for `viewedAt>`, `accountID` and the sort |
| Plex: account names | `GET /accounts`: `Account[]` with `id`, `name` (0 is Plex's nameless system account, 1 the owner) | `plex-panel.ts`, python-plexapi `SystemAccount` |
| Plex: a show's ids | `GET /library/metadata/<show>?includeGuids=1`: `Guid[]` with `tmdb://`, `tvdb://`, `imdb://`; old agents use `guid` (`com.plexapp.agents.thetvdb://<id>`) | `crucible-watched.ts` (the same Guid list for films) |
| Plex: a show's episodes | `GET /library/metadata/<show>/allLeaves`: each with `parentIndex`, `index`, `originallyAvailableAt` | `plex-panel.ts` (Watch it) |
| Jellyfin, Emby: users | `GET /Users` (the API key sees every user) | `crucible-watched.ts`, `jellyfin-manage.ts` |
| Jellyfin, Emby: a user's played episodes | `GET /Items?UserId=&Recursive=true&IncludeItemTypes=Episode&Filters=IsPlayed&SortBy=DatePlayed&SortOrder=Descending&EnableUserData=true&EnableImages=false&StartIndex=&Limit=`: `SeriesId`, `SeriesName`, `ParentIndexNumber`, `IndexNumber`, `IndexNumberEnd`, `UserData.Played`, `UserData.LastPlayedDate` | `crucible-watched.ts` (played movies), `jellyfin-manage.ts` (the DatePlayed sort) |
| Jellyfin, Emby: a show's ids | `GET /Items?Ids=<series>&UserId=&Fields=ProviderIds,ProductionYear`: `ProviderIds.Tvdb`, `.Tmdb`, `.Imdb` | `jellyfin-manage.ts`, `media/sources.ts` |
| Jellyfin, Emby: a show's episodes | `GET /Shows/<series>/Episodes?UserId=&IsMissing=false&EnableUserData=false&EnableImages=false` | `jellyfin-manage.ts` |
| Which episodes have aired | Sonarr `GET /api/v3/series?tvdbId=` then `GET /api/v3/episode?seriesId=`: `seasonNumber`, `episodeNumber`, `airDateUtc` | Sonarr's API as `sonarr-panel.ts` and `arr-sonarr-steps.ts` use it |

Hearth already reads all three servers through the credential broker with the keys in Secure
Vault (`apps.plexGet`, `apps.jellyfinGet`, `MediaLibrary.arr`). Nothing new is needed: no new
credential, no plugin, no Tautulli.

**Not available, so not invented:**

- Plex keeps a play in its history only when it counts as watched. A season **marked watched by
  hand** in Plex adds nothing to the history, and Plex's token cannot read another account's
  watched marks, so hand-marked seasons are not seen on Plex. Jellyfin and Emby do see them
  (played state is per user).
- Jellyfin and Emby have **no server-wide history** without a plugin. Hearth reads each user's
  played episodes instead, which carry the date of the last play only.
- A play of a title **deleted from Plex** keeps its names in the history but not its keys, so it
  cannot be put to a show and is left out.

## Part 1: how it works

- **The readers** (`apps/server/src/apps/season-history.ts`): one for Plex's history, one for
  Jellyfin's and Emby's played episodes, one for a show's ids and episodes on each, and Sonarr's
  aired episodes. Reads only.
- **The rules** (`packages/core/src/season-follow.ts`, pure and unit tested): from a season's
  episodes and one account's plays, whether the season is finished, being watched, or stopped.
- **The service** (`apps/server/src/apps/season-follows.ts`): on a timer, reads what is new from
  each server, adds it to what is kept, decides each touched season again, and lists the result.
- **The list** (`GET /api/season-follows`, and the **Season followers** card in Home rows):
  account, show, "Finished season N", when. Seasons in progress are one press away. **Check
  now** (`POST /api/season-follows/check`) reads the servers straight away.

### When a season is finished

For one account and one season of one show:

1. **Specials never count.** Season 0 is ignored entirely.
2. **Finished** when the account watched the season's **last aired episode**, or **at least 90%**
   of the season's aired episodes. The account then follows the show (state `following`), and
   Hearth records which rule it was (`last-episode` or `most-episodes`) and when: the play that
   completed it.
3. Otherwise **watching** when the season has a play in the last 60 days, and **stopped** when it
   has gone quiet for longer. A watching season turns to stopped on its own as time passes.
4. **A finished season stays finished.** A new episode arriving later does not un-follow anyone;
   the counts keep up ("5 of 6").

**What a season holds.** Its aired episodes are the ones the media server has a file for plus,
when a Sonarr has the show (matched by TVDB id), the ones Sonarr lists with an air date that has
passed. Episodes the account played that are no longer on the server still count as part of the
season. This matters for the owner's own habit: a season watched and then deleted to save space is
still known to Sonarr, so it is still counted in full.

When nobody can say what a season holds (it is gone from the server and no Sonarr has the show),
plays alone never finish it: three plays may be all of it or a third of it. It is kept as watching
or stopped.

Without Sonarr, "last aired" means "last one the server has a file for". A library holding only
the first three episodes of a ten-episode season makes someone who watched those three a
follower. That is accepted for now: the cost of a false follower is one approval card the owner
declines in part 2.

### A show's identity

Shows are matched across servers by `showKey`: `tvdb:<id>` first (Sonarr's own id), then
`tmdb:<id>`, then `imdb:<id>`. A show the server matched to nothing is `server:<service>:<id>`,
known only on that server. The row also keeps the server's own id, the TVDB and TMDB ids, the
title and year. When a server later matches a show differently (a fixed match), what was kept
under the old identity moves to the new one at the next play.

### The data

`season_follows` (migration 0095), one row per media server, account, show and season:

| Column | Meaning |
| --- | --- |
| `service_id`, `app` | The media server in Hearth, and whether it is Plex, Jellyfin or Emby |
| `account_id`, `account_name` | The server's own id for the account, and its name (kept current) |
| `show_key`, `server_show_id`, `title`, `year`, `tvdb`, `tmdb`, `imdb` | The show |
| `season` | The season number (never 0) |
| `state` | `following`, `watching` or `stopped` |
| `finished_by`, `finished_at` | How the finished season was detected, and when |
| `last_played_at` | The account's latest play in the season |
| `plays` | Episode number to when it was last played, so the next read adds to it |
| `watched`, `total` | Episodes watched, and how many the season holds |
| `source` | `plex-history`, `jellyfin-played` or `emby-played` |

Primary key: `service_id`, `account_id`, `show_key`, `season`. An account follows a show when any
of its rows for that show is `following`; the list names the latest season finished.

`season_follow_sync`, one row per media server: where the last read stopped (`cursor`), when it
last tried and last succeeded, and why it failed if it did.

### The timer, and how heavy it is

A ten-minute timer (the same style as Automated Rows and First-Watch Quality) reads each server
that is due: **once an hour**, the first time a minute after Hearth starts. Off with
`DC_MONITOR=off`, like the other pollers.

- **Plex, usual hour:** one history request for plays at or after the newest one already read,
  and one for the account names. When there are new episode plays, two more requests per show
  that has one (its ids, its episodes).
- **Plex, first read:** the whole history, 1,000 plays a page, then two requests for each show in
  it, one after another. A read takes at most 300 pages (300,000 plays); a longer history
  carries on at the next read.
- **Jellyfin and Emby, usual hour:** the user list, and one page (200) of each user's played
  episodes, newest first. Reading stops at the first page that reaches back to the last read.
- **Jellyfin and Emby, once a day and at first:** every user's played episodes in full, to catch
  anything a short read missed.
- **Sonarr:** two requests per show that has a new play, when a Sonarr is linked.

**Safe to stop at any point.** The place a read stopped is saved only after everything it found
is kept, and taking the same play in twice changes nothing. A read that fails saves its reason
(shown on the card) and is made again at the next hour from the same place.

A media server removed from Hearth takes what was kept about its accounts with it.

### Privacy

This is people's viewing, so:

- It stays in Hearth's own database. Nothing is sent anywhere, and nothing here calls an AI.
- It is never logged. A failed read logs the server's name and the reason, nothing else.
- The list shows where each account stands, never the individual plays.
- **Ember never reads it.** `/api/season-follows` is on Ember's never-list
  (`agent/hearth-api.ts`), following the owner's rule of 11-13 that other people's viewing does
  not go to an AI without their consent.

### What it never does

Change anything on Plex, Jellyfin, Emby or Sonarr. Monitoring a season, searching, and removing
a show are parts 2 and 3, and both are plans the owner approves.

## Part 2 (planned): a follower's new season

- **The daily check.** For each followed show (any row `following`), ask Sonarr (or Seerr's TMDB
  data, as the Request line does since #145) whether a season after the latest one finished is
  announced or has premiered. The watches engine (`watches/engine.ts`) already does "check each
  one when due, survive restarts": this is a new watch kind, not a new engine.
- **The approval card.** "Season 3 of Signal Hill starts January 9. Alex and sam finished season
  2. Monitor it and search?" One approval monitors that season in Sonarr (the existing
  `app-sonarr-set-monitored` step) and searches. Declined shows are not asked about again for
  that season.
- **The row.** A "New seasons" row in Home rows lists them, so viewers see it on screen, on Plex
  first. Home rows are the same for everyone on a Plex Home, so the row is not per person.
- **To tighten here:** decide all seasons of a followed show again once a day (today a season is
  decided again only when it gets a new play), so a Sonarr linked later corrects earlier guesses.

## Part 3 (planned): stale shows

A Forge sheet of shows nobody is watching, for removal in one batch, owner-approved only:

- **Requested, never started:** requested (Seerr) N days ago, and no account has a play.
- **Dropped:** no row `following` or `watching`, and no play for 90 days or more.
- **Never stale while anyone watches:** one account watching or following keeps a show.

`last_played_at` and `state` in part 1's table are what this needs.

## Decisions for the owner (made provisionally, easy to change)

1. **Where the list lives:** a card at the bottom of Home rows, since part 2's row lands there.
   Alternative: its own tab, or the Plex panel.
2. **On by default,** for every linked Plex, Jellyfin and Emby. There is no switch yet.
3. **Ember cannot read the list.** See Privacy. Alternative: let Ember read only the owner's own
   account.
4. **Hourly.** Part 2 only needs daily; hourly keeps the card current and costs one small
   request an hour on Plex.
5. **A finished season stays finished**, even when a later episode of it goes unwatched.
6. **"Stopped"** is the word for a partly watched season with no play for 60 days.
