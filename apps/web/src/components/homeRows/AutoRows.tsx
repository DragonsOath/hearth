import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Clock,
  History,
  Lock,
  MessageCircle,
  Pause,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Shuffle,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import {
  AUTO_ROW_LIMITS,
  CATEGORY_EVERY,
  CATEGORY_EVERY_VALUES,
  CONTENT_EVERY,
  CONTENT_EVERY_VALUES,
  EVERY_WORDS,
  libraryLineup,
  libraryWord,
  lineupByLibrary,
  lineupSchedule,
  rowLibraries,
  type AutoRow,
  type AutoRowsView,
  type CategoryEvery,
  type ContentEvery,
  type LineupSchedule,
  type LockedRow,
} from "@dragon-control/core";
import { useAsk } from "../../data/cave";
import { emberMarkSeen } from "../ember/EmberMark";
import { plexArt } from "../../data/dashboards";
import {
  useAutoAction,
  useAutoHistory,
  useAutoIdeas,
  useAutoRows,
  type AutoIdea,
} from "../../data/autoRows";
import { agoWords } from "../../lib/format";
import { JobCard } from "../cave/Progress";
import { useCave } from "../shell/cave-context";
import { Button, Skeleton, Switch, cx } from "../ui";
import { useOpenWorkspace } from "../workspace/dock";

/**
 * Ember Automated Rows (owner spec 12-28). Two places, one draft: the card in Home rows (the
 * switch, what is live, when it refreshes next, pause, history, off) and the lineup editor in the
 * Forge beside Ember (row cards to replace, refresh, edit, pin, move and remove, then approve).
 * Nothing on Plex changes until the owner approves the plan Approve makes.
 *
 * Owner 12-31: a pinned row never changes (category and titles), and Plex's own rows (Continue
 * Watching, Recently Added, Recently Released) and the owner's own rows on Home show in the lineup
 * as locked cards. Hearth never changes those; moving them sets where Ember's rows sit among them.
 */

const STATE_WORDS: Record<AutoRowsView["state"], string> = {
  off: "Off",
  setup: "Setting up",
  active: "On",
  paused: "Paused",
  error: "Needs a look",
};

const when = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : undefined;

const kindsWord = (r: AutoRow) =>
  r.kinds.length === 2 ? "Movies and shows" : r.kinds[0] === "show" ? "Shows" : "Movies";

/** A short line for a row's two schedules. A pinned row has none: it never changes. */
const scheduleWords = (r: AutoRow) =>
  r.pinned
    ? "Pinned: never changes"
    : [
        r.categoryEvery === "never" ? "Category stays" : CATEGORY_EVERY[r.categoryEvery],
        r.contentEvery === "never" ? "Titles stay" : CONTENT_EVERY[r.contentEvery],
      ].join(" · ");

/** One line of a library's Home list: one of the lineup's rows, or a locked row (12-31). */
export interface LineupEntry {
  id: string;
  row?: AutoRow;
  locked?: LockedRow;
}

/** One library's rows in their order on Home, under the library's name. */
export interface LineupGroup {
  libraryId: string;
  name: string;
  /** The lineup's own rows. */
  rows: AutoRow[];
  /** Everything on the library's Home, in order: the lineup's rows and the locked rows. */
  entries: LineupEntry[];
}

/**
 * The lineup as Plex shows it (12-29): each library's rows together, in that library's order,
 * headed by its name. A row with titles in two libraries is in both lists. `unplaced`: rows with
 * no titles yet, so in no library. Each library's locked rows on Home now (`home`) are in its
 * list too, where the lineup's order puts them (Plex's place for them until they are moved).
 */
export function lineupGroups(v: Pick<AutoRowsView, "draft" | "libraries" | "home">): {
  groups: LineupGroup[];
  unplaced: AutoRow[];
} {
  const draft = v.draft ?? { rows: [] };
  const groups = lineupByLibrary(draft).map((g) => {
    const locked = v.home?.[g.libraryId] ?? [];
    const entries = libraryLineup(
      draft,
      g.libraryId,
      locked.map((l) => l.id),
    ).flatMap((id): LineupEntry[] => {
      const row = g.rows.find((r) => r.id === id);
      const lock = locked.find((l) => l.id === id);
      return row ? [{ id, row }] : lock ? [{ id, locked: lock }] : [];
    });
    return {
      libraryId: g.libraryId,
      name: libraryWord(v.libraries, g.libraryId),
      rows: g.rows,
      entries,
    };
  });
  return { groups, unplaced: draft.rows.filter((r) => !rowLibraries(r).length) };
}

/**
 * A library's list (ids) after moving one line up (-1) or down (1) within that library, a locked
 * row or one of the lineup's; undefined at the library's first or last place. Never into another
 * library: Plex keeps them apart.
 */
