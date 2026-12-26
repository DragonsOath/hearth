import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useSearchParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Lightbulb, SlidersHorizontal, X } from "lucide-react";
import {
  TODO_CATEGORIES,
  TODO_CATEGORY_LABEL,
  TODO_PRIORITIES,
  TODO_PRIORITY_LABEL,
  TODO_STATUS_LABEL,
  type Service,
  type TodoCategory,
  type TodoCheck,
  type TodoItem,
  type TodoPriority,
  type TodoStatus,
} from "@dragon-control/core";
import {
  Button,
  EmptyState,
  LinkButton,
  PageHeader,
  Segmented,
  Sheet,
  Skeleton,
  Tag,
  cx,
} from "../components/ui";
import { tintOf } from "../components/command/ProjectCard";
import { KIND_DOT } from "../components/todos/parts";
import { TodoRow, type RowContext } from "../components/todos/TodoRow";
import {
  TODO_PAGE,
  TUCKED_VIEWS,
  extraFilters,
  inView,
  matches,
  nextPage,
  rowsFor,
  tabsFor,
  viewCounts,
  viewFromParam,
  type QuickStatus,
  type TodoFilters,
  type TodoView,
} from "../components/todos/todoViews";
import { useAiName, useWorkspace } from "../data/api";
import { useProjects } from "../data/projects";
import {
  useAddTodo,
  useSaveSuggestion,
  useTodo,
  useTodos,
  useUpdateTodo,
  workOnHref,
  type TodoDraft,
} from "../data/todos";
import { ago } from "../lib/format";
import { FormError } from "./auth/AuthFrame";

/**
 * To-do: what there is to fix, to do, and what would be worth building. Ember notices things as
 * it works; they are only suggestions until you add them.
 *
 * Built to be read at a glance (the owner, 12-25: "too much on screen, too much scrolling"): each
 * item is one line, the views are tabs with their counts (Now, Later, Done), a view shows ten rows
 * and more on a click, and everything about an item opens in its sheet. What is rarely wanted
 * (the other filters, Dismissed, Everything) is one step away under Filters. The view and the
 * filters live in the address, so a filtered list can be bookmarked or opened beside something.
 */

const field =
  "min-h-11 w-full rounded-lg border border-line-strong bg-bg px-3 text-[0.9rem] text-ink focus:border-gold/60 focus:outline-none";

const CHECK_TEXT: Record<TodoCheck["state"], { label: string; cls: string }> = {
  active: { label: "Still happening", cls: "text-warn" },
  "looks-resolved": { label: "Looks resolved", cls: "text-live" },
  unverified: { label: "Not verified", cls: "text-faint" },
};

function statusTag(status: TodoStatus) {
  const tone =
    status === "waiting-approval" || status === "investigating"
      ? "gold"
      : status === "open"
        ? "warn"
        : "neutral";
  return <Tag tone={tone}>{TODO_STATUS_LABEL[status]}</Tag>;
}

function CheckLine({ check }: { check?: TodoCheck }) {
  if (!check) return null;
  const c = CHECK_TEXT[check.state];
  return <span className={cx("text-[0.78rem]", c.cls)}>{c.label}</span>;
}

function systemNames(ids: string[], services: Service[]) {
  return ids.map((id) => services.find((s) => s.id === id)?.name ?? id);
}

/** What each view is called on its tab. */
function viewLabel(view: TodoView, aiName: string): string {
  switch (view) {
    case "now":
      return "Now";
    case "ember":
      return `With ${aiName}`;
    case "later":
      return "Later";
    case "noticed":
      return "Noticed";
    case "done":
      return "Done";
    case "dismissed":
      return "Dismissed";
    case "all":
      return "Everything";
  }
}

/** What an empty view says, in its own words. */
function emptyText(view: TodoView, aiName: string): string {
  switch (view) {
    case "now":
      return "Nothing to deal with right now.";
    case "ember":
      return `${aiName} is not working on anything from the list.`;
    case "later":
      return "Nothing saved for later.";
    case "noticed":
      return `${aiName} has not noticed anything new.`;
    case "done":
      return "Nothing done yet.";
    case "dismissed":
      return "Nothing dismissed.";
    case "all":
      return "Nothing on the list.";
  }
}

