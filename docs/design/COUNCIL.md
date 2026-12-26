# The Council

A room where the owner and a team of AI agents work on one task: they each propose a plan, argue
it out, agree on one, and then do the work together once the owner approves it. Asked for on
2026-12-23, to be usable from a phone. The same day the owner added "Resume a past chat": an
agent they have already been talking to, with all it knows, can take a seat, and the same picker
works for a War Room project. Later that day: a Council is started where a project is started,
and its team is chosen there (see "Starting one" and "The team").

Code: `packages/core/src/council.ts` (rules shared with the web app), `apps/server/src/council/`
(the service, the seats, the routes), `apps/server/src/engine/session-picker.ts` (past chats),
`apps/web/src/pages/Council.tsx`, `apps/web/src/components/council/` (the team picker and its
rules: `TeamPicker.tsx`, `team.ts`).

## Starting one

The owner's words: "start a project in the war room and then when I click on it it should be like
single agent multiple agents and then if you want multiple agents how many of what".

- **Home, Start a project.** Picking **War Room** brings one more question, **One agent** (a War
  Room project, as before) or **A team (Council)**. A team opens the seat pickers. The project's
  name is the Council's title, its description is the task (the name, when there is none), and its
  color is the color of the Council's project on Home.
- **The War Room, New project.** The same question and the same pickers.
- **The Council page, New Council.** The same pickers, with the background and the number of
  rounds, and it starts at once.
- From Home and the War Room the Council is made but **not started**: its room opens with the
  team listed and one **Start the discussion** button, so nothing runs (and no usage is spent)
  until the owner presses it. Each seat can still be switched to a past chat there. The team
  answers before Start too (12-24): a seat the owner names, or every seat for a question, replies
  in the room without starting a round, and the message box says "Ask the team anything now.
  Press Start the discussion when you want them to plan." What was said is in round 1's
  transcript.
- **Finding it again.** Council is in the sidebar. The War Room's **Open** menu lists Councils
  first (the four used last, then **All Councils**): that menu is where the War Room's projects
  are listed, and a Council's room is not a tab there, so it is the one place a team would
  otherwise be missing from. A tab was not used because the toolbar is full and a Council is not
  a view of the open project. On Home, the card of a Council's own project opens its room.
- On a phone (12-24, the owner starts teams from his phone): Home's dialog has **A team
  (Council)** as its own card next to the Lair, and picking it opens the seat pickers at once. One
  agent stays off a phone, since the War Room's page is for a tablet or computer, and there is no
  PC to pick, since a team works on the PC Hearth runs on.
- A team needs the War Room's engine as much as one agent does: the Council's routes are only
  there with it, and its seats are the engine's Claude Code and Codex. When the engine does not
  answer, the card is greyed out and the dialog says why, with **Check again**.

## The team

A team has two to six seats: none, one or two of each kind (`COUNCIL_TEAM` in
`packages/core/src/council.ts`). One of each is where the pickers start, and what a Council made
without a team gets. Six is the most (12-25): six answers still fit one screen as cards, and six
colors can still be told apart. The server refuses a seventh ("A team has at most 6 agents. Take
one away to add another."), and a picker's plus on a full team is not switched off: pressing it
adds nobody and says the same words (`addRefusal` in `components/council/team.ts`).

- The first seat of a kind carries the kind's own id (`claude-code`); a second ends in `-2`
  (`claude-code-2`) and is shown as "Claude Code 2", with a small 2 on its icon. It is the same
  program with the same switches, as a separate run: its own turn, its own conversation, its own
  copy of a past chat (two seats resumed from the same chat each fork it).
- Speaking order is kind by kind, a second seat right after its first. The devil's advocate and
  the plan's drafter rotate through that order, doubles included, so no seat is skipped and
  nobody has the role twice before everyone has had it once.
- Every agent is told who is in the room: how many agents, which of them can work with files, and
  when there is another seat of its own kind, that it is a separate agent with its own view.
- The plan names seats by number (`[Claude Code 2]`). A step for a second seat that is not there
  goes to the first of that kind; a step for a kind that is not in the team is not a step. The
  owner cannot hand a step to a seat outside the team either.
- `@Codex 2` calls the second Codex; the bare name is the first. `@everyone` is the team.
- Reviews: the chat seats read each result. A team with no chat seat free (none at all, or its
  only one wrote the step) still gets a second pair of eyes: the other seats read it, in the mode
  that changes nothing.
- A team of chat seats only cannot act outside this computer, so anything it asks for is the
  owner's to do by hand.
- A stored Council's seats are its team. Rows made before teams hold the four seats and read the
  same as ever.

## Names, pictures and badges

Asked for on 12-24: "every seat has a name and an Ember picture" and "who's talking is
obvious". Shared by the Council and the War Room (`packages/core/src/agents.ts`,
`apps/web/src/components/agents/AgentLook.tsx`).

