# Text requests (the Request line)

People on a shared media server text the owner "can you get this movie?". They will not open a
request app, however nice it looks. So they keep texting, and Hearth turns each ask into one
approval for the owner. Approving sends the request through the request app the owner already
has (Seerr, Overseerr or Jellyseerr).

The owner chose ordinary texts (12-24): free, and nothing new for family to install. The Hearth
app on an Android phone passes texts on. That phone is either a spare one with its own number
("a phone just for requests") or the owner's own.

## How it fits together

```
friend's phone ──SMS──▶ Android phone (Hearth app) ──HTTPS, relay key──▶ Hearth
                        ◀──SMS── sends what Hearth asks ◀──long poll────
                                                          │
                              rules, then Ember's AI (no tools) for unclear texts
                              the request app's own search finds the real title
                                                          │
                              one plan (app-seerr-request) waits for the owner
                              Home, Notifications, a Discord button, or a YES by text
                                                          │
                              approved: the request app is asked, the friend is texted
```

Nothing here is a second system. It reuses:

- **Plans and approvals** (`jobs/engine.ts`). The approval is an ordinary plan with one
  `app-seerr-request` step (`apps/seerr-ops.ts`), so it has a fingerprint, expires after a day,
  shows on the Jobs page, is audited, and reads the request back from Seerr.
- **"N things need you"** (`web/lib/attention.ts`). A text request counts once, as its own card.
- **Seerr's search and title pages** (`apps/seerr-panel.ts`) for the real title, the poster,
  the seasons, and what is already in the library or requested.
- **Ember's no-tools ask** (`agents.suggest`, the one Curator uses), asked lightly.
- **Notifications** (`notify/notifier.ts`): the "Needs your attention" destinations, quiet
  hours, and the bots' buttons (the same press path as movie night RSVPs).
- **Access keys** (`auth/tokens.ts`) for the phone, and the app's existing sign-in for making it.
- **Shared Vault's people** are offered when adding someone; a number is kept beside them.

## The phone

`apps/android/app/.../requestline`. Off by default; none of it runs until the owner presses
**Use this phone** on Settings, Request line, inside the app.

- The page asks Hearth for a relay key (`POST /api/text-requests/phone`, owner only) and hands
  it to the app (`HearthApp.requestLineStart`). The app says in its own window what will happen,
  then asks Android for `RECEIVE_SMS` and `SEND_SMS`. Without both, nothing is kept or started.
- `SmsReceiver` (the backup way) gets each incoming plain text. `Rules.shouldForward` decides **on the phone** whether
  it leaves: never while off, never a short code or a named sender (banks, sign-in codes), never
  a blocked number. On a phone just for requests, every text from a person's number goes. On the
  owner's own phone, only a text with a request word in it from someone on the list, or a plain
  ask for something to watch from anyone else. While Ember waits on an answer to its question
  (up to a day), that person's next short text (120 characters or fewer, such as "3") also goes:
  Hearth lists those numbers as `answering` in the phone's config. Everything else never leaves
  the phone.