/** A filter in a row that wraps: lit while it is on, and a second click turns it off. */
function Chip({
  active,
  onClick,
  children,
  dot,
  dotColor,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  /** A class for the leading dot (the kinds' own colors). */
  dot?: string;
  /** Or its color (a project's own). */
  dotColor?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cx(
        "inline-flex min-h-10 items-center gap-1.5 rounded-full border px-2.5 text-[0.8rem] transition-colors duration-150 sm:px-3 pointer-fine:min-h-9",
        active
          ? "border-gold/60 bg-gold/10 text-gold"
          : "border-line text-muted hover:border-line-strong hover:text-ink",
      )}
    >
      {(dot || dotColor) && (
        <span
          aria-hidden
          className={cx("h-2 w-2 shrink-0 rounded-full", dot)}
          style={dotColor ? { background: dotColor } : undefined}
        />
      )}
      {children}
    </button>
  );
}

function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      <span className="w-16 shrink-0 text-[0.76rem] text-faint">{label}</span>
      {children}
    </div>
  );
}

/** What just happened after a quick action, with a way back. It leaves by itself. */
interface Notice {
  key: number;
  text: string;
  undo?: () => void;
  /** An item to open from the notice (the one just added). */
  open?: string;
}

function useNotice() {
  const [notice, setNotice] = useState<Notice & { leaving?: boolean }>();
  // One holder, never replaced, so the cleanup below clears the timers that are really pending.
  const timers = useRef<{ hide?: number; drop?: number }>({});
  const clear = (t: { hide?: number; drop?: number }) => {
    window.clearTimeout(t.hide);
    window.clearTimeout(t.drop);
  };
  useEffect(() => {
    const t = timers.current;
    return () => clear(t);
  }, []);
  const hide = () => {
    clear(timers.current);
    setNotice((n) => (n ? { ...n, leaving: true } : n));
    timers.current.drop = window.setTimeout(() => setNotice(undefined), 180);
  };
  const show = (n: Omit<Notice, "key">) => {
    clear(timers.current);
    setNotice({ ...n, key: Date.now() });
    timers.current.hide = window.setTimeout(hide, 7000);
  };
  return { notice, show, hide };
}

function AddItem({
  services,
  onClose,
  onAdded,
}: {
  services: Service[];
  onClose: () => void;
  /** Says where the new item went, since it may not be on the page being shown. */
  onAdded: (item: TodoItem) => void;
}) {
  const add = useAddTodo();
  const projects = useProjects();
  const [draft, setDraft] = useState<TodoDraft>({
    category: "issue",
    title: "",
    priority: "medium",
  });
  const [system, setSystem] = useState("");
  const set = (patch: Partial<TodoDraft>) => setDraft((d) => ({ ...d, ...patch }));
  return (
    <Sheet
      label="Add to the to-do list"
      eyebrow="To-do"
      title="Add an item"
      onClose={onClose}
      solid
    >
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate(
            {
              ...draft,
              title: draft.title.trim(),
              description: draft.description?.trim() || undefined,
              services: system ? [system] : undefined,
              projectId: draft.projectId || undefined,
            },
            {
              onSuccess: (item) => {
                onAdded(item);
                onClose();
              },
            },
          );
        }}
      >
        <div>
          <p className="mb-2 text-[0.82rem] text-muted">Kind</p>
          <Segmented
            label="Kind"
            value={draft.category}
            options={TODO_CATEGORIES.map((c) => ({ value: c, label: TODO_CATEGORY_LABEL[c] }))}
            onChange={(category) =>
              set({ category, priority: category === "issue" ? "medium" : "low" })
            }
          />
        </div>
        <div>
          <label htmlFor="todo-title" className="mb-1 block text-[0.82rem] text-muted">
            Title
          </label>
          <input
            id="todo-title"
            required
            minLength={3}
            maxLength={160}
            value={draft.title}
            onChange={(e) => set({ title: e.target.value })}
            placeholder="Title"
            className={field}
          />
        </div>
        <div>
          <label htmlFor="todo-description" className="mb-1 block text-[0.82rem] text-muted">
            Details (optional)
          </label>
          <textarea
            id="todo-description"
            rows={3}
            maxLength={2000}
            value={draft.description ?? ""}
            onChange={(e) => set({ description: e.target.value })}
            className={cx(field, "py-2")}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="todo-system" className="mb-1 block text-[0.82rem] text-muted">
              System (optional)
            </label>
            <select
              id="todo-system"
              value={system}
              onChange={(e) => setSystem(e.target.value)}
              className={field}
            >
              <option value="">None</option>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="todo-project" className="mb-1 block text-[0.82rem] text-muted">
              Project (optional)
            </label>
            <select
              id="todo-project"
              value={draft.projectId ?? ""}
              onChange={(e) => set({ projectId: e.target.value })}
              className={field}
            >
              <option value="">None</option>
              {(projects.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <p className="mb-2 text-[0.82rem] text-muted">Priority</p>
          <Segmented
            label="Priority"
            value={draft.priority ?? "medium"}
            options={TODO_PRIORITIES.map((p) => ({ value: p, label: TODO_PRIORITY_LABEL[p] }))}
            onChange={(priority) => set({ priority })}
          />
        </div>
        <label className="flex min-h-10 items-center gap-2.5 text-[0.88rem] text-ink">
          <input
            type="checkbox"
            checked={draft.status === "deferred"}
            onChange={(e) => set({ status: e.target.checked ? "deferred" : "open" })}
            className="accent-[var(--color-gold)]"
          />
          For later (deferred)
        </label>
        <FormError error={add.error} />
        <div className="flex flex-wrap gap-3">
          <Button
            tone="primary"
            type="submit"
            disabled={add.isPending || draft.title.trim().length < 3}
          >
            Add to the list
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Sheet>
  );
}

