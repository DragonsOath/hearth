# Privacy

Hearth runs on your own computer. Your settings, your homelab's memory, your conversations with
Ember and your passwords stay there, in a folder you own. Dragon's Oath, which makes Hearth, does
not run a copy of your Hearth and does not receive your data.

Hearth does talk to the internet in some places: to check for updates, to reach services you
connect, and to the AI you pick. This page lists every one of those, what is sent, and how to
turn it off. It describes the code in this repository. The Premium package is not in this
repository, so this page cannot speak for anything it adds.

Any service Hearth talks to sees your internet address, as with any website you visit.

## No tracking

Hearth has no analytics, no usage statistics, no crash reporting and no advertising, in the
server, the web app, or the Android apps. Nobody is told how you use Hearth.

When Hearth runs Claude Code against a local Ollama model, it switches off Claude Code's own
update checks and reporting, so nothing goes to Anthropic. When you use Claude Code or Codex
themselves, their own settings and terms apply (see [Your AI](#your-ai)).

## What Hearth keeps on your computer

Everything lives in Hearth's folder: `~/hearth` on Linux and `%LOCALAPPDATA%\Hearth` on Windows,
unless you chose another place when installing.

- **Data** (`data`): Hearth's database. Your settings, the systems it watches, plans and their
  results, the audit log of every change, Ember's memory of your homelab, your conversations,
  monitoring history, notifications, and your Shared Vault folders and invites.
- **Secure Vault**: API keys and passwords, encrypted. Everyday keys Hearth uses on its own are
  sealed with a key kept apart from the data (in the `keys` folder on Linux, protected by your
  Windows account on Windows), so a copy of the data folder alone can't open them. Protected
  entries open only with your password, passkey or recovery key. The AI never sees any of them:
  Hearth uses a key for it and shows it only the result.
- **Backups** (`backups`): daily copies of the database, plus a readable summary, on this
  computer. Secrets stay encrypted inside them. Copies that leave the computer are encrypted
  whole. The Lab Blueprint (Settings, Backups) is encrypted so only your recovery key opens it,
  and goes only where you choose.
- **Logs**: on Linux, your system's journal (`journalctl --user -u hearth`); on Windows,
  `hearth.log` and `hearth.err.log` in Hearth's folder. Secret-looking values are removed before
  anything is logged.
- **Downloads it needs**: the voice pack, Studio's picture models, and update files, once each.

Claude Code and Codex keep their own conversation records in your home folder, as they do when
you use them without Hearth.

## Your AI

Ember is one of three programs you choose, run with your own account:

- **Claude Code** sends to Anthropic.
- **Codex** sends to OpenAI.
- **Ollama** stays on your computer, or on another computer of yours if you point Hearth at it.

What goes to the AI: your message, the conversation so far, Ember's instructions, what Hearth
remembers that is relevant, and whatever Ember's tools read to answer you (an app's status, a
log, a file, a web page). Passwords and keys from the Secure Vault are never sent. What the AI
provider does with it is set by your account with them and their terms, not by Hearth.

Ember can also search the web and open websites in its own browser on your computer, when it
needs to look something up. **Remote Control** (`/rc`) is something you turn on: it shows that
conversation in your Claude app and at claude.ai too.

Hearth's panels, monitoring and step-by-step building work with no AI at all.

## Every outside connection

### On by default

- **Update checks (GitHub).** Every 6 hours Hearth asks GitHub for the list of Hearth releases.
  Nothing about you is sent. Turn it off in Settings, About, **Check for updates**; then it asks
  only when you press **Check now**.
- **Installing an update (GitHub and Sigstore).** When you update, Hearth downloads the release
  from GitHub and checks it against GitHub's build record and Sigstore's public signing records
  before anything runs.

### When you use a feature

- **Torrent protection (address echo sites).** If Hearth watches a torrent app, every 10 minutes
  it asks `api.ipify.org` or `icanhazip.com` "what is my address?", once from this computer and
  once from inside the torrent app's network, to prove the torrent app is behind your VPN. The
  first check downloads a small network tool (`nicolaka/netshoot`) from Docker Hub. Plans that
  change a VPN ask `ipinfo.io` or `api.ipify.org` the same question from inside the VPN, before
  and after. The sites see only your addresses, which is the point of the check.
- **Weather.** Only once you add a place. Its coordinates go to the US National Weather Service
  (`api.weather.gov`) in the US, or to Open-Meteo elsewhere. Finding the place sends what you
  type to Open-Meteo's place search, or a US ZIP code to `zippopotam.us`.
- **Posters.** The Seerr panel's posters come from TMDB's image server, fetched by Hearth: only
  the picture's file name is sent. Trailers play through YouTube's embedded player in your
  browser.
- **Music videos.** For the home dashboard's now-playing card, the song's title and artist are
  sent to YouTube Music's public search. The video plays through YouTube's player in your
  browser.
- **Media Importer.** A song's title and artist go to MusicBrainz and the Cover Art Archive to
  name it and find its cover. Its download tool (yt-dlp) comes from PyPI, and it downloads from
  the sites you import from.
- **Standard voice.** The first time it is needed, Hearth downloads its voice pack once (pinned
  packages from the npm registry and voice models from Hugging Face). After that, speaking and
  listening happen on your computer and nothing is sent. The optional speech servers come from
  Docker Hub, with voice files from Hearth's GitHub releases.
- **Device voice and dictation** use your browser's or phone's own speech features. Voices the
  browser marks as online (often named "Online" or "Natural"), and the browser's speech
  recognition, may run on the browser maker's servers. Hearth prefers on-device voices and labels
  the others.
- **Studio.** Three picture models download once (from Google's MediaPipe storage and the OpenCV
  project on GitHub). Finding and recognising faces then runs on your computer. If you add an
  ElevenLabs key, a trailer's narration text goes to ElevenLabs with your key.
- **Building a homelab.** Plans you approve download Docker and Tailscale from their official
  package sites, and apps from their image registries (such as Docker Hub).

### Accounts you connect

These go only to the service you connect, with the key or sign-in you give it, kept in the Secure
Vault:

- Plex (`plex.tv`, to link your account), Tailscale's and Cloudflare's own APIs, GitHub (the War
  Room, through your own GitHub sign-in), YouTube Music, calendars and music accounts through
  Home Assistant, and cloud storage you pick for the Lab Blueprint (S3-compatible storage or
  WebDAV).
- Your own apps (Radarr, Plex, Immich and the rest) are reached at the addresses you give, usually
  on your own network.

### Notifications

Each one is off until you set it up, and sends the notification's title and text:

- **Email** through the mail server you enter.
- **Discord** through your webhook or your own bot (Discord's servers).
- **Telegram** through your bot (Telegram's servers).
- **ntfy** through `ntfy.sh` or your own ntfy server. On `ntfy.sh`, anyone who knows a topic can
  read it, so pick one that is hard to guess.
- **Webhook** to any address you enter.
- **Browser push** through your browser's push service (Google, Mozilla, Apple or Microsoft). The
  message is encrypted for your device, so the push service can't read it.
- **The official Hearth bot** (Discord, one click). This one goes through a relay that Dragon's
  Oath runs on Cloudflare. It keeps a random id for your Hearth, a hashed secret, and the ids and
  names of the Discord servers you added it to. Messages and button presses pass through it to
  Discord and back, and are not stored. Use a webhook or your own bot if you'd rather not.

### Premium

Hearth goes to Dragon's Oath's licence service (`licence.dragonsoath.com`) only when Premium needs
it, never on a schedule:

- **Entering a code**: the code and a random id for this Hearth. The service keeps which code was
  used for which id, and when. It also tells Hearth which licences were taken back.
- **Getting the Premium package**: your licence and the package version, after a code is entered,
  or at start when a licensed Hearth is missing its package (such as after an update).
- **Moving Premium** to a new Hearth: the licence and the new Hearth's random id.

A licence key someone gives you directly is checked on your computer, with no call at all.

### More PCs, one account

Linked PCs talk to each other directly, over your home network or Tailscale. While a new PC looks
for your Hearth during setup, it asks the addresses on its home network and your Tailscale
devices whether a Hearth answers. Nothing goes through Dragon's Oath.

## Shared Vault and Hearth Camera

Shared photos and videos are kept in your own Immich, on your computer.

- **Outside access** is a tunnel on your own Cloudflare account. Invite links and photos from the
  people you invite travel through Cloudflare's network to your home. The tunnel reaches only the
  invite page and Immich, never the rest of Hearth.
- **Invites**: Hearth keeps a fingerprint of each invite link, never the link itself.
- **What invited people send**: only the photos and videos they put in the phone's Hearth Shared
  folder (or, on iPhone, the shared album), with whatever the files carry, such as when and
  where they were taken. Hearth Camera adds a location only if they turn on **Location tag**.
  Joining makes them an Immich account on your computer, under the name you typed for the invite.
- **Hearth Camera** is downloaded from Hearth's GitHub releases, and checks GitHub for a newer
  version when it opens. It sends nothing to Dragon's Oath.

## Deleting your data

- **Conversations**: right-click (or press and hold) one, then **Delete**.
- **Memory**: delete entries under Memory; they wait in **Recently deleted**.
- **Secure Vault**: remove any entry.
- **Devices and notifications**: sign a device out in **PCs and devices**; remove a notification
  channel.
- **Shared Vault**: **Remove person**, **Delete from the vault** (Immich's trash, until it
  empties), and **Turn off** outside access, which removes the tunnel and the addresses Hearth
  made. Deleting never touches the copies on anyone's phone.
- **Everything**: uninstall Hearth (see the [README](README.md#install)). It asks before
  deleting Hearth's folder, which holds all of the above. Delete your Lab Blueprint copies and
  off-machine backups wherever you keep them.

Data you sent to an AI provider, a notification service or another connected service is kept
under that service's own terms.

## Questions

Ask through the route in [SECURITY.md](SECURITY.md). For what the AI can and can't do on your
computer, see [docs/TRUST.md](docs/TRUST.md).