- A seat's state holds `name`, `image` and `knowsMe` (in the `seats` JSON of the `councils`
  row, so no new columns). The pool is Ember's fourteen pictures in
  `apps/web/public/brand/ember-*`; they are handed out in a fixed order so defaults differ.
- The pickers suggest friendly names (Ash, Cinder, Spark, Kindle). A Council made without
  names (the API, or a row kept before names) calls each seat what its kind is called and
  gives each the first picture nobody wears (`councilProfiles`), so old Councils read as
  before.
- No two seats share a picture or a name (the server refuses; the picker greys out a worn
  picture and says whose it is). A name keeps letters, digits, spaces, hyphens and
  apostrophes: anything that would break `[Name]` in a plan or `@Name` in a message is dropped.
- Every agent is told its own name and the others', with what each runs on, and to call each
  other by name. Plans name seats by those names, and the owner calls them the same way. The
  kind names (`@Codex 2`) still work.
- Every message shows the picture, the name and a badge in words (an icon and the program's
  name, never a color alone). The owner's messages sit on the other side under "You".
- The War Room's agents (its engines) have the same: `engine/agents.ts`, kept in the engine's
  settings, the same in every project. There an agent is called what its program is called
  until the owner names it, and no agent's prompt changes until there is something to tell.

## The seat that knows the owner

The owner has a chat that already holds their background. A seat resumed from a past chat can
be marked **Knows me** (one seat at most; the mark does not follow a seat to another chat).

- Before round 1 it gets one turn of its own (`briefingPrompt`): what the others should know
  about the owner for this task. That message is in front of every seat when they plan.
- Its instructions: it holds the owner's background, answers the others' questions about
  them, offers what the discussion needs without being asked, shares only what the task
  needs, and never guesses.
- Every other seat is told that seat exists, by its name, and to ask it rather than ask the
  owner or guess.
- In the War Room the mark is set where a past chat is resumed (one agent per project). The
  agents there do not talk to each other, so the others are told to look for the answer in
  what that agent said, or to ask the owner to put the question to it.
- Nothing about the owner is ever written into code, tests or the project folder: what the
  seat knows lives in its own chat.

## Documents

Each room (a Council, a War Room project) has a Documents section: the owner's files and
folders, for every agent there (`apps/server/src/documents/`, `packages/core/src/documents.ts`,
`apps/web/src/components/documents/`).

- Hearth's copies live in its data folder, `room-documents/<kind>/<id>/files/`, with the
  folder itself as the index. Names are folder-relative and cleaned by one function used on
  both sides (`cleanDocumentPath`): no `..`, no drive or root, no dot-folders, no reserved
  names, and every path is checked to stay inside the room's folder.
- Working agents read copies in `Documents/` inside the room's project folder, brought up to
  date before each run and listed in `.git/info/exclude` so they are never committed or
  pushed. Only Hearth's own copies are ever replaced or removed there.
- Chat seats are given the text with their turn (plain text, .docx, .odt, and PDFs through a
  small built-in reader). What they cannot read is listed by name with the reason, and the
  page says so on that file's line. A seat that continues its own chat gets the documents
  again only when they changed.
- 25 MB a file, 200 MB and 300 files a room. Only the owner can open a room's documents
  (not an access key, a tablet, a TV or Ember).
- Removing a document, a Council or a project removes Hearth's copies only.

## The four kinds of seat

| Seat | Program | What it can do |
|---|---|---|
| Claude Code | `claude` | Works in the Council's folder and can look things up on the web (WebSearch, WebFetch): reads files, writes files while a step is being done. No shell, no connectors. |
| Claude | `claude` | Talks only. No tools at all. |
| Codex | `codex` | Works in the Council's folder in Codex's own sandbox (read-only while talking, workspace-write while working; its shell has no network) and can look things up with Codex's own web search. No add-ons or connectors. |
| ChatGPT | `codex` | Talks only. Its shell and every tool are switched off. |

Claude Code and Claude run on the owner's Claude sign-in, Codex and ChatGPT on their ChatGPT
sign-in, through the programs already on the PC. No API keys and no new services. If a program
is missing or signed out (`claude auth status --json`, `codex login status`), its two seats sit
out, the page says which and why, and the Council runs with the rest.

The switches, checked against Claude Code 2.1.330 and Codex 0.177.3 with `--help` and one small
live run each:

