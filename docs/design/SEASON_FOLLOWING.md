# Season following: watch-driven new seasons and stale-show cleanup

Status (2026-12-29): all three parts built (part 1 on branch `feat/season-followers`, part 2 on
`feat/season-followers-2`, part 3 on `feat/season-followers-3`), not merged.

The owner keeps shows unmonitored in Sonarr to save space. That means a new season does not
arrive on its own, and nobody notices until someone asks. The feature closes that loop from what
people actually watch:

1. **Part 1 (built): followers.** Hearth reads each media-server account's watch history. An
   account that finishes a season of a show becomes a follower of that show.
2. **Part 2 (built): new seasons.** A daily check of followed shows for a new season, one
   approval card for the owner that monitors that season in Sonarr and searches, and a "New
   seasons" row through Home rows so viewers see it on screen. No texts.
3. **Part 3 (built): stale shows.** Once a week, and when a drive runs low, one Forge sheet of
   shows nobody is watching, for removal in one batch, only with the owner's approval.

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

### What part 1 never does

Change anything on Plex, Jellyfin, Emby or Sonarr. Part 1 only reads. Monitoring a season and
searching are part 2, and removing a show is part 3: each only in a plan the owner approves.

## Part 2: a follower's new season

Agreed with the owner on 12-29. Every viewer counts, the owner's own account included. Shows stay
unmonitored in Sonarr by default. Nobody is texted or messaged: the owner gets an approval card,
viewers get a row on their home screen.

### What the apps really provide (part 2)