- `ChatListener` (a `NotificationListenerService`) is the first way a message is seen, and the
  only way for most: chat messages (RCS), picture messages (MMS) and group chats are never
  broadcast as `SMS_RECEIVED`, so the messaging app's notification is the one place another app
  can see them. It reads notifications from the default messaging app or a known one only
  (`Chat.MESSAGING_APPS`), copies what one says into `Chat.Note` (`ChatReader`: the messaging
  style's messages with sender and time, a group's title, folded lines, or plain title and
  text), and `Chat.toForward` decides with the same `Rules.shouldForward`. The phone's own
  messages, a stack's bare summary, anything still in progress, a picture with no words, and
  history from before the line was on or older than fifteen minutes are left out.
  - The sender is usually a contact's name. `Chat.numberOf` puts a number to it: the address
    the app gave, a number shown as the name, the person on Hearth's list with that name
    (`config.people`), then the phone's contacts (`READ_CONTACTS`, asked only when chat
    messages are turned on). Nobody it can put a number to: the message stays on the phone.
  - Once each: `Chat.Seen` (kept in `LineStore`) remembers who said what and when. A
    notification posted again, a message both folded and on its own, and a text that
    `SmsReceiver` saw too are passed on once (same number, same words, within two minutes).
    Hearth checks the same thing for a message seen both ways.
  - Each message goes with `via: "chat"`, a `thread` (the app's package and the conversation's
    lasting id) and, in a group, `group`. Hearth keeps them on the request and hands `thread`
    back with every reply.
  - Replies: `ChatListener.reply` fires the notification's own Reply (`RemoteInput`) for that
    conversation, so the answer lands in the same chat or group. No Reply to use (the app was
    restarted, the notification's action is gone) or a picture to send: `SmsManager`, to that
    person's number. The phone reports `via` (`chat`, `mms`, `sms`).
  - Notification access is Android's own setting, turned on by the owner after a plain
    explanation (`askForChatMessages`). The phone tells Hearth how it is reading (`paths` on
    the outbox poll), and the page says so.
- `RequestLineService` (a foreground service of type `remoteMessaging`, with one quiet
  notification) holds a long poll to Hearth for texts to send, sends each once with
  `SmsManager`, and reports what the phone said happened. It carries on after a restart.
- A text marked `picture` (the arrival text) goes as a picture message. The phone fetches the
  picture from Hearth with its key, `Mms.sendRequest` writes one MMS message (an `M-Send.req`
  with the JPEG and the words, by the OMA encoding; Android has no public writer for it), and
  `SmsManager.sendMultimediaMessage` sends it from a file only Android's messaging service is
  allowed to read. If that cannot start, the carrier refuses it, or no answer comes in 75
  seconds, the same words go as an ordinary text and Hearth is told `picture: false`. Hearth is
  never opened to the internet to host the picture.
- Permissions are the minimum: the two for texts, the foreground service, the notification, and
  starting after boot. No contacts, no call log, no reading of stored messages. The app is
  sideloaded, so Play's SMS policy does not apply; the trade-off is that the one Hearth app now
  lists text permissions (asked for only when the Request line is turned on).

The relay key (`dcr_...`, kind `relay`) opens four routes and nothing else:
`POST /api/text-relay/incoming`, `GET /api/text-relay/outbox`, `POST /api/text-relay/outbox/:id`
and `GET /api/text-relay/outbox/:id/picture` (the picture of a text still waiting to be sent).
It cannot read the list, approve, or reach any other page. Like every access key it works on
the home network or Tailscale only. So a key is never made for an app that reached Hearth
through its internet address (`POST /api/text-requests/phone` answers 409 there, and the page
offers **Use the home address instead** before the button is ever pressed): the app moves
itself to the first home or Tailscale address that answers (`Addresses.kt`), signed in with a
fresh one-time code. One phone at a time; **Disconnect** ends the key at once.

## Reading a text

`texts/parse.ts` (pure) and `texts/service.ts`.

1. Plain asks are read by rule: the title, movie or show, the season ("the new season", "season
   3", "seasons 1-3"), a year. A rule match that names something to watch is taken as it is.
2. Anything less clear goes to Ember's AI when one is connected: one question, no tools, a fixed
   JSON answer. Its clear "no" is final; an answer in any other shape counts as no answer and the
   rules decide. Without an AI, plain asks still work.
3. The title is looked up with the request app's search. Exactly one title called that is the
   answer. Several get **one** short question by text; the reply picks one by number, year or
   kind. There is never a second question: a still unclear answer becomes Ember's best guess,
   marked as a guess on the card. Nobody needs the exact title (owner 12-27): where it streams
   ("on HBO") and unsure words ("idk", "maybe") are left out, and when nothing matches, shorter
   searches are tried, then Ember's AI reads the whole text. A title found that way is a guess.
   Only then is the person asked what it is called ("Close is fine").
4. Already in the library, or already requested: said instead of asked (automatically, or left
   for the owner when that switch is off).
5. Otherwise one plan waits for the owner.

A request that does not work at any point (the request app is down or refuses, nothing is called
that) is never dropped quietly. It waits on the owner with the reason, they are told like any
other, and they can try again or clear it. The requester is not texted about Hearth's own
trouble, and never told "approved" unless the request app really took it.

### A conversation, not one text (owner 12-28)

- **Several titles** (`parseAsks`): "x, y and z", "maybe even", "also", and lists after "can you
  get:" (one title per line, numbered or bulleted), at most five. A whole text that is one real
  title ("Law and Order") stays one. All rows of one text share one `at`. Clear titles go straight
  on (no yes/no each: the answer names every title, so a wrong one is easy to say); unclear ones
  queue their questions (`waiting`). `sayAll` sends one answer for the text, then the card for
  each title already there, then the first question. The owner gets one notice (`announceAll`;
  Discord buttons per title) and the web list groups them under **Approve all**.
- **Partly there**: a show asked for whole, with some seasons in the library, asks only for the
  missing seasons and says which they have. Another season of a show already asked for is its
  own request (the "already asked" check compares seasons).
- **Before anything else** (`read`): a reaction (`isReaction`) is ignored even while a question
  is open; "any update?" / "is X here yet?" (`parseStatus`) answers with their requests' states
  and repeats an open question; "never mind X" / "cancel that" (`parseCancel`) dismisses a
  request still waiting (its plan is declined without a "sorry" text) and tells the owner about
  one already approved. After an open question: small talk (`isSmallTalk`) gets no reply, and
  "season 2 too" (`parseMoreSeasons`) adds to the show asked for in the last day.

## When it lands

Approving answers "Approved: {title}. I'll text you when it lands." (the owner's own wording if
they wrote one; with the arrival text off, Hearth's wording does not promise it).

Every two minutes (`tick`), and on **Check now**, each requested title is looked up in the
request app. Once it is available the request becomes `ready` and, once, the arrival text goes:

- The sentence is the `ready` wording ("New on {server}: {title}, your request.").
- `{server}` is the owner's own name for their media server when they typed one (`serverName`
  in the settings). Left empty, it is the name they gave the server itself at setup, read from
  it and kept half an hour (`detectServerName`): Plex's `friendlyName`, Jellyfin's or Emby's
  `ServerName`. With several servers, an arrival names the one the title landed on, the one the
  watch link opens; other texts name the first (Plex before Jellyfin before Emby). If no name
  can be read: this Hearth's own name when the owner gave it one, else the apps' names ("Plex",
  "Plex or Jellyfin"), else "the library". Settings says which is in use. Nothing is hard-coded.
- "Watch the trailer: ..." is the title's own YouTube trailer from the request app's TMDB data
  (`trailerOf`), never a search. "Watch on Plex: ..." is `watchUrl` from Curator's Watch it: the
  item on app.plex.tv, which works for the people the library is shared with. A Jellyfin or
  Emby link is added only when that server has a public https address; a home address is never
  put in a text. A link that cannot be made is left out.
- The picture is `makeBanner` (media/banner.ts), the same drawing as the Discord "new in your
  library" banner: the title on its backdrop with its poster, with two lines the owner can
  rewrite like the texts: `bannerTop` above the title ("New on {server}") and `bannerLabel` in
  the pill ("Your request"). It is made as a JPEG and drawn again at a lower quality until it is
  under 280 KB, which carriers accept. If it cannot be drawn, the words go alone. It is kept
  beside the text in `text_message_pictures` and removed with it.

### Already in the library

The answer that a title is already in the library (`tellHave`, sent automatically or when the
owner presses to tell them) is built by the same code as the arrival text (`withLinks`): the
`available` wording ("Good news: {title} is already on {server}."), the title's own trailer, the
watch link, and the banner, with its own two lines (`haveTop`, "Already on {server}", and
`haveLabel`, "Ready to watch"). `{server}` names the server that has the title. The same switch
(`readyPicture`) and the same fallback apply: no picture when it is off, cannot be drawn or is
too large, and the phone sends the words alone when a picture message does not go. If the title
cannot be read from the request app at that moment, the sentence goes on its own. "Already
requested" stays one sentence: there is nothing to watch yet.

## Safety

- **Never automatic.** The plan is made as the owner's own (`requestedBy: "you"`), which the
  engine always holds for approval, whatever Autonomy says. A test proves it with a policy that
  would allow it.
- **A text is something a stranger wrote.** It is never put in a plan's title or reason (the
  plan names the person as the owner named them, and the title as the request app has it). The
  whole `/api/text-requests` tree is on Ember's never-list, and the workspace every page reads
  carries only a count and plan ids. The AI that reads a text has no tools, is told the text is
  data, and can only answer in a shape whose one effect is a search query.
- **Strangers.** Read by rule only, never an AI, never a reply. One waits for Allow or Block at a
  time per number, five in all; the rest are dropped.
- **Limits.** Read from one number: 6 in ten minutes, 30 a day; from all numbers together: 200
  an hour. Sent to one number: 6 an hour, 20 a day, so two machines answering each other stop. A
  text the phone never fetched within six hours is not sent late. The log is kept 90 days.
- **Every text is logged** (`text_messages`), in and out, with what happened. A text that was
  not a request is counted without its words.
- **No secrets in logs.** The phone logs that Hearth was unreachable, never a key, a number or a
  text. Hearth logs nothing about a text's contents.
- **Approving from Discord.** Buttons are only added once the owner linked one Discord account:
  a "This is me" press there, then a yes in Hearth, signed in. Anyone else's press is refused.
- **Approving by text.** Off by default, and only with a phone just for requests. YES or NO
  from the owner's own number answers the newest waiting request and nothing else, and a text
  comes back naming what was decided. A sender can be faked by someone determined, and the
  phone is trusted to say who a text is from (whoever held its key could claim the owner's
  number); the page says it is a convenience and not a lock, and the worst case is one request
  from someone on the list being approved.

## Test mode

**Send a test text** runs a text through everything above. Its replies are logged as "Test, not
sent" and never queued for the phone. Approving a test's card is a real approval and makes the
real request, which the card says.

## Motion

From the high-craft palette, each tied to a change of state: text state swaps on every button
that waits (Approve, Approving, Approved), a drawn tick on success, a short shake beside the
message when a name or number is refused, a skeleton under the poster and the page while they
load, shimmering words only while Ember reads a test text, and a decided card settling out. All
of it stops under reduced motion.

## Ember sets it up

Hearth's rule is approval, not incapability: what the owner can do on the page, Ember does
through a plan they approve (`texts/ember-ops.ts`).

- **Reading.** `GET /api/request-line` (the owner and Ember; never an access key) answers what
  is ready and missing, who can ask (names and their numbers, typed by the owner), Shared Vault
  people who could be added (names only), the switches, the words, the server's name, whether a
  phone is connected, the exact phone steps, and a count of requests waiting. It never carries a
  text, a request, a number that is not on the list, or the phone's key. `/api/text-requests`
  and `/api/text-relay` stay on Ember's never-list (`agent/hearth-api.ts`), read or changed,
  directly or as a `hearth-api-call` plan.
- **Changing.** The `request-line` plan step (serviceId `hearth`), one change per step:
  `add-person` (name, phone), `remove-person` (name or phone) or `set` (a JSON of the page's
  settings: `enabled`, `mode`, the switches, `serverName`, `ownerPhone`, `approveByText` and
  `wording`). It is a guardrail action: it waits for the owner whatever Autonomy says. Planning
  reads the Request line and shows each change's before and after, drops what is already so,
  and refuses a bad number, an unknown setting or an unclear name before the owner is asked
  anything. Running checks again, makes the change through the same service methods the page
  uses, and reads it back.
- **Never.** Asked to approve or decline a request, allow or block a number, connect the phone,
  touch its key, link Discord or send a text, the step is refused in words that say whose it is.
  Approving a text request is approving a plan, which Ember cannot do for any plan. The phone is
  paired on the phone itself (Android asks its owner for the permissions), so Ember explains it
  with `REQUEST_LINE_PHONE_STEPS`.

## Not built yet

- Asking in the requester's name in Seerr (its `userId`), so Seerr's own notices reach them.
- Requests for music and books (Lidarr, Chaptarr), which Curator already knows how to plan.
- iPhone. There is no way for an app to read texts there.