function ItemSheet({
  id,
  services,
  onClose,
}: {
  id: string;
  services: Service[];
  onClose: () => void;
}) {
  const aiName = useAiName();
  const item = useTodo(id);
  const update = useUpdateTodo();
  const projects = useProjects();
  const [note, setNote] = useState("");
  const d = item.data;
  const project = d?.projectId ? projects.data?.find((p) => p.id === d.projectId) : undefined;
  const closed = d && (d.status === "resolved" || d.status === "dismissed");
  const act = (status: Exclude<TodoStatus, "suggested">) =>
    d && update.mutate({ id: d.id, status });
  return (
    <Sheet
      label={d ? `To-do #${d.number}` : "To-do item"}
      eyebrow={d ? `#${d.number} · ${TODO_CATEGORY_LABEL[d.category]}` : "To-do"}
      title={d?.title ?? "Loading"}
      onClose={onClose}
      wide
      solid
    >
      {d && (
        <div className="grid gap-6" data-testid="todo-detail">
          <div className="flex flex-wrap items-center gap-2">
            {d.savedAt ? statusTag(d.status) : <Tag>Suggestion, not saved</Tag>}
            <Tag>{TODO_PRIORITY_LABEL[d.priority]} priority</Tag>
            {d.source === "agent" && <Tag>Noticed by {aiName}</Tag>}
          </div>
          {d.check && (
            <div className="rounded-lg border border-line px-4 py-3">
              <p className="text-[0.86rem]">
                <CheckLine check={d.check} />
              </p>
              <p className="mt-1 text-[0.8rem] leading-relaxed text-muted">{d.check.detail}</p>
            </div>
          )}
          {d.description && (
            <p className="text-[0.9rem] leading-relaxed whitespace-pre-wrap text-ink">
              {d.description}
            </p>
          )}
          {d.nextAction && (
            <p className="text-[0.86rem] text-muted">
              <span className="text-faint">Next: </span>
              {d.nextAction}
            </p>
          )}
          <dl className="grid gap-2 text-[0.84rem]">
            {d.services.length > 0 && (
              <div className="flex gap-2">
                <dt className="w-24 shrink-0 text-faint">Systems</dt>
                <dd className="flex flex-wrap gap-x-3">
                  {d.services.map((s) => (
                    <Link
                      key={s}
                      to={`/services/${s}`}
                      className="text-ink underline underline-offset-4"
                    >
                      {systemNames([s], services)[0]}
                    </Link>
                  ))}
                </dd>
              </div>
            )}
            {project && (
              <div className="flex gap-2">
                <dt className="w-24 shrink-0 text-faint">Project</dt>
                <dd>
                  <Link
                    to={`/projects/${project.id}`}
                    className="text-ink underline underline-offset-4"
                  >
                    {project.name}
                  </Link>
                </dd>
              </div>
            )}
            {d.jobs.length > 0 && (
              <div className="flex gap-2">
                <dt className="w-24 shrink-0 text-faint">Plans</dt>
                <dd className="grid gap-1">
                  {d.jobs.map((j) => (
                    <Link
                      key={j.id}
                      to={`/jobs/${j.id}`}
                      className="text-ink underline underline-offset-4"
                    >
                      {j.title} ({j.status.replace("-", " ")})
                    </Link>
                  ))}
                </dd>
              </div>
            )}
            {d.conversationId && (
              <div className="flex gap-2">
                <dt className="w-24 shrink-0 text-faint">Came up in</dt>
                <dd>
                  <Link
                    to={`/ask/${d.conversationId}`}
                    className="text-ink underline underline-offset-4"
                  >
                    the conversation
                  </Link>
                </dd>
              </div>
            )}
            <div className="flex gap-2">
              <dt className="w-24 shrink-0 text-faint">Added</dt>
              <dd className="text-muted">{ago(d.savedAt ?? d.createdAt)}</dd>
            </div>
          </dl>
          {d.evidence.length > 0 && (
            <div>
              <p className="mb-1.5 text-[0.8rem] text-faint">Evidence when it was noted</p>
              <ul className="grid gap-1 text-[0.82rem] text-muted">
                {d.evidence.map((e, i) => (
                  <li key={i}>
                    {e.label}
                    <span className="text-faint">
                      {" "}
                      · {e.kind === "live" ? "checked live" : e.kind}
                      {e.at ? `, ${ago(e.at).toLowerCase()}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid gap-3">
            <div className="flex flex-wrap gap-2">
              {!closed && (
                <LinkButton to={workOnHref(d)} tone="primary">
                  Work on it with {aiName}
                </LinkButton>
              )}
              {!d.savedAt && d.status === "suggested" && (
                <Button onClick={() => act("open")} disabled={update.isPending}>
                  Add to the list
                </Button>
              )}
              {!closed && d.savedAt && (
                <Button onClick={() => act("resolved")} disabled={update.isPending}>
                  Mark resolved
                </Button>
              )}
              {d.status !== "deferred" && !closed && d.savedAt && (
                <Button onClick={() => act("deferred")} disabled={update.isPending}>
                  Defer
                </Button>
              )}
              {(closed || d.status === "deferred") && (
                <Button onClick={() => act("open")} disabled={update.isPending}>
                  Reopen
                </Button>
              )}
              {!closed && (
                <Button tone="quiet" onClick={() => act("dismissed")} disabled={update.isPending}>
                  Dismiss
                </Button>
              )}
            </div>
            <p className="text-[0.76rem] text-faint">
              Working on it in Ember picks up from its history. Any change still needs your approval
              of the exact plan.
            </p>
            <div>
              <p className="mb-2 text-[0.82rem] text-muted">Priority</p>
              <Segmented
                label="Priority"
                value={d.priority}
                options={TODO_PRIORITIES.map((p) => ({ value: p, label: TODO_PRIORITY_LABEL[p] }))}
                onChange={(priority) => update.mutate({ id: d.id, priority })}
              />
            </div>
            <FormError error={update.error} />
          </div>

          <div>
            <p className="mb-2 text-[0.82rem] text-muted">History</p>
            <ol className="grid gap-2 border-l border-line pl-4" data-testid="todo-history">
              {d.history.map((h, i) => (
                <li key={i} className="text-[0.82rem] leading-relaxed">
                  <span className="text-faint">
                    {ago(h.at)} ·{" "}
                    {h.actor === "you" ? "You" : h.actor === "agent" ? aiName : "Hearth"}:{" "}
                  </span>
                  <span className="text-ink">{h.text}</span>
                </li>
              ))}
            </ol>
            <form
              className="mt-3 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!note.trim()) return;
                update.mutate({ id: d.id, note: note.trim() }, { onSuccess: () => setNote("") });
              }}
            >
              <label htmlFor="todo-note" className="sr-only">
                Add a note
              </label>
              <input
                id="todo-note"
                value={note}
                maxLength={1000}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Add a note"
                className={field}
              />
              <Button type="submit" disabled={!note.trim() || update.isPending}>
                Add
              </Button>
            </form>
          </div>
        </div>
      )}
    </Sheet>
  );
}

/** What a quick action says once it is done. */
const SAID: Record<QuickStatus, string> = {
  resolved: "marked done",
  deferred: "saved for later",
  dismissed: "dismissed",
  open: "is back in Now",
};

/** Long enough for the tick to draw and the row to settle out before the list closes over it. */
const SETTLE_MS = 340;

const settle = () =>
  new Promise<void>((done) => {
    const still =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.setTimeout(done, still ? 0 : SETTLE_MS);
  });

export function TodoPage() {
  const aiName = useAiName();
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const todos = useTodos({ suggestions: true });
  const ws = useWorkspace();
  const projects = useProjects();
  const update = useUpdateTodo();
  const save = useSaveSuggestion();
  const { notice, show, hide } = useNotice();
  const [adding, setAdding] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  /** Touch screens: the row whose actions are open under it. */
  const [menu, setMenu] = useState<string>();
  /** Rows just dealt with, and where each is going, while the list catches up. */
  const [leaving, setLeaving] = useState<Record<string, TodoStatus>>({});
  const [failed, setFailed] = useState<string>();
  /** Added on this visit: they lead their view, so a new item is never on a later page. */
  const [fresh, setFresh] = useState<string[]>([]);
  const services = [...(ws.data?.services ?? []), ...(ws.data?.inactiveServices ?? [])].sort(
    (a, b) => a.name.localeCompare(b.name),
  );
  const view = viewFromParam(params.get("view"));
  const filters: TodoFilters = {
    category: (params.get("category") ?? "all") as TodoCategory | "all",
    priority: (params.get("priority") ?? "") as TodoPriority | "",
    project: params.get("project") ?? "",
    system: params.get("system") ?? "",
  };
  const open = params.get("item") ?? undefined;
  // From the address as it is now, not as this render saw it: the sheet's close event
  // arrives asynchronously and can land after a filter change.
  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(window.location.search);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: key !== "item" });
  };
  const clearFilters = () => {
    const next = new URLSearchParams(window.location.search);
    for (const key of ["category", "priority", "project", "system"]) next.delete(key);
    setParams(next, { replace: true });
  };

  const all = todos.data ?? [];
  const counts = viewCounts(all, filters);
  const rows = rowsFor(all, view, filters, fresh);
  // A page at a time. Changing the view or a filter starts again from the first page.
  const pageKey = [view, filters.category, filters.priority, filters.project, filters.system].join(
    "|",
  );
  const [paged, setPaged] = useState({ key: pageKey, shown: TODO_PAGE });
  const shown = paged.key === pageKey ? paged.shown : TODO_PAGE;
  const visible = rows.slice(0, shown);
  const more = nextPage(rows.length, shown);

  const onList = all.filter((t) => t.savedAt || t.status === "suggested");
  const inThisView = onList.filter((t) => inView(t, view));
  const kindCount = (c: TodoCategory) =>
    inThisView.filter((t) => matches(t, filters, "category") && t.category === c).length;
  const usedSystems = services.filter((s) => onList.some((t) => t.services.includes(s.id)));
  const usedProjects = (projects.data ?? []).filter((p) =>
    onList.some((t) => t.projectId === p.id),
  );
  const extras = extraFilters(filters);
  const filtered = filters.category !== "all" || extras > 0;
  const tabs = tabsFor(counts, view);

  const contextOf = (t: TodoItem): RowContext | undefined => {
    const project = t.projectId ? projects.data?.find((p) => p.id === t.projectId) : undefined;
    if (project) return { label: project.name, tint: tintOf(project) };
    if (t.services.length) {
      const names = systemNames(t.services, services);
      return { label: names.length > 1 ? `${names[0]} +${names.length - 1}` : names[0]! };
    }
    if (t.source === "agent") return { label: `From ${aiName}` };
    return undefined;
  };

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["todos"] });
  const stay = (id: string) =>
    setLeaving((l) => {
      const rest = { ...l };
      delete rest[id];
      return rest;
    });

  /**
   * With the keyboard, the row that was dealt with takes the focus away with it: hand it to the
   * row that moved into its place, so the next one is a key press away. Not for a mouse or a
   * finger, where a row lighting up by itself would only be confusing.
   */
  const keepPlace = () => {
    const at = document.activeElement;
    if (!(at instanceof HTMLElement) || !at.matches(":focus-visible")) return () => undefined;
    const row = at.closest("li");
    const list = row?.parentElement;
    const index = row && list ? [...list.children].indexOf(row) : -1;
    return () =>
      window.requestAnimationFrame(() => {
        if (index < 0 || !list?.isConnected || document.activeElement !== document.body) return;
        const next = list.children[Math.min(index, list.children.length - 1)];
        next?.querySelector<HTMLElement>("button, a")?.focus();
      });
  };

  const setStatus = (t: TodoItem, to: QuickStatus) => {
    const from = t.status;
    const refocus = keepPlace();
    setMenu(undefined);
    setFailed(undefined);
    setLeaving((l) => ({ ...l, [t.id]: to }));
    Promise.all([update.mutateAsync({ id: t.id, status: to }), settle()])
      .then(refresh)
      .then(refocus)
      .then(() =>
        show({
          text: `#${t.number} ${from === "suggested" ? "ignored" : SAID[to]}.`,
          undo:
            from === "suggested"
              ? undefined
              : () => {
                  hide();
                  update
                    .mutateAsync({ id: t.id, status: from })
                    .then(refresh)
                    .catch((e: Error) => setFailed(e.message));
                },
        }),
      )
      .catch((e: Error) => setFailed(e.message))
      .finally(() => stay(t.id));
  };

  const saveSuggestion = (t: TodoItem, deferred?: boolean) => {
    setFailed(undefined);
    setLeaving((l) => ({ ...l, [t.id]: deferred ? "deferred" : "open" }));
    Promise.all([save.mutateAsync({ id: t.id, deferred }), settle()])
      .then(refresh)
      .then(() =>
        show({
          text: `#${t.number} ${deferred ? "saved for later" : "added to Now"}.`,
          open: t.id,
        }),
      )
      .catch((e: Error) => setFailed(e.message))
      .finally(() => stay(t.id));
  };

  const onTabKey = (e: React.KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = tabs[(tabs.indexOf(view) + step + tabs.length) % tabs.length]!;
    setParam("view", next === "now" ? "" : next);
    window.requestAnimationFrame(() => document.getElementById(`todo-tab-${next}`)?.focus());
  };

  const nothingYet = !onList.length && !filtered;

  return (
    <>
      <PageHeader
        compact
        eyebrow="Plan"
        title="To-do"
        subtitle={`Kept with ${aiName}, so you do not have to remember it all.`}
        actions={
          <Button tone="primary" onClick={() => setAdding(true)}>
            Add an item
          </Button>
        }
      />

      <div
        role="tablist"
        aria-label="Which items"
        onKeyDown={onTabKey}
        className="mb-3 flex flex-wrap border-b border-line sm:gap-x-1"
        data-testid="todo-views"
      >
        {tabs.map((v) => {
          const active = v === view;
          return (
            <button
              key={v}
              id={`todo-tab-${v}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls="todo-list"
              tabIndex={active ? 0 : -1}
              onClick={() => setParam("view", v === "now" ? "" : v)}
              className={cx(
                "-mb-px inline-flex min-h-11 items-center gap-1.5 border-b-2 px-2.5 text-[0.9rem] transition-colors duration-150 sm:px-3",
                active
                  ? "border-gold font-medium text-gold"
                  : "border-transparent text-muted hover:text-ink",
              )}
            >
              {v === "noticed" && (
                <Lightbulb strokeWidth={1.6} className="h-3.5 w-3.5" aria-hidden />
              )}
              {viewLabel(v, aiName)}{" "}
              <span
                key={counts[v]}
                className={cx(
                  "todo-pop text-[0.78rem] font-normal tabular",
                  active ? "text-gold" : "text-faint",
                )}
              >
                {counts[v]}
              </span>
            </button>
          );
        })}
      </div>

      <div className="mb-2 grid gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <div role="group" aria-label="Kind" className="flex flex-wrap gap-1.5">
            {TODO_CATEGORIES.map((c) => (
              <Chip
                key={c}
                dot={KIND_DOT[c]}
                active={filters.category === c}
                onClick={() => setParam("category", filters.category === c ? "" : c)}
              >
                {TODO_CATEGORY_LABEL[c]}s <span className="text-faint tabular">{kindCount(c)}</span>
              </Chip>
            ))}
          </div>
          <button
            type="button"
            aria-expanded={filtersOpen}
            aria-controls="todo-more-filters"
            onClick={() => setFiltersOpen((o) => !o)}
            className={cx(
              "inline-flex min-h-10 items-center gap-1.5 rounded-full px-2.5 text-[0.8rem] transition-colors duration-150 sm:px-3 pointer-fine:min-h-9",
              filtersOpen || extras ? "text-gold" : "text-muted hover:text-ink",
            )}
          >
            <SlidersHorizontal strokeWidth={1.6} className="h-4 w-4" aria-hidden />
            {/* A phone keeps the kinds and this on one line: the icon alone, named for readers. */}
            <span className="max-sm:sr-only">Filters</span>
            {extras > 0 && <span className="tabular">{extras}</span>}
          </button>
          {filtered && (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex min-h-10 items-center gap-1 rounded-full px-2 text-[0.8rem] text-muted transition-colors duration-150 hover:text-ink pointer-fine:min-h-9"
            >
              <X strokeWidth={1.6} className="h-3.5 w-3.5" aria-hidden />
              Clear
            </button>
          )}
        </div>
        {filtersOpen && (
          <div
            id="todo-more-filters"
            className="grid gap-2 rounded-xl border border-line px-3 py-2.5"
            data-testid="todo-more-filters"
          >
            <FilterGroup label="Priority">
              {TODO_PRIORITIES.map((p) => (
                <Chip
                  key={p}
                  active={filters.priority === p}
                  onClick={() => setParam("priority", filters.priority === p ? "" : p)}
                >
                  {TODO_PRIORITY_LABEL[p]}
                </Chip>
              ))}
            </FilterGroup>
            {usedProjects.length > 0 && (
              <FilterGroup label="Project">
                {usedProjects.map((p) => (
                  <Chip
                    key={p.id}
                    dotColor={tintOf(p)}
                    active={filters.project === p.id}
                    onClick={() => setParam("project", filters.project === p.id ? "" : p.id)}
                  >
                    {p.name}
                  </Chip>
                ))}
              </FilterGroup>
            )}
            {usedSystems.length > 0 && (
              <FilterGroup label="System">
                {usedSystems.map((s) => (
                  <Chip
                    key={s.id}
                    active={filters.system === s.id}
                    onClick={() => setParam("system", filters.system === s.id ? "" : s.id)}
                  >
                    {s.name}
                  </Chip>
                ))}
              </FilterGroup>
            )}
            <FilterGroup label="Lists">
              {TUCKED_VIEWS.map((v) => (
                <Chip
                  key={v}
                  active={view === v}
                  onClick={() => setParam("view", view === v ? "" : v)}
                >
                  {viewLabel(v, aiName)} <span className="text-faint tabular">{counts[v]}</span>
                </Chip>
              ))}
            </FilterGroup>
          </div>
        )}
      </div>

      {failed && (
        <p role="alert" className="mb-3 text-[0.84rem] text-bad">
          That did not save: {failed} Try again.
        </p>
      )}

      <div
        id="todo-list"
        role="tabpanel"
        aria-labelledby={`todo-tab-${view}`}
        className="@container"
      >
        {todos.isLoading ? (
          <div className="todo-skeleton grid gap-2" aria-busy="true" aria-label="Loading the list">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} className="h-10" />
            ))}
          </div>
        ) : todos.error && !todos.data ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-[0.9rem] text-bad">
            Could not load the list: {todos.error.message}
            <Button onClick={() => void todos.refetch()}>Try again</Button>
          </div>
        ) : nothingYet ? (
          <EmptyState title="Nothing on the list yet">
            {`Add something here, or tell ${aiName} "add it to the list" when it spots something worth keeping.`}
          </EmptyState>
        ) : rows.length === 0 ? (
          <div
            className="flex flex-wrap items-center justify-center gap-3 rounded-xl border border-dashed border-line-strong px-5 py-8 text-center text-[0.9rem] text-muted"
            data-testid="todo-empty"
          >
            {filtered ? "Nothing here matches these filters." : emptyText(view, aiName)}
            {filtered && <Button onClick={clearFilters}>Clear the filters</Button>}
          </div>
        ) : (
          <>
            <ul
              className="divide-y divide-line"
              data-testid={view === "noticed" ? "todo-suggestions" : "todo-rows"}
            >
              {visible.map((t) => (
                <TodoRow
                  key={t.id}
                  item={t}
                  view={view}
                  aiName={aiName}
                  context={contextOf(t)}
                  leaving={leaving[t.id]}
                  menuOpen={menu === t.id}
                  busy={Boolean(leaving[t.id])}
                  onMenu={() => setMenu((m) => (m === t.id ? undefined : t.id))}
                  onOpen={() => setParam("item", t.id)}
                  onStatus={(to) => setStatus(t, to)}
                  onSave={(deferred) => saveSuggestion(t, deferred)}
                />
              ))}
            </ul>
            <div className="mt-2 flex min-h-11 flex-wrap items-center justify-between gap-3 border-t border-line pt-2">
              <p className="text-[0.8rem] text-faint tabular" data-testid="todo-shown">
                {visible.length} of {rows.length}
              </p>
              {more > 0 && (
                <Button
                  className="min-h-10 px-4"
                  onClick={() => setPaged({ key: pageKey, shown: shown + TODO_PAGE })}
                  data-testid="todo-more"
                >
                  {more === rows.length - shown && more < TODO_PAGE
                    ? `Show the last ${more}`
                    : `Show ${more} more`}
                </Button>
              )}
            </div>
          </>
        )}
      </div>

      {/* On the page itself, not inside the route's wrapper: its entrance animation makes it
          the box that "fixed" is measured from, which would pin this to the end of the list. */}
      {notice &&
        createPortal(
          <div
            className="pointer-events-none fixed inset-x-0 bottom-[calc(5.75rem+env(safe-area-inset-bottom))] z-40 flex justify-center px-4 md:bottom-6"
            role="status"
            aria-live="polite"
          >
            <div
              key={notice.key}
              data-leaving={notice.leaving ? "true" : undefined}
              className="todo-toast pointer-events-auto flex max-w-full items-center gap-3 sheet-solid rounded-xl border border-line-strong py-1.5 pr-1.5 pl-4 text-[0.86rem] text-ink shadow-[0_10px_30px_-8px_rgb(0_0_0/0.7)]"
              data-testid="todo-notice"
            >
              <span className="min-w-0">{notice.text}</span>
              {notice.undo && (
                <button
                  type="button"
                  onClick={notice.undo}
                  className="min-h-9 rounded-lg px-2.5 font-medium text-gold hover:bg-gold/10"
                >
                  Undo
                </button>
              )}
              {notice.open && (
                <button
                  type="button"
                  onClick={() => {
                    const id = notice.open!;
                    hide();
                    setParam("item", id);
                  }}
                  className="min-h-9 rounded-lg px-2.5 font-medium text-gold hover:bg-gold/10"
                >
                  Open
                </button>
              )}
              <button
                type="button"
                aria-label="Close this notice"
                onClick={hide}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-muted hover:text-ink"
              >
                <X strokeWidth={1.6} className="h-4 w-4" aria-hidden />
              </button>
            </div>
          </div>,
          document.body,
        )}

      {adding && (
        <AddItem
          services={services}
          onClose={() => setAdding(false)}
          onAdded={(t) => {
            setFresh((f) => [...f, t.id]);
            show({
              text: `#${t.number} ${t.status === "deferred" ? "saved for later" : "added to Now"}.`,
              open: t.id,
            });
          }}
        />
      )}
      {open && <ItemSheet id={open} services={services} onClose={() => setParam("item", "")} />}
    </>
  );
}