| Need | Where it comes from | Checked in |
| --- | --- | --- |
| A show's seasons, each one's first air date, and whether the show is over | The request app's title read, as the Request line uses it since #145: Seerr `GET /api/v1/tv/{tmdbId}`: `seasons[].seasonNumber`, `seasons[].airDate` (null for a season announced with no date), `status` (Returning Series, Ended, Canceled...) | `apps/seerr-panel.ts` (the `title` view), `texts/service.ts` (`seasonsOut`, `friendlyDate`) |
| Sonarr's view of a show it has | `GET /api/v3/series?tvdbId=`: `monitored`, `status`, `seasons[].seasonNumber`, `seasons[].monitored`; `GET /api/v3/episode?seriesId=`: `seasonNumber`, `airDate`, `airDateUtc`, `hasFile` | `sonarr-panel.ts`, `arr-sonarr-steps.ts`, part 1's `sonarrAired` |
| A show Sonarr has not got | `GET /api/v3/series/lookup?term=tvdb:<id>` (Sonarr's own search): `title`, `status`, `seasons[]`, `tmdbId` | `arr-sonarr-steps.ts` (`planSeries`) |
| Adding a show monitoring nothing | `POST /api/v3/series` with the lookup record, `qualityProfileId`, `rootFolderPath`, `monitored: false`, `addOptions: { monitor: "none", searchForMissingEpisodes: false }` | the existing `app-arr-create` step (`arr-sonarr-steps.ts`) |
| Monitoring one season | `PUT /api/v3/series/{id}` with the series as read, `monitored: true` and `seasons[].monitored` (Sonarr switches a season's episodes with it) | the existing series edit (`monitoredSeasons` in `arr-resource-operations.ts`) |
| Whether Sonarr is still reading a new show | `GET /api/v3/command`: a `RefreshSeries` with status `queued` or `started` (its `body.seriesIds`, or `body.seriesId` on Sonarr 3) | Sonarr's own command list; the stand-in answers it |
| Searching for a season | `POST /api/v3/command` `{ name: "SeasonSearch", seriesId, seasonNumber }` | the existing `app-arr-command` step |
| Plex: a row of hand-picked titles | A collection (`POST /library/collections`), its row (`POST /hubs/sections/<lib>/manage?metadataItemId=`), its places (`promotedToRecommended`, `promotedToOwnHome`, `promotedToSharedHome`) | Home rows' `HomeRows.publishManaged`, as Automated Rows uses it |
| Plex: titles in a chosen order | `PUT /library/collections/<key>/prefs?collectionSort=2` (custom order), `PUT /library/collections/<key>/items/<title>/move?after=<title>` (no `after`: to the front) | python-plexapi `Collection.sortUpdate` (through `editAdvanced`) and `Collection.moveItem` |
| Jellyfin, Emby: a collection | `POST /Collections?Name=&Ids=`, `POST` and `DELETE /Collections/<id>/Items?Ids=`, `GET /Items?ParentId=<id>`, `DELETE /Items/<id>` | `emby-home.ts` (hand-picked rows make one the same way) |
| Emby 4.8 and later: a home row of a collection | `POST /Users/<id>/HomeSections` with `SectionType: "boxset"`, `ParentId`, `CustomName`; `POST .../HomeSections/Delete` | `emby-home.ts`, checked against Emby 4.10.2 on 11-09 |

**Not available, so not invented:**

- **Jellyfin has no home rows of collections** of its own (it needs the Home Screen Sections
  plugin, which Home rows does not build yet), and neither has Emby before 4.8. There the New
  seasons row is a collection called New seasons, in Collections for everyone.
- **No source says a season is "confirmed"** beyond being listed. A season TMDB lists with no
  date is "announced, with no date yet". When TMDB has no dates at all for a show, nothing is
  called out.
- **Sonarr can only monitor a season it lists.** TMDB often lists a season before TVDB (Sonarr's
  source) does. Until Sonarr lists it the card waits, and the list says "Sonarr does not list it
  yet".
- Plex's **Continue Watching** and Jellyfin's **Next Up** will also show a follower the new
  episode once it is there. That is a bonus: Hearth does not rely on either, and changes neither.

### The daily check

`apps/server/src/apps/season-news.ts` (`SeasonNews`), plain code, no AI. It runs on part 1's
ten-minute timer: every followed show once a day (and at **Check now**); a season that is
approved or already monitored and due out is looked for every hour until it arrives.

A followed show is one with at least one account in state `following`, on any media server. Its
**last followed season** is the highest season anybody finished; the people named on the card are
the ones who finished that season, the first to finish named first.

For each followed show:

1. **Sonarr** (two reads): the series by its TVDB id and its episodes; or, when Sonarr has not got
   the show, its own search for it. With more than one Sonarr, the one that has the show is used;
   a show none has would be added to the first. When a Sonarr does not answer and none is known
   to have the show, nothing is decided that day (the silent one may be monitoring it).
2. **The request app** (one read), when one is linked and the show has a TMDB id (from the media
   server, else from Sonarr): TMDB's seasons, dates and status.
3. **The rule** (`packages/core/src/season-news.ts`, `nextSeason`, pure and unit tested):

| Where the season stands | What happens |
| --- | --- |
| No season after the last one followed | Nothing. "Nothing new", or "Ended" when TMDB says Ended or Canceled (or Sonarr says ended) |
| Listed with no date and nothing aired, and the show is over | Nothing: a season that was announced and never made is not a new season |
| An episode of it has a file in Sonarr, or a media server has an episode of it | No card ("In your library") |
| Sonarr monitors both the series and that season | No card ("Monitored in Sonarr") |
| The owner declined that season | No card ("Declined"), for good |
| No Sonarr is linked, or Sonarr cannot find the show | No card; the list says why |
| TMDB lists it, Sonarr does not yet | No card yet ("Sonarr does not list it yet") |
| Anything else: announced (with or without a date) or premiered, not monitored, not on disk | **One approval card** |

The season is the lowest one after the last followed that TMDB, Sonarr or a media server lists
(never the specials). It has **premiered** when its date has passed, when Sonarr has an aired
episode of it, or when TMDB lists it without a date before a dated season. A season ticked in a
series Sonarr does not monitor is not monitored: Sonarr grabs nothing for an unmonitored series.

Without Sonarr's count of files (no Sonarr, or the show is not in it), a season that is out is
looked for on the media servers that have the show (their own list of its episodes).

### The approval card

One of Hearth's ordinary plans, made with `requestedBy: "you"`, so it always waits for the owner
whatever autonomy is set to, and shows under Needs you like any plan. Never more than one per
show and season: the row in `season_news` is the record.

The words (`seasonCard`):

- Title: "Monitor season 2 of The Stick", or "Monitor and grab season 2 of The Stick" once it
  has premiered.
- Why: "jordan_p and Alex finished Season 1 of The Stick. Season 2 comes out March 4, 2027 (not
  monitored in Sonarr). Monitor it so it downloads when it comes out?" The middle sentence is one
  of: "comes out <date>", "is announced, with no date yet", "premiered today", "premiered
  <date>", "is out". In brackets: "not monitored in Sonarr" or "not in Sonarr yet". The question
  is "Monitor and grab it?" once it has premiered.
- If you approve: "Sonarr monitors season 2 of The Stick, so it downloads when it comes out. If
  you decline, nothing changes and Hearth does not ask about season 2 again." With "and searches
  for it now" once it has premiered, and "The Stick is added to Sonarr first (in /tv, HD-1080p),
  monitoring nothing else." in front when Sonarr has not got the show.

The steps, in order:

1. **Only when Sonarr has not got the show:** `app-arr-create` (series), with the library folder
   and quality profile the owner's series use most (the first of each when there are no series
   yet, as Manual downloads chooses them), `monitor: "none"`, no search.