- Both Claude seats: `--safe-mode`, so a seat is the plain program with none of the owner's own
  instructions, memory, skills, add-ons or hooks (the first real run showed a seat opening its
  plan with its skill notes and a homelab briefing). Deny rules passed with `--settings` still
  apply in that mode.
- Claude (chat): `--tools "" --strict-mcp-config --disable-slash-commands --permission-prompts
  none --system-prompt <chat persona>`.
- Claude Code: `--tools` and `--allowedTools` set to `Read,Glob,Grep,WebSearch,WebFetch` (plus
  `Edit,Write` and `--permission-mode acceptEdits` while working), `--strict-mcp-config`,
  `--disable-slash-commands`, `--permission-prompts none`.
- Codex: `-s read-only` or `-s workspace-write`, `-c approval_policy="never"`,
  `-c mcp_servers={}`, `--disable plugins|apps|browser_use|computer_use`, `-c web_search="live"`. The owner's Codex
  settings are kept, because on Windows they hold the sandbox's setup and without them every
  command is refused.
- ChatGPT: `-s read-only --ignore-user-config --ignore-rules --disable shell_tool` (and the
  others), `-c web_search="disabled"`, with the chat persona in front of each turn (Codex has no
  system prompt switch).

A seat never gets Hearth's own tools (the vault's keys, `app_api`, plans): a Council's agents
have less reach than a War Room run, not more. Each turn is one run of the program that ends when
it answers; a new seat leaves no chat behind (`--no-session-persistence`, `--ephemeral`).

## How a Council goes

`draft -> rounds -> synthesis -> review -> doing -> done`

1. **Round 1, independent.** Every agent writes its own plan at the same time. None sees
   another's: the prompts are built before any reply exists, the replies are added to the
   transcript together afterwards, and the other plans of that round are also filtered out of
   what a seat is shown.
2. **Round 2 and later, debate.** Each agent says what is wrong with the others' plans and
   revises its own, ending with `VERDICT: AGREE` or `VERDICT: KEEP DEBATING`. One agent per round
   is the devil's advocate, told to argue the other side as well as it can be argued. The role
   rotates through the seats taking part.
3. **The cap.** The debate stops when everyone agrees, or at the number of rounds the owner chose
   (2 to 6, 3 by default), whichever comes first.
4. **Synthesis.** One agent drafts a single plan: numbered steps, an owner for each (a seat, or
   You), steps that reach outside marked `OUTSIDE:`. Claude Code drafts first; each time the owner
   sends the plan back, the next seat does. The others may object once.
5. **Review.** Nothing more happens until the owner approves the plan, edits it, or sends it
   back. Sending it back buys exactly one more round and a new draft.
6. **Doing.** Steps run in order. Claude Code and Codex carry theirs out in the Council's project
   folder (a War Room project, so the same folders and the same runners, `engine/runners.ts`). The
   chat seats review each result. A step owned by a chat seat is written in its reply. A step
   owned by You waits for the owner.

Every agent is given the whole task, the owner's background and the transcript on every turn.
The owner can post at any time: agents see it on their next turn, and when nothing is running the
agents they name answer at once, before Start as well as after. Stop ends every running agent together; Continue picks the same
phase up again. A Council found running when Hearth starts is marked interrupted, never resumed
by itself.

## Outside actions

Anything that touches the outside world (sending an email, submitting a form, posting, spending)
is a Hearth plan step the owner approves. Approvals are never bypassed:

- **In a Council an agent cannot do it.** Claude Code has no shell and no connectors, Codex has
  no network for its shell and no add-ons, and the chat seats have no tools. Both doers can
  search and read the web, which only reads. This is enforced by the programs'
  own switches above, not only asked of the agent.
- **What it asks for becomes a plan.** A step marked `OUTSIDE:`, or an `OUTSIDE ACTION:` /
  `CONTENT:` block in an agent's report, is recorded and proposed as a `council-outside-action`
  step (`packages/core/src/policy.ts`, always approve-first). The plan's page shows the exact
  words. The Council stops at that step until it is decided.
- **Only that plan runs it.** The step is planned only for an action a Council recorded, word for
  word; it runs only inside the plan the Council made, only once, and only when that plan was
  approved. Then the one agent is run for that one action as the War Room runs it with Full
  access, with the owner's own add-ons (that is where an email or a browser tool would come
  from), and each shell command still checked by Hearth.
- **Full access off means Hearth does not run it.** If Settings, Security does not allow Full
  access, the plan is refused and the owner does it by hand with what was prepared.

Hearth cannot look outside this computer, so the result is the agent's own report, kept in the
Council. Nothing sent can be taken back, and the plan says so.

