# Issues & ideas: the to-do list

The owner's direction (2026-10-09): Ember should be observant while it works, mention meaningful
secondary problems briefly without derailing the task, and keep a persistent list of issues,
tasks, and ideas with them, so they do not have to remember everything themselves.

## Model

`todo_items` + `todo_events` (migration 0030), `apps/server/src/todos/service.ts`.

- Category issue / task / idea; priority high / medium / low; status open, investigating, waiting
  for approval, deferred, resolved, dismissed, plus **suggested** (noticed by Ember, not on
  the list: `saved_at` is null).
- Each item: stable number (#12), title, description, affected services, project (memory
  project), evidence (same shape as Cave evidence), next action, the conversation it came from,
  linked jobs, source (you / Ember), created / saved / resolved times.
- Every change is an event (who, what, from and to status, conversation). Nothing is rewritten.
- Why a new table rather than `project_tasks`: project tasks are one project's checklist (project
  required, four statuses). Items here cross projects and systems; they link to projects instead
  and show on the project's Tasks tab.

## What Ember may do

Server-enforced (`cave/todo-words.ts` reads the owner's own message; the AI cannot grant itself
anything):

| Action | Allowed when |
| --- | --- |
| `note_finding` (suggest) | always, max two per answer, refused for duplicates and for things dismissed in the last 30 days |
| `save_todo` (onto the list) | the message asked: "add it to the list", "remind me later", "back burner", "track that"... |
| `update_todo` resolved | the message says it is done / fixed ("mark that done") |
| `update_todo` dismissed | the message says to drop it ("we can ignore that"); suggestions too |
| `update_todo` deferred | the message says later / back burner |
| `update_todo` investigating | the AI is actually working on it (not in chat or brainstorm mode) |
| priority | the message asked |
| notes, next action | always (they only add history) |

An explicit request saves at once, with no second confirmation. Saving an item never authorizes
work on it: plans still need the owner's exact approval, and all jurisdiction, credential, and
protected-infrastructure rules are unchanged.

## Conversation

- The system prompt asks it to notice meaningful secondary problems, record them with
  `note_finding`, and mention them in one sentence at the end without changing course.
- Each message's context includes the items raised or worked on in this conversation, in order
  (so "that", "the one you just mentioned", "the second one" resolve), the open list (not for
  small talk), deferred items when asked about the list, and the full item with its history when
  it is the subject (focus `todo`).
- "Let's work on #3 now" counts as a build request. The item is set investigating, its history
  and linked plans are picked up, and a plan proposed with `todoNumber` is linked to it. The item
  follows its plans: waiting for approval while one waits, investigating while one runs, back to
  open if one is declined or fails (noted in its history). A successful plan is noted, but the
  item is not closed.

## Is it still happening?

For issues tied to watched systems, `Todos.checks` compares what monitoring sees now with the item:
**still happening** (open incident, failing checks, failing in-app health, or incidents since it
was saved), **looks resolved** (every affected system has passed its checks since it was saved,
with no incidents; noted that intermittent problems may not show), or **not verified**. This is
shown and given to the AI; it never closes anything.

## Command center

- `/todo` (sidebar "To-do" with a badge; phones: More > To-do). See "Reading the list" below.
- Under Ember answers: what it noticed (Add to list / Later / Ignore) and items it saved.
- "Work on it with Ember" reopens the conversation the item came from, about the item.
- A project's Tasks tab lists its open to-do items.
- The Lair's To-do panel (`talk/panels.tsx`): the same tick, one line per item, ten at a time.

## Reading the list

The owner (2026-12-25) avoided the page: too much on screen, too much scrolling, too much room
taken by things. With 24 open items the first one started 818px down a 900px desktop window
(below the header, three suggestion cards and four filter boxes) and 1,734px down a phone; every
row was two lines and almost all of them repeated "Open". The page is now built to be read at a
glance, by clicking rather than scrolling:

- **One line per item** (`todos/TodoRow.tsx`): the tick, the kind as a colored tag (Issue red,
  Task blue, Idea violet: the project tints, not the status colors), a flag when it is high
  priority, the title, and on a wide list whether an issue is still happening, where the item
  belongs (its project in the project's color, else its system, else "From Ember"), and its age.
  A state shows only when the tab does not already say it. A long title takes a second line on a
  narrow list, never a third.
- **Views are tabs with counts** (`todos/todoViews.ts`): every item is in exactly one. **Now**
  (open, or a plan waiting for approval, which leads), **With Ember** (it is working on it),
  **Later** (deferred), **Noticed** (suggestions, not saved), **Done**. With Ember and Noticed
  show only while they hold something. **Dismissed** and **Everything** are rarely wanted, so
  they sit one step away under Filters and show as a tab only while open. The page opens on Now.
  Counts follow the filters, so a tab never promises rows it will not show. Old addresses
  (`view=resolved`) still open the same list.
- **Ten rows at a time**, more by a click ("Show 10 more"). What was just added leads its view
  until the page is left, so a new item is never out of sight on a later page.
- **Filters are chips that wrap**: the three kinds up front; priority, project and system (only
  the ones in use) under Filters. A lit chip is on, and a second click turns it off. Everything
  stays in the address.
- **Quick actions on the row**: the tick is always there. Work on it with Ember, Later (or Move
  to Now) and Dismiss take the age's place while the row is pointed at or holds the keyboard
  focus; a touch screen has a "More actions" button that opens them under the row instead, since
  a hover never fires there. Each one is followed by a notice with Undo.
- **Everything else opens on a click**: the sheet with the description, evidence, plans, the
  conversation, history, notes, priority and status actions is unchanged.
- **Never sideways**: nothing scrolls or sticks out at 390, 768 or 1440 (`todo-panel.spec.ts`).
  The row adapts to the width of the list, not of the window, because the sidebar takes a share.

Motion (the owner's standing list): the tick draws itself, a row that was dealt with settles
out, a tab's count pops when it changes, the notice rises from the bottom edge and leaves the
same way, and loading rows appear only if the list is slow. All of it is off under reduced
motion, and none of it carries meaning alone.

## Reuse in other installations

Nothing is specific to one homelab: items refer to whatever services and projects the
installation has. The phrase reading is plain English rules in one file.