2. `app-sonarr-set-monitored` with `tvdbId` and `seasonNumber` (`sonarr-season-step.ts`): one
   save that ticks the season. When the series itself is not monitored, the same save turns it
   on and unticks any other season still ticked, so nothing but the approved season can download
   (the plan lists them). A series that is already monitored keeps its other seasons as they are.
   After step 1 it first waits for Sonarr to finish reading the new show: Sonarr applies "monitor
   nothing" at the end of that first read, which would undo a season ticked too early. If a later
   step fails, the series and its seasons are put back as the plan read them.
3. **Only when the season has premiered:** `app-arr-command` `SeasonSearch` for that season.

How a card ends:

| The owner | What Hearth does |
| --- | --- |
| Approves, and the plan succeeds | "Approved", then "Monitored in Sonarr" at the next read; the season is looked for every hour |
| Declines | Remembered for that season: never asked again. A later season asks again |
| Does not answer (plans lapse after a day) | Asked again after 7 days, or the day the season premieres if that is sooner |
| Approves, and the plan fails | The reason is on the list; asked again at the next daily check |

Hearth takes its own card back (never a decline) when the season gets monitored or arrives some
other way, when a later season becomes the question, or when nobody follows the show any more.

### The New seasons row

When an episode of the new season reaches a media server that has the show, the show gets a tile
in that server's New seasons row: one tile per show, newest first (on Plex; Emby and Jellyfin
sort a collection their own way), for four weeks (the owner can set 1 to 26). Only a season Hearth saw missing first gets a tile: one that was already in the
library when Hearth first looked is not news.

It is kept through what Home rows already uses on each kind of server:

- **Plex:** a hand-picked collection called New seasons in the show's library, through
  `HomeRows.publishManaged` (the same call Automated Rows uses), shown on Home, in Library
  Recommended and on Friends' Home, so everyone the server is shared with sees it. The titles are
  in Hearth's order (Plex's custom collection order). The row is put after the library's other
  Home rows when it is first made; after that it stays where the owner puts it.
- **Emby 4.8 and later:** a collection called New seasons, and a row of it ("A collection")
  added once to every person's home screen.
- **Jellyfin, and older Emby:** the collection alone (see "Not available").

Hearth finds what it made by the server's own ids, never by name. A show leaves after its weeks;
with none left, Hearth deletes its collection (the shows stay) and takes Emby's rows of it off.
Nothing is touched when nothing changed.

**The switch.** Each server has one, in the Season followers card. Until the owner chooses, the
row is on only where Home rows is already set up on that server: a row Hearth published on that
Plex or automated rows approved there, or a home screen saved to that Jellyfin or Emby from
Hearth. Turning it off removes what Hearth made. The owner's tap acts at once, and Hearth's
upkeep of the row is in the audit log under Hearth's name; Ember changes the switch only through
a plan the owner approves.

### The data (part 2)

`season_news` (migration 0096), one row per show and season: `show_key`, `season`, the show's
`title`, `year`, `tvdb`, `tmdb`; `last_followed`; `status` (`none`, `ended`, `not-listed`,
`no-sonarr`, `ask`, `declined`, `monitored`, `on-disk`), `phase` (`announced`, `premiered`),
`air_date`, `in_sonarr`; the card: `job_id`, `asked_at`, `asked_phase`, `card` (`waiting`,
`approved`, `declined`, `expired`, `failed`, `withdrawn`), `decided_at`; `missing_at` and
`arrived_at` (first seen missing, first seen in the library); `note`; `checked_at`,
`next_check_at` (set only while a season is looked for hourly). Nobody's viewing is in it.