## Resume a past chat

`engine/session-picker.ts` lists the chats Claude Code and Codex keep on a PC, read only:
`~/.claude/projects/<folder>/<id>.jsonl` and `~/.codex/sessions/<year>/<month>/<day>/rollout-*.jsonl`
(names from `~/.codex/session_index.jsonl`). Only the start and end of each file are read: one on
the test PC was over 500 MB. A chat's title, first words, folder and date are all that leave the
files.

The chosen chat joins as a copy made by the program itself, so the original is untouched:
`claude --resume <id> --fork-session`, and `codex exec fork <id> -`. The copy's new id (Claude's
`session_id`, Codex's `thread_id`) is kept, and later turns continue the copy (`--resume <new id>`,
`codex exec resume <new id> -`).

- **Council seat.** Its first turn makes the copy and carries the Council's task, background and
  transcript; later turns continue the copy and are sent only what is new. A resumed Claude or
  ChatGPT seat runs with the same no-tools switches as a new one.
- **War Room project.** The next message to that AI starts from the copy, which is the project's
  conversation from then on. The existing in-place continuation is unchanged.
- Chats stay on the PC they were made on. The picker names the PC; the War Room lists the PC the
  project is on, the Council the PC Hearth runs on.
- A chat that is gone fails clearly ("is not on this PC any more") and is not retried without it.

## Privacy and access

- The task and the background live in Hearth's database. They go to the agents in their prompts
  and are never written into the project folder (its description holds the title only).
- Council and past-chat routes need the signed-in owner like every route (default deny), and on
  top of that refuse access keys, home tablets, TVs and Ember. Ember cannot read a Council or the
  owner's past chats, and no plan can approve for them (`agent/hearth-api.ts`).
- The AI never sees secrets: a seat has no vault access at all.

## On a phone

One agent's card at a time, under a wrapped row of the agents' chips in their colors, with
Previous agent and Next agent (a swipe does the same). The message box is sticky above the tab
bar. The room refreshes itself every second or so while agents are working.