export function movedWithin(group: LineupGroup, rowId: string, dir: -1 | 1): string[] | undefined {
  const ids = group.entries.map((e) => e.id);
  const i = ids.indexOf(rowId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return undefined;
  [ids[i], ids[j]] = [ids[j]!, ids[i]!];
  return ids;
}

/**
 * What Ember is told every time about the rows that never change (12-31). Hearth refuses these
 * changes too; the words are so Ember does not try, and can say why.
 */
const HOUSE_RULES =
  'A pinned row ("pinned": true) never changes: don\'t replace it, refresh its titles, rename it, edit its rules or leave it out of a draft. Only unpin a row (pinned: false) when I ask for that row by name. To keep a category but still get fresh titles, set categoryEvery to "never" instead of pinning. The lineup you read also has "home": each library\'s locked rows (Plex\'s own, like Recently Added and Recently Released, and my own rows): never change, hide or remove them. You may only move them within their library, by naming their ids together with the row ids in the order call. Continue Watching is always first on Home and can\'t move.';

/**
 * Where rows land and how a row is curated (12-31): a row spilled into every library of its kind
 * without a word, and the rules picked titles that did not belong.
 */
const LIBRARY_RULES =
  "A row with movies is a row in every movie library I have (the same for shows): tell me which libraries each new row landed in (the answer's note says), and take it out of one with POST /api/home-rows/auto/rows/<rowId>/libraries when it does not belong there. When a row has a title that does not fit, take it out with POST /api/home-rows/auto/rows/<rowId>/titles (remove), or hand-pick the row (titles); GET /api/home-rows/auto/rows/<rowId> lists a row's titles by name.";

/** The prompt that starts (or resumes) the setup conversation with Ember. */
const setupPrompt = (name: string, fresh: boolean) =>
  fresh
    ? `I turned on Ember Automated Rows for ${name}. Help me set up a home screen that stays fresh without adding a single movie: keep my essential rows, and rotate discovery rows around them. Read my lineup draft (GET /api/home-rows/auto?serviceId=...) and the idea pool (GET /api/home-rows/auto/ideas), ask me only what really helps, then edit the draft (PUT /api/home-rows/auto/draft, or a row's replace, refresh and edit routes). For a theme the library's genres can't find, pick real titles from GET /api/home-rows/catalog as a curated row. Plex keeps each library's rows together, so order rows within each library (POST /api/home-rows/auto/order with libraryId), never movies and shows mixed. ${LIBRARY_RULES} ${HOUSE_RULES} Don't approve anything; I approve in the lineup.`
    : `Let's change my Ember Automated Rows lineup for ${name}. Read the current draft (GET /api/home-rows/auto?serviceId=...) and help me adjust it; edit the draft directly, and I'll approve the changes in the lineup. ${LIBRARY_RULES} ${HOUSE_RULES}`;

/* ---------------------------------------------------------------------- */
/* The card in Home rows                                                   */
/* ---------------------------------------------------------------------- */

export function AutoRowsCard({ serviceId, serverName }: { serviceId: string; serverName: string }) {
  const view = useAutoRows(serviceId);
  const act = useAutoAction(serviceId);
  const open = useOpenWorkspace();
  const cave = useCave();
  const [offAsk, setOffAsk] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [jobId, setJobId] = useState<string>();
  const v = view.data;

  const ask = useAsk();
  // Build with Ember goes straight to the Forge (12-30, the owner): the lineup sheet opens, and
  // Ember gets the setup request in the background, beside the sheet, instead of the chat opening
  // over it. Only the very first press anywhere shows the note that Ember uses the AI plan.
  const edit = async () => {
    const fresh = !v || v.state === "off";
    const out = (await act.mutateAsync({ path: "/enable" })) as {
      workspaceId: string;
      view: AutoRowsView;
    };
    open({
      id: out.workspaceId,
      ...(out.view.conversationId ? { conversationId: out.view.conversationId } : {}),
    });
    if (!fresh && out.view.conversationId) return;
    const text = setupPrompt(serverName, fresh).replace("serviceId=...", `serviceId=${serviceId}`);
    if (!emberMarkSeen()) return cave.ask(text);
    ask.mutate(
      { text, ...(out.view.conversationId ? { conversationId: out.view.conversationId } : {}) },
      {
        onSuccess: (r) => {
          cave.select(r.conversationId);
          act.mutate({ path: "/conversation", body: { conversationId: r.conversationId } });
        },
      },
    );
  };

  if (view.isLoading) return <Skeleton className="h-24" />;
  const state = v?.state ?? "off";
  const on = state !== "off";

  return (
    <section
      aria-label="Ember Automated Rows"
      data-testid="auto-rows-card"
      className="ar-card rounded-2xl border border-gold/25 bg-panel/90 p-4"
    >
      <div className="flex flex-wrap items-start gap-3">
        <span
          className="mt-0.5 grid h-9 w-9 place-items-center rounded-xl bg-gold/12 text-gold"
          aria-hidden
        >
          <Sparkles strokeWidth={1.5} className="h-4.5 w-4.5" />
        </span>
        <h3 className="min-w-0 flex-1 basis-32 pt-1.5 text-[0.95rem] font-semibold text-ink">
          Ember Automated Rows
        </h3>
        <div className="ml-auto flex items-center gap-2">
          <span
            className={cx(
              "rounded-full border px-2.5 py-0.5 text-[0.72rem] font-medium",
              state === "active" && "border-good/40 text-good",
              state === "error" && "border-bad/40 text-bad",
              (state === "setup" || state === "paused") && "border-gold/40 text-gold",
              state === "off" && "border-line text-faint",
            )}
            data-testid="auto-rows-state"
            aria-live="polite"
          >
            {STATE_WORDS[state]}
          </span>
          <Switch
            checked={on}
            label="Ember Automated Rows"
            onChange={(next) => {
              if (next) void edit();
              else setOffAsk(true);
            }}
          />
        </div>
        {/* Its own line, full width: beside the switch a phone squeezed it to a word a line. */}
        <p className="w-full text-[0.82rem] text-muted">
          Fresh discovery rows from the library you already own, with new titles and new categories
          on the schedule you choose. Your own rows and Continue Watching stay as they are.
        </p>
      </div>

      {v?.reason && <p className="mt-3 text-[0.82rem] text-bad">{v.reason}</p>}
      {!on && (
        <div className="mt-3">
          <Button tone="primary" onClick={() => void edit()} data-testid="auto-rows-build">
            <MessageCircle strokeWidth={1.5} className="h-4 w-4" /> Build with Ember
          </Button>
        </div>
      )}

      {on && (
        <div className="mt-3 space-y-3">
          {v?.approved && (
            <dl className="grid gap-2 text-[0.8rem] sm:grid-cols-3">
              <div>
                <dt className="text-faint">Rows</dt>
                <dd className="text-ink tabular">{v.approved.rows.length}</dd>
              </div>
              <div>
                <dt className="text-faint">Next refresh</dt>
                <dd className="text-ink">
                  {state === "active"
                    ? (when(v.nextTitlesAt ?? v.nextContentAt) ?? "Soon")
                    : "Paused"}
                </dd>
              </div>
              <div>
                <dt className="text-faint">Last refresh</dt>
                <dd className="text-ink" title={v.lastRunResult}>
                  {v.lastRunAt ? agoWords(v.lastRunAt) : "Not yet"}
                </dd>
              </div>
            </dl>
          )}
          {v?.lastRunResult && <p className="text-[0.78rem] text-faint">{v.lastRunResult}</p>}
          {state === "setup" && !v?.approved && (
            <p className="text-[0.82rem] text-muted">
              Your lineup is a draft in the Forge. Nothing on Plex changes until you approve it
              there.
            </p>
          )}
          {v?.schedule && (v.draft?.rows.length || v.approved?.rows.length) ? (
            <p className="text-[0.8rem] text-muted" data-testid="auto-rows-schedule-summary">
              {scheduleSummary(v.schedule)} Set this on the Schedule tab.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button tone="primary" onClick={() => void edit()} data-testid="auto-rows-edit">
              <MessageCircle strokeWidth={1.5} className="h-4 w-4" />{" "}
              {v?.approved ? "Edit with Ember" : "Build with Ember"}
            </Button>
            {(state === "active" || state === "error") && (
              <>
                <Button
                  onClick={() => act.mutate({ path: "/refresh-now" })}
                  disabled={act.isPending}
                  data-testid="auto-rows-refresh-now"
                >
                  <RefreshCw
                    strokeWidth={1.5}
                    className={cx(
                      "h-4 w-4",
                      act.isPending && "animate-spin motion-reduce:animate-none",
                    )}
                  />
                  {act.isPending ? "Refreshing…" : "Refresh now"}
                </Button>
                <Button
                  onClick={() => act.mutate({ path: "/pause" })}
                  data-testid="auto-rows-pause"
                >
                  <Pause strokeWidth={1.5} className="h-4 w-4" /> Pause
                </Button>
              </>
            )}
            {state === "paused" && (
              <Button
                onClick={() => act.mutate({ path: "/resume" })}
                data-testid="auto-rows-resume"
              >
                <Play strokeWidth={1.5} className="h-4 w-4" /> Resume
              </Button>
            )}
            {v?.approved && (
              <Button onClick={() => setHistoryOpen((o) => !o)} aria-expanded={historyOpen}>
                <History strokeWidth={1.5} className="h-4 w-4" /> History
              </Button>
            )}
          </div>
          {act.error && (
            <p role="alert" className="text-[0.8rem] text-bad">
              {act.error.message}
            </p>
          )}
          {historyOpen && <HistoryList serviceId={serviceId} onPlan={setJobId} />}
        </div>
      )}

      {offAsk && (
        <div
          className="mt-3 space-y-2 rounded-xl border border-line bg-raised/60 p-3"
          role="group"
          aria-label="Turn off automated rows"
        >
          <p className="text-[0.85rem] text-ink">Turn off automated rows?</p>
          <p className="text-[0.8rem] text-muted">
            Refreshes stop right away. Keep the rows on Plex as they are now, or take them off (a
            plan you approve; every title stays in the library).
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                setOffAsk(false);
                act.mutate({ path: "/disable", body: { remove: false } });
              }}
              data-testid="auto-rows-off-keep"
            >
              Keep the rows
            </Button>
            <Button
              onClick={async () => {
                setOffAsk(false);
                const out = (await act.mutateAsync({
                  path: "/disable",
                  body: { remove: true },
                })) as { jobId?: string };
                if (out.jobId) setJobId(out.jobId);
              }}
              data-testid="auto-rows-off-remove"
            >
              Take them off Plex
            </Button>
            <Button tone="quiet" onClick={() => setOffAsk(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {jobId && (
        <div className="mt-3">
          <JobCard id={jobId} inRows />
        </div>
      )}
    </section>
  );
}

/**
 * The lineup's two schedules as the Automatic rows tab's switches set them (12-30): one source,
 * the rows themselves, so the Forge and the tab always say the same.
 */
export function scheduleSummary(s: LineupSchedule): string {
  const titles =
    s.content === "never"
      ? "Titles stay"
      : `Titles refresh ${EVERY_WORDS[s.content].toLowerCase()}`;
  const rows =
    s.category === "never" ? "rows stay" : `rows change ${EVERY_WORDS[s.category].toLowerCase()}`;
  return `${titles}, ${rows}.`;
}

function ScheduleLine({ scheme }: { scheme: AutoRowsView["draft"] }) {
  if (!scheme) return null;
  return (
    <p className="text-[0.78rem] text-faint" data-testid="auto-rows-schedule-line">
      {scheduleSummary(lineupSchedule(scheme))} Change this with the switches in Home rows,
      Automatic rows.
    </p>
  );
}

/** The frequencies each switch offers, in order (12-30). */
const CONTENT_CHOICES = CONTENT_EVERY_VALUES.filter((x) => x !== "never") as Exclude<
  ContentEvery,
  "never"
>[];
const CATEGORY_CHOICES = CATEGORY_EVERY_VALUES.filter((x) => x !== "never") as Exclude<
  CategoryEvery,
  "never"
>[];

/**
 * The two switches, up front in the Automatic rows tab (12-30, the owner: "Toggling it on is the
 * permission: it just auto redoes based on the time you set"). Each saves at once on the lineup
 * (POST /api/home-rows/auto/schedule), which the Forge's row cards read too.
 */
export function AutoSwitches({ serviceId, view }: { serviceId: string; view: AutoRowsView }) {
  const act = useAutoAction(serviceId);
  const [saving, setSaving] = useState<keyof LineupSchedule>();
  const [saved, setSaved] = useState<keyof LineupSchedule>();
  const s = view.schedule ?? { content: "never", category: "never" };
  const live = view.state === "active";
  const save = (what: keyof LineupSchedule, value: string) => {
    setSaving(what);
    setSaved(undefined);
    act.mutate(
      { path: "/schedule", body: { [what]: value } },
      {
        onSuccess: () => setSaved(what),
        onSettled: () => setSaving(undefined),
      },
    );
  };
  const note = (what: keyof LineupSchedule) =>
    saving === what ? (
      <span key="saving" className="hr-say text-faint" role="status">
        Saving…
      </span>
    ) : saved === what ? (
      <span key="saved" className="hr-say text-good" role="status">
        Saved
      </span>
    ) : null;
  const picker = <T extends string>(
    what: keyof LineupSchedule,
    choices: T[],
    value: string,
    label: string,
  ) => (
    <div
      role="radiogroup"
      aria-label={label}
      // One row even on a phone (12-30): a long choice wraps inside its own button instead.
      className="flex gap-1 rounded-xl border border-line bg-bg/60 p-1"
    >
      {choices.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          disabled={saving !== undefined}
          onClick={() => value !== c && save(what, c)}
          className={cx(
            "hr-lift min-h-11 min-w-0 flex-1 basis-0 rounded-lg px-1.5 text-[0.8rem] leading-tight font-medium",
            value === c ? "bg-gold text-bg" : "text-muted hover:text-ink",
          )}
          data-testid={`auto-rows-${what}-${c}`}
        >
          {EVERY_WORDS[c as keyof typeof EVERY_WORDS]}
        </button>
      ))}
    </div>
  );
  const block = (what: keyof LineupSchedule, title: string, on: boolean, body: ReactNode) => (
    <div
      className="space-y-2 rounded-xl border border-line bg-raised/40 p-3"
      data-testid={`auto-rows-switch-${what}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="min-w-0 flex-1 basis-40 text-[0.9rem] font-semibold text-ink">{title}</h4>
        <span className="text-[0.76rem]" aria-live="polite">
          {note(what)}
        </span>
        <Switch
          checked={on}
          label={title}
          onChange={(next) =>
            save(what, next ? (what === "content" ? "daily" : "weekly") : "never")
          }
        />
      </div>
      {body}
    </div>
  );
  return (
    <div className="space-y-2.5" data-testid="auto-rows-switches">
      {block(
        "content",
        "Refresh titles automatically",
        s.content !== "never",
        s.content !== "never" ? (
          <>
            {picker("content", CONTENT_CHOICES, s.content, "How often titles refresh")}
            <p className="text-[0.78rem] text-muted">
              New titles in every row that is not pinned, from the library you own.
              {live && view.nextTitlesAt ? ` Next title refresh: ${when(view.nextTitlesAt)}.` : ""}
            </p>
          </>
        ) : (
          <p className="text-[0.78rem] text-faint">Each row keeps its titles.</p>
        ),
      )}
      {block(
        "category",
        "Change rows automatically",
        s.category !== "never",
        s.category !== "never" ? (
          <>
            {picker("category", CATEGORY_CHOICES, s.category, "How often rows change")}
            <p className="text-[0.78rem] text-muted">
              Ember picks new rows on this schedule and puts them on Plex herself. Turn off to
              approve each change. Pinned rows never change.
              {live && view.nextRowsAt ? ` Next new rows: ${when(view.nextRowsAt)}.` : ""}
            </p>
          </>
        ) : (
          <p className="text-[0.78rem] text-faint">
            Rows keep their category. Nothing changes them without you.
          </p>
        ),
      )}
      {act.error && (
        <p role="alert" className="text-[0.8rem] text-bad">
          {act.error.message}
        </p>
      )}
    </div>
  );
}

/** The Schedule tab (12-30): the two switches on their own, with when each runs next. */
export function AutoSchedule({ serviceId }: { serviceId: string }) {
  const view = useAutoRows(serviceId);
  if (view.isLoading) return <Skeleton className="h-40" />;
  const v = view.data;
  if (!v?.schedule)
    return (
      <p className="text-[0.85rem] text-muted">
        Build a lineup on the Automatic rows tab first; then choose here how often it changes.
      </p>
    );
  return (
    <div className="space-y-3">
      {v.state === "setup" && !v.approved && (
        <p className="text-[0.8rem] text-muted">
          Saved with your lineup. It starts once you approve the lineup in the Forge.
        </p>
      )}
      {v.state === "paused" && (
        <p className="text-[0.8rem] text-muted">Paused: nothing runs until you resume.</p>
      )}
      <AutoSwitches serviceId={serviceId} view={v} />
    </div>
  );
}

function HistoryList({ serviceId, onPlan }: { serviceId: string; onPlan: (id: string) => void }) {
  const h = useAutoHistory(serviceId, true);
  const act = useAutoAction(serviceId);
  if (h.isLoading) return <Skeleton className="h-16" />;
  const runs = h.data ?? [];
  if (!runs.length) return <p className="text-[0.8rem] text-faint">No refreshes yet.</p>;
  const words = {
    publish: "Approved",
    content: "Fresh titles",
    category: "New categories",
    rollback: "Put back",
  };
  return (
    <ol className="space-y-1.5" aria-label="Refresh history">
      {runs.map((r, i) => (
        <li
          key={r.at}
          className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2 text-[0.8rem]"
        >
          <Clock strokeWidth={1.5} className="h-3.5 w-3.5 text-faint" aria-hidden />
          <span className="text-ink">{words[r.kind]}</span>
          <span className="text-faint">{agoWords(r.at)}</span>
          <span
            className={cx("min-w-0 flex-1 truncate", r.ok ? "text-muted" : "text-bad")}
            title={r.rows.join(", ")}
          >
            {r.rows.join(", ")}
          </span>
          {i > 0 && r.ok && (
            <button
              type="button"
              className="ar-link text-gold"
              onClick={async () => {
                const out = (await act.mutateAsync({
                  path: "/rollback",
                  body: { index: r.index },
                })) as { jobId: string };
                onPlan(out.jobId);
              }}
            >
              Restore this lineup
            </button>
          )}
        </li>
      ))}
    </ol>
  );
}

/* ---------------------------------------------------------------------- */
/* The lineup editor in the Forge                                          */
/* ---------------------------------------------------------------------- */

/**
 * `flow`: on a phone the sheet scrolls as one page (owner 12-28: "On the phone I can't see the
 * work"), so the board has no scroll area of its own and only the Approve bar stays pinned.
 */
export function AutoRowsBoard({ serviceId, flow }: { serviceId: string; flow?: boolean }) {
  // Live: Ember edits this draft from any conversation, and the sheet shows it within seconds.
  const view = useAutoRows(serviceId, true);
  const act = useAutoAction(serviceId);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<{ row?: string; text: string }>();
  const [jobId, setJobId] = useState<string>();
  const [summary, setSummary] = useState<string[]>();
  const [adding, setAdding] = useState(false);
  // The libraries a row just added landed in (12-31): easy to miss when it is more than one.
  const [landed, setLanded] = useState<NonNullable<AutoRowsView["added"]>>();
  // What taking a library out (or putting it back) did, in Hearth's own words.
  const [said, setSaid] = useState<string>();
  const cave = useCave();
  const v = view.data;
  // The conversation the setup happens in: remembered, so the sheet reopens beside it.
  const linked = useRef<string | undefined>(undefined);
  useEffect(() => {
    const c = cave.conversationId;
    if (!v || v.state === "off" || !c || v.conversationId === c || linked.current === c) return;
    linked.current = c;
    void act
      .mutateAsync({ path: "/conversation", body: { conversationId: c } })
      .catch(() => undefined);
  }, [v, cave.conversationId, act]);

  const run = async (key: string, req: Parameters<typeof act.mutateAsync>[0], row?: string) => {
    setBusy(key);
    setError(undefined);
    setLanded(undefined);
    setSaid(undefined);
    try {
      return await act.mutateAsync(req);
    } catch (e) {
      setError({ ...(row ? { row } : {}), text: (e as Error).message });
      return undefined;
    } finally {
      setBusy(undefined);
    }
  };

  if (view.isLoading)
    return (
      <div className="space-y-3 p-4" aria-busy>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-28" />
        ))}
      </div>
    );
  if (!v || v.state === "off")
    return (
      <p className="p-4 text-[0.9rem] text-muted">
        Automated rows are off for this server. Turn them on in Home rows.
      </p>
    );
  const rows = v.draft?.rows ?? [];
  const most = AUTO_ROW_LIMITS.rows;
  // The libraries the lineup's row ideas stay out of, by name.
  const leftOut = (v.draft?.skipLibraries ?? []).map((id) => ({
    id,
    name: libraryWord(v.libraries, id),
  }));
  const { groups, unplaced } = lineupGroups(v);
  const library = (key: string, path: string, libraryId: string, on: boolean, row?: string) =>
    void run(key, { path, body: { libraryId, on } }, row).then((out) =>
      setSaid((out as AutoRowsView | undefined)?.note),
    );
  // Where each row first shows: its full card. In a second library it is a short card there.
  const firstIn = new Map<string, string>();
  for (const g of groups)
    for (const r of g.rows) if (!firstIn.has(r.id)) firstIn.set(r.id, g.libraryId);
  const move = (group: LineupGroup, id: string, dir: -1 | 1) => {
    const ids = movedWithin(group, id, dir);
    if (ids)
      void run(`move:${id}`, { path: "/order", body: { libraryId: group.libraryId, ids } }, id);
  };
  const anyLocked =
    Boolean(v.continueWatching) || groups.some((g) => g.entries.some((e) => e.locked));
  const card = (row: AutoRow, i: number, group?: LineupGroup) => {
    const also = group && firstIn.get(row.id) !== group.libraryId;
    const others = groups
      .filter((g) => g.libraryId !== group?.libraryId && g.rows.some((r) => r.id === row.id))
      .map((g) => g.name);
    return (
      <RowCard
        key={`${group?.libraryId ?? "none"}:${row.id}`}
        row={row}
        index={i}
        last={!group || i === group.entries.length - 1}
        group={group}
        others={others}
        compact={Boolean(also)}
        view={v}
        serviceId={serviceId}
        busy={busy}
        error={error?.row === row.id ? error.text : undefined}
        onReplace={() => void run(`replace:${row.id}`, { path: `/rows/${row.id}/replace` }, row.id)}
        onRefresh={() => void run(`refresh:${row.id}`, { path: `/rows/${row.id}/refresh` }, row.id)}
        onEdit={(patch) =>
          void run(
            `edit:${row.id}`,
            { method: "PUT", path: `/rows/${row.id}`, body: { row: patch } },
            row.id,
          )
        }
        onRemove={() =>
          void run(`remove:${row.id}`, { method: "DELETE", path: `/rows/${row.id}` }, row.id)
        }
        onLeave={() =>
          group &&
          library(`leave:${row.id}`, `/rows/${row.id}/libraries`, group.libraryId, false, row.id)
        }
        onMove={(dir) => group && move(group, row.id, dir)}
        onAsk={() =>
          cave.ask(
            `About my automated row “${row.name}” (row id ${row.id}, lineup for serviceId=${serviceId}): `,
            { typed: true },
          )
        }
      />
    );
  };

  return (
    <div
      className={cx("flex flex-col", !flow && "h-full min-h-0")}
      data-testid="auto-rows-board"
      data-flow={flow ? "true" : undefined}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <p className="mr-auto text-[0.85rem] text-muted" aria-live="polite">
          {rows.length ? (
            <>
              <span className="ar-pop text-ink tabular" key={rows.length}>
                {rows.length}
              </span>
              {/* Near the most a lineup holds, the count says so. */}
              {rows.length >= most - 4 && <span data-testid="auto-rows-cap"> of {most}</span>} row
              {rows.length === 1 ? "" : "s"}
              {v.changed
                ? v.approved
                  ? " · changes not live yet"
                  : " · not live yet"
                : " · live on Plex"}
            </>
          ) : (
            "No rows yet"
          )}
        </p>
        <Button
          onClick={() => void run("undo", { path: "/undo" })}
          disabled={Boolean(busy)}
          aria-label="Undo the last change"
        >
          <Undo2 strokeWidth={1.5} className="h-4 w-4" /> Undo
        </Button>
        {rows.length > 0 && (
          <Button
            onClick={() => void run("surprise", { path: "/surprise" })}
            disabled={Boolean(busy)}
            data-testid="auto-rows-surprise"
          >
            <Shuffle strokeWidth={1.5} className="h-4 w-4" />
            <span className={cx(busy === "surprise" && "ar-shimmer-text")}>
              {busy === "surprise" ? "Shuffling…" : "Surprise me"}
            </span>
          </Button>
        )}
      </div>

      <div className={cx("space-y-3 p-4", !flow && "min-h-0 flex-1 overflow-y-auto")}>
        {rows.length > 0 && <ScheduleLine scheme={v.draft ?? v.approved!} />}
        {!rows.length && (
          <div className="ar-empty rounded-2xl border border-dashed border-gold/30 p-6 text-center">
            <Sparkles strokeWidth={1.5} className="mx-auto h-7 w-7 text-gold" aria-hidden />
            <p className="mt-3 text-[0.95rem] text-ink">Let's make your home screen feel fresh.</p>
            <p className="mx-auto mt-1 max-w-md text-[0.84rem] text-muted">
              Tell Ember what you like in the chat, or let Hearth put together a starting lineup
              from your library. You can change every row before anything goes on Plex.
            </p>
            <Button
              tone="primary"
              className="mt-4"
              onClick={() => void run("surprise", { path: "/surprise" })}
              disabled={Boolean(busy)}
              data-testid="auto-rows-surprise"
            >
              <Shuffle strokeWidth={1.5} className="h-4 w-4" />
              <span className={cx(busy === "surprise" && "ar-shimmer-text")}>
                {busy === "surprise"
                  ? "Putting a lineup together…"
                  : "Surprise me with a starting lineup"}
              </span>
            </Button>
          </div>
        )}

        {groups.length > 1 && (
          <p className="text-[0.78rem] text-faint" data-testid="auto-rows-library-note">
            Plex keeps each library's rows together, so rows move within their library.
          </p>
        )}
        {rows.length > 0 && anyLocked && (
          <p className="text-[0.78rem] text-faint" data-testid="auto-rows-locked-note">
            Rows with a lock are never changed. Move them to set where Ember's rows sit on Home.
          </p>
        )}
        {rows.length > 0 && v.continueWatching && (
          // Plex's fixed first row, across every library: shown so the lineup reads as Home does.
          <div
            role="group"
            aria-label="Continue Watching, Plex's own row, never changed, always first on Home"
            className="flex items-start gap-2 rounded-2xl border border-dashed border-line bg-panel/50 p-3"
            data-testid="auto-rows-continue"
          >
            <LockMark />
            <div className="min-w-0 flex-1">
              <p className="text-[0.92rem] font-semibold text-ink">Continue Watching</p>
              <p className="text-[0.78rem] text-muted">
                Plex's own row, never changed. Always first on Home, across every library.
              </p>
            </div>
          </div>
        )}
        {groups.map((g) => {
          const locks = g.entries.filter((e) => e.locked).length;
          return (
            <section
              key={g.libraryId}
              aria-labelledby={`ar-lib-${g.libraryId}`}
              className="space-y-2"
              data-testid="auto-rows-library"
            >
              <div className="flex flex-wrap items-center gap-x-3">
                <h3
                  id={`ar-lib-${g.libraryId}`}
                  className="flex flex-wrap items-baseline gap-x-2 text-[0.8rem] font-semibold tracking-wide text-muted uppercase"
                >
                  {g.name}
                  <span className="text-[0.72rem] font-normal text-faint normal-case tabular">
                    {g.rows.length} row{g.rows.length === 1 ? "" : "s"}
                    {locks > 0 && ` from Ember, ${locks} locked`}
                  </span>
                </h3>
                {groups.length > 1 && (
                  // A whole library out of the row ideas (12-31: rows spilled into Stand Up Specials).
                  <button
                    type="button"
                    className="ar-link ml-auto min-h-11 px-1 text-[0.78rem] text-faint hover:text-ink disabled:opacity-40"
                    disabled={Boolean(busy)}
                    aria-label={`Leave this library out: ${g.name}`}
                    data-testid="auto-rows-leave-library"
                    onClick={() =>
                      library(`leave-library:${g.libraryId}`, "/libraries", g.libraryId, false)
                    }
                  >
                    Leave this library out
                  </button>
                )}
              </div>
              <ol className="space-y-3" aria-label={`${g.name} rows, in order`}>
                {g.entries.map((e, i) =>
                  e.row ? (
                    card(e.row, i, g)
                  ) : (
                    <LockedCard
                      key={`${g.libraryId}:${e.id}`}
                      row={e.locked!}
                      index={i}
                      last={i === g.entries.length - 1}
                      group={g}
                      busy={Boolean(busy)}
                      error={error?.row === e.id ? error.text : undefined}
                      onMove={(dir) => move(g, e.id, dir)}
                    />
                  ),
                )}
              </ol>
            </section>
          );
        })}
        {unplaced.length > 0 && (
          <section aria-labelledby="ar-lib-none" className="space-y-2">
            <h3
              id="ar-lib-none"
              className="text-[0.8rem] font-semibold tracking-wide text-muted uppercase"
            >
              No titles yet
            </h3>
            <ol className="space-y-3" aria-label="Rows with no titles yet">
              {unplaced.map((row, i) => card(row, i))}
            </ol>
          </section>
        )}

        {leftOut.length > 0 && (
          <ul
            className="space-y-1"
            aria-label="Libraries left out"
            data-testid="auto-rows-left-out"
          >
            {leftOut.map((l) => (
              <li
                key={l.id}
                className="flex flex-wrap items-center gap-x-3 rounded-xl border border-dashed border-line px-3 text-[0.8rem] text-muted"
              >
                <span className="min-w-0 flex-1 basis-40 py-2">
                  {l.name} is left out: row ideas never go there.
                </span>
                <button
                  type="button"
                  className="ar-link min-h-11 px-1 text-[0.8rem] text-gold disabled:opacity-40"
                  disabled={Boolean(busy)}
                  aria-label={`Put back ${l.name}`}
                  data-testid="auto-rows-put-back"
                  onClick={() => library(`put-back:${l.id}`, "/libraries", l.id, true)}
                >
                  Put back
                </button>
              </li>
            ))}
          </ul>
        )}
        {landed && landed.libraries.length > 1 && (
          <p
            role="status"
            className="ar-swap rounded-xl border border-gold/30 px-3 py-2 text-[0.8rem] text-muted"
            data-testid="auto-rows-landed"
          >
            “{landed.name}” is a row in {wordsList(landed.libraries.map((l) => l.name))}. To keep it
            to some of them, use Take out on its card in the others.
          </p>
        )}
        {said && (
          <p
            role="status"
            className="ar-swap rounded-xl border border-gold/30 px-3 py-2 text-[0.8rem] text-muted"
            data-testid="auto-rows-said"
          >
            {said}
          </p>
        )}
        {rows.length >= most && (
          <p className="text-[0.8rem] text-muted" data-testid="auto-rows-full">
            The lineup is full at {most} rows. Remove a row to add another.
          </p>
        )}
        {rows.length > 0 && rows.length < most && (
          <div>
            {adding ? (
              <IdeaPicker
                serviceId={serviceId}
                onPick={(idea) => {
                  setAdding(false);
                  void run("add", { path: "/rows", body: { row: { template: idea.id } } }).then(
                    (out) => setLanded((out as AutoRowsView | undefined)?.added),
                  );
                }}
                onClose={() => setAdding(false)}
              />
            ) : (
              <Button onClick={() => setAdding(true)} data-testid="auto-rows-add">
                <Plus strokeWidth={1.5} className="h-4 w-4" /> Add a row
              </Button>
            )}
          </div>
        )}
        {flow && rows.length > 0 && (
          // On a phone this says it once, after the lineup, so the pinned bar is only the button.
          <p className="text-[0.74rem] text-faint">
            Approving makes a plan you OK once. After that Hearth refreshes only these rows each
            morning; pause or turn off any time in Home rows.
          </p>
        )}
        {error && !error.row && (
          <p role="alert" className="ar-shake text-[0.82rem] text-bad">
            {error.text}
          </p>
        )}
      </div>

      {rows.length > 0 && (
        <div
          className={cx(
            "space-y-2 border-t border-line px-4 py-3",
            // Pinned to the bottom of the phone screen while the lineup scrolls under it.
            // Not once a plan card shows: it is tall, and it is what you read next.
            flow && !jobId && "sticky bottom-0 z-10 bg-panel/95 backdrop-blur-md",
          )}
          data-testid="auto-rows-footer"
        >
          {summary && (
            <ul className="space-y-0.5 text-[0.78rem] text-muted" aria-label="What approving does">
              {summary.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          )}
          {jobId ? (
            <JobCard id={jobId} inRows />
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {v.approved && v.changed && (
                <Button
                  onClick={() => void run("discard", { path: "/discard" })}
                  disabled={Boolean(busy)}
                >
                  Drop changes
                </Button>
              )}
              <Button
                tone="primary"
                className="ml-auto"
                disabled={Boolean(busy) || (Boolean(v.approved) && !v.changed)}
                onClick={async () => {
                  const out = (await run("approve", { path: "/approve" })) as
                    { jobId: string; summary: string[] } | undefined;
                  if (out) {
                    setSummary(out.summary);
                    setJobId(out.jobId);
                  }
                }}
                data-testid="auto-rows-approve"
              >
                <span className={cx(busy === "approve" && "ar-shimmer-text")}>
                  {busy === "approve"
                    ? "Checking the lineup…"
                    : v.approved
                      ? v.changed
                        ? "Apply changes"
                        : "Live on Plex"
                      : "Approve & enable"}
                </span>
              </Button>
            </div>
          )}
          <p className={cx("text-[0.74rem] text-faint", flow && "hidden")}>
            Approving makes a plan you OK once. After that Hearth refreshes only these rows each
            morning; pause or turn off any time in Home rows.
          </p>
        </div>
      )}
    </div>
  );
}

/** "Movies", "Movies and TV Shows", "Movies, Cartoons and TV Shows". */
const wordsList = (names: string[]) =>
  names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;

/** The lock that marks a row Hearth never changes. */
function LockMark() {
  return (
    <span
      className="mt-0.5 grid h-6 w-5 shrink-0 place-items-center text-muted"
      aria-hidden
      data-testid="auto-rows-lock"
    >
      <Lock strokeWidth={1.5} className="h-4 w-4" />
    </span>
  );
}

const moveBtn =
  "grid min-h-11 min-w-11 place-items-center rounded-lg text-faint hover:text-ink disabled:opacity-30";

/**
 * A locked row (12-31): one of Plex's own (Recently Added, Recently Released) or one of the
 * owner's, on this library's Home. Nothing about it can be changed here, only its place: moving
 * it sets where Ember's rows sit around it.
 */
function LockedCard({
  row,
  index,
  last,
  group,
  busy,
  error,
  onMove,
}: {
  row: LockedRow;
  index: number;
  last: boolean;
  group: LineupGroup;
  busy: boolean;
  error?: string;
  onMove: (dir: -1 | 1) => void;
}) {
  const words = row.plex ? "Plex's own row, never changed" : "Your own row, never changed";
  return (
    <li
      className="ar-row rounded-2xl border border-dashed border-line bg-panel/50 p-3"
      data-testid="auto-rows-locked"
      aria-label={`${row.title} in ${group.name}, ${words}`}
    >
      {/* Wraps on a narrow phone: the arrows drop under the name instead of squeezing it. */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-5 text-right text-[0.78rem] text-faint tabular" aria-hidden>
          {index + 1}
        </span>
        <LockMark />
        <div className="min-w-0 flex-1 basis-28">
          <h4 className="text-[0.92rem] font-semibold [overflow-wrap:anywhere] text-ink">
            {row.title}
          </h4>
          <p className="text-[0.78rem] text-muted">{words}</p>
        </div>
        <span className="ml-auto flex gap-1">
          <button
            type="button"
            className={moveBtn}
            onClick={() => onMove(-1)}
            disabled={busy || index === 0}
            aria-label={`Move “${row.title}” up in ${group.name}`}
          >
            <ArrowUp strokeWidth={1.5} className="h-4 w-4" />
          </button>
          <button
            type="button"
            className={moveBtn}
            onClick={() => onMove(1)}
            disabled={busy || last}
            aria-label={`Move “${row.title}” down in ${group.name}`}
          >
            <ArrowDown strokeWidth={1.5} className="h-4 w-4" />
          </button>
        </span>
      </div>
      {error && (
        <p role="alert" className="ar-shake mt-2 text-[0.8rem] text-bad">
          {error}
        </p>
      )}
    </li>
  );
}

function RowCard({
  row,
  index,
  last,
  group,
  others,
  compact,
  view,
  serviceId,
  busy,
  error,
  onReplace,
  onRefresh,
  onEdit,
  onRemove,
  onLeave,
  onMove,
  onAsk,
}: {
  row: AutoRow;
  /** Its place in the library's list, locked rows counted. */
  index: number;
  last: boolean;
  /** The library list this card is in (none: the row has no titles yet). */
  group?: LineupGroup;
  /** The other libraries this row is also in, by name. */
  others: string[];
  /** Its second library: a short card (name, titles, moves); the full one is in its first. */
  compact: boolean;
  view: AutoRowsView;
  serviceId: string;
  busy?: string;
  error?: string;
  onReplace: () => void;
  onRefresh: () => void;
  onEdit: (patch: Partial<AutoRow>) => void;
  onRemove: () => void;
  /** Takes this row out of this card's library only; its other libraries keep it. */
  onLeave: () => void;
  onMove: (dir: -1 | 1) => void;
  onAsk: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(row.name);
  const [burst, setBurst] = useState(false);
  // The words that change when the pin does arrive with the same swap as a new name.
  const [pinSwap, setPinSwap] = useState(false);
  // In a library's list, that library's titles; how many fit is for the whole row.
  const titles = group
    ? (row.titles?.[group.libraryId] ?? [])
    : Object.values(row.titles ?? {}).flat();
  const count = others.length ? undefined : view.counts?.[row.id];
  const where = group ? ` in ${group.name}` : "";
  const replacing = busy === `replace:${row.id}`;
  const refreshing = busy === `refresh:${row.id}`;
  const any = Boolean(busy);
  const prevName = useRef(row.name);
  const [swapped, setSwapped] = useState(false);
  useEffect(() => {
    if (prevName.current !== row.name) {
      prevName.current = row.name;
      setName(row.name);
      setSwapped(true);
      const t = setTimeout(() => setSwapped(false), 400);
      return () => clearTimeout(t);
    }
  }, [row.name]);
  const curated = "curated" in row.source;

  return (
    <li
      className={cx(
        "ar-row rounded-2xl border bg-raised/40 p-3",
        row.pinned ? "border-gold/40" : "border-line",
      )}
      data-testid={compact ? "auto-rows-row-also" : "auto-rows-row"}
      aria-label={`${row.name}${where}`}
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5 w-5 text-right text-[0.78rem] text-faint tabular" aria-hidden>
          {index + 1}
        </span>
        <div className="min-w-0 flex-1">
          {editing && !row.pinned ? (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setEditing(false);
                if (name.trim() && name.trim() !== row.name) onEdit({ name: name.trim() });
              }}
            >
              <label className="sr-only" htmlFor={`ar-name-${row.id}`}>
                Row name
              </label>
              <input
                id={`ar-name-${row.id}`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={60}
                autoFocus
                className="min-h-10 min-w-0 flex-1 rounded-lg border border-line bg-panel px-3 text-[0.9rem] text-ink"
              />
              <Button type="submit">Save</Button>
            </form>
          ) : (
            <h4
              className={cx(
                "text-[0.95rem] font-semibold text-ink",
                swapped && "ar-swap",
                replacing && "ar-shimmer-text",
              )}
            >
              {replacing ? "Finding a different idea…" : row.name}
            </h4>
          )}
          {compact ? (
            <p className="text-[0.8rem] text-muted">
              Also in {others.join(" and ")}: change it there. Its place in {group?.name} is its
              own.
            </p>
          ) : (
            <p className="text-[0.8rem] text-muted">
              {row.purpose || (curated ? "Picked by Ember from your library." : "")}
            </p>
          )}
          {!compact && (
            <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[0.74rem] text-faint">
              <span>{kindsWord(row)}</span>
              {others.length > 0 && <span>Also in {others.join(" and ")}</span>}
              <span>
                <span className="ar-pop tabular" key={titles.length}>
                  {titles.length}
                </span>{" "}
                showing
                {count !== undefined && (
                  <>
                    {" "}
                    of <span className="tabular">{count}</span> that fit
                  </>
                )}
              </span>
              <span className={cx(row.pinned && "text-gold", pinSwap && "ar-swap inline-block")}>
                {scheduleWords(row)}
              </span>
              {curated && <span className="text-gold">Ember's list</span>}
            </p>
          )}
          {count !== undefined && count < 5 && !row.pinned && (
            <p className="mt-1 text-[0.76rem] text-gold">
              Few titles fit this row. Replace it, or ask Ember for a wider theme.
            </p>
          )}
        </div>
        {!compact && (
          <button
            type="button"
            aria-pressed={row.pinned}
            aria-label={
              row.pinned ? `Unpin “${row.name}”` : `Pin “${row.name}” so it never changes`
            }
            title={row.pinned ? "Pinned: never changes" : "Pin: this row never changes"}
            disabled={any}
            data-testid="auto-rows-pin"
            onClick={() => {
              if (!row.pinned) {
                setBurst(true);
                setTimeout(() => setBurst(false), 500);
              }
              setEditing(false);
              setPinSwap(true);
              setTimeout(() => setPinSwap(false), 400);
              onEdit({ pinned: !row.pinned });
            }}
            className={cx(
              "ar-pin relative grid min-h-11 min-w-11 place-items-center rounded-lg",
              row.pinned ? "text-gold" : "text-faint hover:text-ink",
              burst && "ar-burst",
            )}
          >
            <span className="ar-icon-swap" key={String(row.pinned)}>
              <Pin
                strokeWidth={1.5}
                className={cx("h-4 w-4", row.pinned && "fill-current")}
                aria-hidden
              />
            </span>
          </button>
        )}
      </div>

      {titles.length > 0 && (
        <ul
          className={cx(
            "mt-3 flex gap-2 overflow-hidden",
            refreshing && "opacity-50 transition-opacity",
          )}
          aria-label={`Titles in ${row.name}`}
        >
          {titles.slice(0, 8).map((id, i) => {
            const s = view.samples?.[id];
            return (
              <li
                key={`${id}-${i}`}
                className="ar-poster w-[4.5rem] shrink-0"
                style={{ animationDelay: `${i * 30}ms` }}
              >
                <Poster serviceId={serviceId} thumb={s?.thumb} title={s?.title} />
              </li>
            );
          })}
        </ul>
      )}

      {editing && !row.pinned && (
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <label className="text-[0.76rem] text-muted">
            Category
            <select
              value={row.categoryEvery}
              onChange={(e) => onEdit({ categoryEvery: e.target.value as CategoryEvery })}
              className="mt-1 block min-h-10 w-full rounded-lg border border-line bg-panel px-2 text-[0.84rem] text-ink"
            >
              {Object.entries(CATEGORY_EVERY).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[0.76rem] text-muted">
            Titles
            <select
              value={row.contentEvery}
              onChange={(e) => onEdit({ contentEvery: e.target.value as ContentEvery })}
              className="mt-1 block min-h-10 w-full rounded-lg border border-line bg-panel px-2 text-[0.84rem] text-ink"
            >
              {Object.entries(CONTENT_EVERY).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[0.76rem] text-muted">
            How many
            <select
              value={row.size}
              onChange={(e) => onEdit({ size: Number(e.target.value) })}
              className="mt-1 block min-h-10 w-full rounded-lg border border-line bg-panel px-2 text-[0.84rem] text-ink"
            >
              {[10, 15, 20, 25, 30, 40].map((n) => (
                <option key={n} value={n}>
                  {n} titles
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {error && (
        <p role="alert" className="ar-shake mt-2 text-[0.8rem] text-bad">
          {error}
        </p>
      )}

      {!compact && row.pinned && (
        <p
          className={cx("mt-3 text-[0.78rem] text-muted", pinSwap && "ar-swap")}
          data-testid="auto-rows-pinned-note"
        >
          Unpin this row to replace it, refresh its titles or edit it.
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-1.5">
        {!compact && !row.pinned && (
          <>
            <Button
              onClick={onReplace}
              disabled={any}
              className="px-3"
              data-testid="auto-rows-replace"
            >
              <Shuffle strokeWidth={1.5} className="h-4 w-4" />{" "}
              {replacing ? "Replacing…" : "Replace"}
            </Button>
            <Button
              onClick={onRefresh}
              disabled={any}
              className="px-3"
              data-testid="auto-rows-refresh"
            >
              <RefreshCw
                strokeWidth={1.5}
                className={cx("h-4 w-4", refreshing && "animate-spin motion-reduce:animate-none")}
              />
              {refreshing ? "Refreshing…" : "Refresh titles"}
            </Button>
            <Button onClick={() => setEditing((e) => !e)} aria-expanded={editing} className="px-3">
              <Pencil strokeWidth={1.5} className="h-4 w-4" /> {editing ? "Done" : "Edit"}
            </Button>
          </>
        )}
        {!compact && (
          <Button onClick={onAsk} className="px-3">
            <MessageCircle strokeWidth={1.5} className="h-4 w-4" /> Ask Ember
          </Button>
        )}
        {group && others.length > 0 && !row.pinned && (
          // In more than one library (12-31): this copy can go, the others stay.
          <Button
            onClick={onLeave}
            disabled={any}
            className="px-3"
            aria-label={`Take out of ${group.name}: “${row.name}”`}
            data-testid="auto-rows-leave"
          >
            <X strokeWidth={1.5} className="h-4 w-4" /> Take out of {group.name}
          </Button>
        )}
        <span className="ml-auto flex gap-1">
          {group && (
            <>
              <button
                type="button"
                className={moveBtn}
                onClick={() => onMove(-1)}
                disabled={any || index === 0}
                aria-label={`Move “${row.name}” up${where}`}
              >
                <ArrowUp strokeWidth={1.5} className="h-4 w-4" />
              </button>
              <button
                type="button"
                className={moveBtn}
                onClick={() => onMove(1)}
                disabled={any || last}
                aria-label={`Move “${row.name}” down${where}`}
              >
                <ArrowDown strokeWidth={1.5} className="h-4 w-4" />
              </button>
            </>
          )}
          {!compact && (
            <button
              type="button"
              className="grid min-h-11 min-w-11 place-items-center rounded-lg text-faint hover:text-bad"
              onClick={onRemove}
              disabled={any}
              aria-label={`Remove “${row.name}”`}
            >
              <Trash2 strokeWidth={1.5} className="h-4 w-4" />
            </button>
          )}
        </span>
      </div>
    </li>
  );
}

function IdeaPicker({
  serviceId,
  onPick,
  onClose,
}: {
  serviceId: string;
  onPick: (idea: AutoIdea) => void;
  onClose: () => void;
}) {
  const ideas = useAutoIdeas(serviceId, true);
  if (ideas.isLoading) return <Skeleton className="h-40" />;
  const list = (ideas.data ?? [])
    .filter((i) => !i.inUse && !i.tooSmall && i.inSeason)
    .sort((a, b) => b.count - a.count);
  return (
    <div
      className="ar-menu rounded-2xl border border-line bg-panel p-2"
      role="listbox"
      aria-label="Row ideas"
    >
      <div className="flex items-center justify-between px-2 py-1">
        <p className="text-[0.82rem] text-muted">Ideas that fit your library</p>
        <button type="button" className="ar-link text-[0.8rem] text-gold" onClick={onClose}>
          Close
        </button>
      </div>
      <ul className="max-h-72 overflow-y-auto">
        {list.map((idea) => (
          <li key={idea.id}>
            <button
              type="button"
              role="option"
              aria-selected={false}
              onClick={() => onPick(idea)}
              className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-raised focus-visible:bg-raised"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[0.86rem] text-ink">{idea.name}</span>
                <span className="block truncate text-[0.74rem] text-faint">{idea.purpose}</span>
              </span>
              <span className="text-[0.74rem] text-faint tabular">{idea.count} titles</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A title's poster; a picture that fails to load becomes a quiet tile with its name. */
function Poster({
  serviceId,
  thumb,
  title,
}: {
  serviceId: string;
  thumb?: string;
  title?: string;
}) {
  const [broken, setBroken] = useState(false);
  if (thumb && !broken)
    return (
      <img
        src={plexArt(serviceId, thumb)}
        alt={title ?? ""}
        loading="lazy"
        onError={() => setBroken(true)}
        className="aspect-[2/3] w-full rounded-md bg-panel object-cover"
      />
    );
  return (
    <div className="grid aspect-[2/3] w-full place-items-center rounded-md bg-panel p-1 text-center text-[0.65rem] leading-tight text-faint">
      {title ?? "…"}
    </div>
  );
}