`season_rows`, one row per media server: `enabled` (null until the owner chooses), `tiles` (show,
season, when it went in), `placed` (what Hearth made on the server, by the server's ids), and
the last run's result.

The setting `season_following` holds the weeks and when every show was last checked.

**Why not a watch in the release-watch engine,** as part 1 planned: that engine's rows are movie
requests, read by the Releases page, its notifications and Ember's `release_watches` as movies. A
season's decision has a different shape (a card, a decline that is kept, an arrival). The same
pattern is used (state in the database with its next check, a tick that does only what is due, so
a restart loses nothing), without changing what Releases reads.

### Who sees what

- **The owner:** the Season followers card lists each followed show's next season ("Season 2
  comes out March 4, 2027", who finished the season before, and where it stands: Waiting for
  your OK, Monitored in Sonarr, In your library, Declined...), with **Review** on a waiting one.
  `GET /api/season-follows` carries it, with the names.
- **Ember:** sees a season's approval the way it sees any plan, and reads
  `GET /api/home-rows/new-seasons`: each show's next season, where it stands and each server's
  row, with **no account names**. The list of followers stays on its never-list. Note that the
  card's own "Why" names who finished the season before, as the owner asked, and a plan's words
  are visible to Ember like any plan's.
- **Viewers:** the row on their home screen. Nothing else.

### How heavy it is