Motion (the owner's standing palette, used sparingly): words that shimmer only while an agent is
working, a ring around the seat that is thinking, a short rise for each arriving message, button
labels that swap (Approve plan, Approving), Stop and Continue swapping icons in one button, a tick
that draws itself when the plan is approved and when the work is done, and a shake with the
message when the new-Council form is refused. All of it stops under reduced motion.

Where a team is chosen: the seat pickers open under the choice that asked for them (the row grows
while they fade in, each kind arriving just after the one before, and closes a little quicker), a
count gives a small pop when a seat is added or taken away, the Start button's words swap with the
choice, and a refused form shakes with its message. Buttons are 44 pixels, the pickers go to one
column where there is little room, and Start stays in reach at the foot of the dialog. Under
reduced motion the pickers are simply there.

## The room, 12-24

What the owner asked for after using it, and how it was done.

- **In the War Room.** On a tablet or computer the Council opens at `/war-room/council(/:id)` in
  the War Room's frame (`pages/CouncilWarRoom.tsx`): its dark room and top bar, Home and back to
  the War Room. `/council` there goes on to it; on a phone `/war-room/council` goes to `/council`,
  which keeps the phone layout (the War Room's page is for a tablet or computer). A Council is not
  one of the War Room's project tabs: those are views of one engine project, in a toolbar that is
  full. Not built: a tab for it.
- **No doom scrolling.** First built as one block per round with folded older rounds. Replaced
  on 12-25 by one round at a time (see "The room, 12-25"). The "N new messages" chip of that
  version never showed: its count was read after it had been reset, so it was always 0.
- **Stop in reach.** Stop and Continue sit in the sticky message box with a line saying where
  the team is (`runLine.ts`). Stop also ends agents answering him.
- **Read aloud.** `PlayMessage` (the Lair's) on every agent message; Play round reads a round in
  order with each name first, one voice for all (voice profiles are the owner's own characters).
- **Replies.** An owner message can carry `replyTo` (a message id, and one quoted question):
  checked on the server, stored in two nullable columns (migration 0088), shown to the agents as
  "(Answering Ash's question: '...')", and it addresses the agent who wrote the message.
  Questions are sentences ending in "?" (`questions.ts`).
- **One step at a time.** In review each step is Approve, Skip or Change. Approve sends the plan
  with `skip: true` on skipped steps; they are stored as `skipped` with "You skipped this." and
  never run. Not built: sending one step back by itself.
- **The same box as the Lair's.** `MicButton` and `sendsOnEnter` (`components/cave/MicButton.tsx`)
  are shared by the Lair's chat box and the Council's; the paperclip adds files to Documents.

## The room, 12-25: one round at a time

The owner, after using the round blocks: "I need a button that takes me to the bottom. It should
default to the bottom. I'm still not liking the look and feel of navigating 4 agents. It should be
like 4 columns or something, it needs to be easier." Then: easy reading first, "I would rather
click than scroll", and the plan "takes too much space, it needs to be smaller, out of sight".

- **Pages** (`components/council/pages.ts`, nothing in it touches the screen). The transcript is
  cut into pages: the briefing, each round, each draft of the plan with what was said against it,
  each step of the work, and the answers to each thing the owner said. His words wait for the
  page they start and sit on top of it once (`lead`); a word in the middle of a round does not
  split the round. Hearth's notes go under the page they happened on. Agents at work are put on
  the page they are writing for, which is made if it is not there yet, so a round shows the
  moment it starts and its cards fill. A page's key does not change while it fills.
- **Cards** (`components/council/Rounds.tsx`). One card per agent, in speaking order, each in the
  seat's own color (header, name, badge, chip). A round has a card for every seat; other pages
  only for who spoke. Up to four side by side, five or six as three across and two down, and on a
  tablet held upright four become two and two (`gridShape`). The cards are sized from the window
  (`useFitToScreen` measures what is above and below them), so a round fits the screen with no
  scrolling in the War Room's frame; on a phone the round fits from its Previous and Next down to
  the message box.
- **Clicks, not scrolling.** Previous, Next, Latest and a list of every page; the arrow keys too.
  "Read full answer" turns the page into one agent's whole answer with the agents' chips and
  Previous agent / Next agent (arrow keys, Escape). It is a view of the page, not a dialog, so
  the message box stays usable while he reads. A phone always shows one card under the chips.
- **He is never moved.** The page he is on is kept by its key. A new page lights Latest with a
  dot. The room goes to a new page by itself only right after something he did that makes one
  (sending a message, Start, approving the plan or sending it back).
- **Out of sight until asked for.** The plan is one line with a count of the steps that need him
  (`planLine` in `plan.ts`), and Questions and Task and files are a button each; each opens the
  shared side sheet. Approving or sending back puts the plan away again.
- **Whole conversation.** The other way to read, remembered per device: every page under the one
  before, opening at the newest message and staying there, with Latest above the message box
  whenever he is not at the bottom, and Copy all.
- **Six colors** (`SEAT_COLORS` in `lib/theme.ts`, `--color-seat-1..6`). One per seat by its
  place in the speaking order, not per kind, so two Claude Codes differ. Picked with the data-viz
  palette check for all pairs: told apart with protanopia and deuteranopia (worst pair 10.2,
  target 8), with full color vision (17.4, floor 15), 3:1 on every theme's surfaces. A second
  list of the same hues is used on a light surface. Names in color are leaned toward the theme's
  ink so small text keeps its contrast, and color is never the only sign.

Taken from the owner's older Crew app (he liked how it read): every agent in one steady color
with its name in that color; a teammate's name inside a message in that teammate's color; Copy all;
Copy that also works on a plain http address; Hearth's own notes kept off the answers (one quiet
line, the rest behind a tap); opening at the newest message. Left out: a chat list per agent (a
Council is one shared room, and the cards already give each agent its own place), per-agent
voices (voice profiles are the owner's own characters; a voice per seat needs a picker of its
own), the Pause-all bar (Stop is already always in reach and ends every agent), long-press to
reorder (seats keep speaking order, which also decides the devil's advocate), the Usage tab and
phone alerts (both are Hearth-wide features, not the room's).

## Choices the owner may want to change

- Claude Code has no shell in a Council (so it cannot run programs or tests there). It keeps
  outside actions impossible rather than merely discouraged.
- Ember cannot read Councils at all.
- An approved outside action needs Full access to be allowed in Security; it does not ask for a
  passkey like a protected system does.
- A Council's copies of past chats are chats of their own afterwards, so they show in the picker.
- The room polls; it does not use the War Room's live connection.

## Not built yet

- A Council on another PC of the account (seats run on the PC Hearth runs on).
- Changing the team, the task or the background after the Council is made (a seat's chat can
  be changed; adding or removing a seat cannot).
- Three or more of one kind, or more than six seats.
- A voice of its own for each seat, and a bell notice when an agent asks the owner something.
- Voice, and a bell notice when the plan is ready.
- Documents for a War Room project that lives on another PC.
- Changing a seat's name or picture after the Council has started.
- Models and thinking levels per seat (each program's default is used).
- Running approved outside actions against real services is untested: it depends on which
  add-ons the owner's Claude Code and Codex have.