Per followed show per day: two reads of Sonarr and one of the request app. A show Sonarr has not
got costs one Sonarr search a day (it asks Sonarr's metadata service). A season being waited for
adds the same reads once an hour, and two reads of each media server that has the show once it is
in Sonarr's files, until its tile is placed. The row is written to a server only when its titles
change.

### What part 2 never does

Monitor, add or search without the owner's approval of that season's card. Text or message
anyone. Unmonitor anything, delete anything, or change a season the owner did not approve (except
unticking other seasons in the same approved save, when the series was not monitored, which the
plan lists). Send anyone's viewing anywhere.

## Part 3: stale shows

Agreed with the owner on 12-29. Hearth looks for shows nobody is watching and lays them out in
ONE sheet in the Forge, never a card per show. The owner unticks what to keep, chooses what goes
for the rest and approves one plan. Nothing is ever removed without that approval.

### What the apps really provide (part 3)

| Need | Where it comes from | Checked in |
| --- | --- | --- |
| Every show, what it takes on disk, per season, and when it was added | Sonarr `GET /api/v3/series`: `added`, `monitored`, `tvdbId`, `tmdbId`, `statistics.sizeOnDisk`, `seasons[].monitored`, `seasons[].statistics.sizeOnDisk` and `.episodeFileCount` | `sonarr-panel.ts` (the Library tab reads the same list) |
| What is downloading now | Sonarr `GET /api/v3/queue?page=1&pageSize=1000`: `records[].seriesId` | `media-library.ts` (`arrQueue`), Download Health |
| Who asked for a show, and when | Seerr `GET /api/v1/request?take=&skip=&filter=all&sort=added`: `type`, `createdAt`, `requestedBy.displayName`, `media.id`, `media.tvdbId`, `media.tmdbId`, `seasons[].seasonNumber` | `seerr-ops.ts` (`movieRequesters` reads the same list for films) |
| Who texted for a show | Hearth's own Request line record (`text_requests` approved, requested or ready, with `text_people.name`) | `texts/service.ts` |
| Who watched what | Part 1's `season_follows` (every server, every account) | `season-follows.ts` |
| A poster | Sonarr's own image when it is TMDB's, the Request line's, else Seerr `GET /api/v1/tv/{tmdbId}` `posterPath`; shown through Hearth's poster route | `servarr-panel.ts` (`posterOf`) |
| Free space on the drives Hearth watches | Hearth's own `volumes` table (Storage and Drive Health keep it current) | `monitor/engine.ts`, `storage/center-service.ts` |
| Removing a show with its files | Sonarr `DELETE /api/v3/series/{id}?deleteFiles=true` | the existing `app-arr-delete` step (`arr-resource-operations.ts`) |
| Deleting whole seasons' files | Sonarr `GET /api/v3/episodefile?seriesId=`, then `DELETE /api/v3/episodefile/bulk` with `{ "episodeFileIds": [...] }` | Sonarr's own season delete; new here (`sonarr-season-files-step.ts`) |
| Unticking seasons, or the series | Sonarr `PUT /api/v3/series/{id}` | the existing series edit (`monitoredSeasons` in `app-arr-edit`) and `app-sonarr-set-monitored` |
| Letting a title be asked for again | Seerr `DELETE /api/v1/media/{id}` (its Clear Data: the title's record and every request for it), or `DELETE /api/v1/request/{id}` for one request | `seerr-ops.ts` (the request delete is the existing Stop tracking) |

**Not available, so not invented:**

- Sonarr does not say when a show's files arrived without a read per show, so "landing" is the
  day Sonarr got the show (`added`).
- Plex does not record a season marked watched by hand (see part 1), so on Plex such a show can
  look unwatched. This is why nothing goes without the owner's own look at the sheet.
- Seerr has no "requested by" for a show Hearth's Request line asked for on someone's behalf: the
  Request line's own record names who texted.

### What is stale

`packages/core/src/stale-shows.ts` (`staleShow`, pure and unit tested). A show in Sonarr with
files on disk is stale when either:

- **Requested, never started:** it was asked for (the request app or the Request line) and no
  account on any media server has played any of it, **90 days** or more after it was added (the
  owner sets 30 to 365).
- **Everyone stopped watching:** somebody started it, nobody has played any of it for **90 days**
  or more (30 to 365), and nobody finished the latest season the library has.

Never stale, checked first:

| Why not | What it means |
| --- | --- |
| Anyone is watching it | Any account on any server partway through a season (a play in the last 60 days), the owner's own included; or any play inside the dropped days |
| Somebody finished the latest season on disk | They follow the show and are waiting for the next season |
| Added lately | The show was added, or asked for again, within the grace period (**30 days**; 7 to 180) |
| Kept | The owner unticked it once; it is on the Kept list until they undo that |
| A new season card | Part 2 has a card for it waiting for the owner's OK, or approved |
| Downloading | Sonarr's queue has something of it now |
| Nothing on disk | There is nothing to get back |
| Not asked for, never started | The owner added it by hand; Hearth leaves it alone |

Plays are matched to a Sonarr show by TVDB, TMDB or IMDb id, and, for a show a media server
matched to nothing or to something else, by name and year. A doubt counts as a play: it can only
keep a show off the sheet.

Hearth decides nothing at all when it cannot be sure: a media server not read in the last 26
hours (or whose last read failed), no media server linked, or a request app that does not
answer. The card then says why. A Sonarr that does not answer is left out, and that is said too.

### When Hearth looks

`apps/server/src/apps/stale-shows.ts` (`StaleShows`), plain code, on part 1's ten-minute timer:

- **Once a week.** A look that could not be made is tried again six hours later.
- **When a watched drive runs low:** less than **10%** free (the owner sets up to 50, or never)
  on two looks in a row, so one odd reading opens nothing. One review each time a drive drops
  below the line; not again until it has been back above it. The sheet says which drive. A
  review that could not be made then (a server unread) is not spent: it is tried again.
- **Look now** on the card (and Ember, when asked): reads the media servers first.

A look changes nothing on any app.

### The sheet

One Forge sheet, made by Hearth (layout `stale-shows`, like the Automated Rows lineup: no AI
writes it), with no conversation of its own. It waits under the Forge like any sheet. While no
plan has been made from it, the next look fills the same sheet again and keeps the owner's
choices; when nothing is stale any more, an untouched sheet is taken away. While a plan made from
it waits for the owner or runs, a look leaves it alone (one review at a time); once that plan
has ended the sheet is a record, and the next look makes a new one. At most 50 shows, the most
space first; the rest are on the next sheet.

The words:

- Title: "Shows nobody is watching".
- Under it: "3 shows nobody is watching, about 65.5 GB to get back. Untick a show to keep it:
  Hearth remembers, and will not suggest it again. Choose what goes for the rest, then approve
  one plan. Nothing is removed before that." With "Opened because Film is down to 5% free." when
  low space opened it.
- At the top: "You get back 65.5 GB" (it follows every tick and choice) and "3 of 3 ticked to
  go".
- Each show: a tick, its poster, its name and year, "Requested, never started" or "Everyone
  stopped watching", "Requested by jordan_p (Seerr) · Added Nov 24, 2025" (or "Nobody asked for
  it"), "Nobody has started it" or "Last watched Aug 31, 2026 by 1 account, 3 episodes watched",
  what goes, and what that gets back.
- What goes, per show: **Remove the whole show** ("Sonarr removes the show and deletes its
  files."), **Remove the seasons nobody reached** ("Season 2 is deleted and no longer monitored.
  The rest stays."; offered only when somebody started the show and a season on disk has no play
  by anyone), **Remove the files, keep it in Sonarr** ("Its files are deleted. The show stays
  listed in Sonarr, not monitored.").
- Suggested: the seasons nobody reached when somebody watched some of it (the whole show when
  every season on disk was started), the whole show when nobody started it.
- Unticked: "Kept. Hearth will not suggest it again." It is on the Kept list at once; ticking it
  again takes it off.
- The button: **Review the plan**, then the plan's own card with **Approve and run**.

### The plan

One of Hearth's ordinary plans, made with `requestedBy: "you"` so it always waits, from the
sheet's choices frozen at that moment (the Forge's own snapshot, so each step belongs to one
show). Before it is made, the media servers are read and every ticked show is decided again: one
that is no longer stale is left out, and the sheet says which and why.

- Title: "Remove 3 shows nobody is watching (65.5 GB)".
- Why: "You went through the shows nobody is watching in the Forge: 3 to remove, 1 kept. About
  65.5 GB comes back."
- If you approve: "Each show is checked again just before it goes: one that was watched since, or
  is downloading now, is skipped. Deleted files go to Sonarr's recycle bin if it has one,
  otherwise they are gone for good. If you decline, nothing changes."

The steps per show, in order:

| What goes | Steps |
| --- | --- |
| The whole show | `app-arr-delete` (series, `deleteFiles: true`); then, for each request app that has it, `app-seerr-remove` with `clear: "title"` |
| The seasons nobody reached | `app-arr-edit` (series, `monitoredSeasons` without those seasons), only when one of them is ticked; `app-sonarr-delete-file` with `seriesId` and `seasons: "2,3"`; then `app-seerr-remove` with `clear: "request"` for a request that asked only for seasons now gone |
| The files, show kept | `app-sonarr-set-monitored` (`seriesId`, `monitored: false`), only when the series is monitored; `app-sonarr-delete-file` with `seriesId` and `seasons: "all"`; then `app-seerr-remove` with `clear: "title"` |

New steps, both variants of ones Hearth had:

- **`app-sonarr-delete-file` by series and seasons** (`sonarr-season-files-step.ts`): the plan
  counts the files and their size and says where deleted files go; the run reads again and stops
  if a file has arrived in those seasons since (something was downloaded: nothing is deleted),
  deletes in one call, and reads back. The space freed is counted only when verified.
- **`app-seerr-remove` with `clear`**: unlike Stop tracking, nothing is marked as in the library,
  because the point is that it can be asked for again. `title` clears the title with every
  request for it; `request` removes one request.

One existing step says more than it did: `app-arr-delete` with `deleteFiles` now reports the
space the removed title took (as the app said just before removing it), so the plan's "Verified
space freed" counts whole shows too.

Each show stands alone (the Forge's per-item plans): a show that is skipped or fails never stops
the others, and a later step for a show whose earlier step did not complete is skipped.

**Before each step** (`StaleShows.check`, beside the Forge's own check that the owner did not
change their mind):

| Since the sheet was made | What happens |
| --- | --- |
| The owner changed it to Keep, or it is on the Kept list | Skipped: "You changed it to "Keep" after this plan was made." |
| Somebody played some of it | Skipped: "It was watched since the sheet was made." |
| Sonarr is downloading some of it | Skipped: "It is downloading now." |
| A new season of it got a card, or was approved | Skipped: "A new season of it is waiting for your OK or was approved." |
| A media server could not be read as the plan started | Every show skipped: Hearth cannot be sure nobody watched it since |

The media servers are read once for the plan, before its first show.

### The data (part 3)

No new table. The setting `stale_shows` holds the owner's numbers, the Kept list (show, title,
year, when), when Hearth last looked and what it said, the sheet's id, and what it remembers of
drives reading low. The sheet is an ordinary Forge sheet; its rows carry counts (accounts that
watched, episodes watched), the requester's name, and which Sonarr series each is.

### Who sees what (part 3)

- **The owner:** the sheet, and the **Shows nobody is watching** part of the Season followers
  card (what the last look found, **Look now**, **Open the list**, the numbers, the Kept list
  with **Suggest again**).
- **Ember:** reads `GET /api/stale-shows` and the sheet like any Forge sheet: counts, never who
  watched. The name of whoever asked for a show is there, as the owner asked. Ember may look
  (`POST /api/stale-shows/look`), which changes nothing on any app; the choices, the Kept list,
  the settings and Approve are the owner's (through a plan otherwise), and the removal is always
  a plan the owner approves. Part 1's rule stands: the list of followers stays on her never-list.
- **Viewers:** nothing.

### What part 3 never does

Remove, unmonitor or clear anything without the owner's approval of that one plan. Remove a show
anyone is watching. Suggest a show the owner kept. Send anyone's viewing anywhere, or show who
watched. Call an AI to decide what is stale.

## Decisions for the owner (made provisionally, easy to change)

Part 1:

1. **Where the list lives:** a card at the bottom of Home rows, since part 2's row lands there.
   Alternative: its own tab, or the Plex panel.
2. **On by default,** for every linked Plex, Jellyfin and Emby. There is no switch yet.
3. **Ember cannot read the list.** See Privacy. Alternative: let Ember read only the owner's own
   account.
4. **Hourly.** Part 2 only needs daily; hourly keeps the card current and costs one small
   request an hour on Plex.
5. **A finished season stays finished**, even when a later episode of it goes unwatched.
6. **"Stopped"** is the word for a partly watched season with no play for 60 days.

Part 2:

7. **An unanswered card comes back after 7 days** (or the day the season premieres), not every
   day: plans lapse after a day, and a daily card for a season months away would nag.
8. **An unmonitored series is turned on for the approved season only:** other seasons still
   ticked are unticked in the same save. Alternative: leave them ticked, which could let Sonarr
   grab old seasons the owner deleted.
9. **A show Sonarr has not got goes to Sonarr directly,** not through the request app, with the
   folder and profile the owner's series use most.
10. **The row is on by default only where Home rows is already set up** on that server, and
    that is worked out afresh until the owner chooses: setting up Home rows later turns it on.
11. **A tile lasts 4 weeks from when it went in,** however many more episodes arrive.
12. **A season already in the library when Hearth first looks gets no tile.**
13. **The card names who finished the season,** so Ember, who can see plans, sees that much.
    Alternative: say "2 people finished Season 1".
14. **Still to tighten:** every season of a followed show is decided again only when it gets a
    new play; a Sonarr linked later corrects earlier guesses at the next play, not daily.

Part 3:

15. **A show nobody asked for and nobody started is never stale.** The agreed rule names requested
    shows; one the owner added by hand is left alone. Alternative: list those too.
16. **"Landing" is the day Sonarr got the show.** Alternative: the day its first file arrived (a
    read per show).
17. **A dropped show with no season nobody reached suggests the whole show.** Somebody got a few
    episodes into its only season and stopped: there is no smaller thing to remove.
18. **Specials are never "a season nobody reached"** (part 1 does not count their plays); they go
    only with the whole show or all its files.
19. **Keep is remembered the moment a show is unticked,** not at Approve, so closing the sheet
    never loses it.
20. **Clearing the request app uses its Clear Data for a show that went** (so it can be asked for
    again at once), and only removes a request when seasons went.
21. **Low space is a share of the drive (10%),** on any drive Hearth watches, not only the one the
    shows are on: Hearth cannot always tell which drive a Sonarr folder is on.
22. **Hearth decides nothing when a media server was not read in the last day.** Safer than
    guessing; the card says why.
23. **No notification yet.** The sheet waits in the Forge (its count shows there) and on the card.
