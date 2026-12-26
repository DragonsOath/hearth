import { useState } from "react";
import { Link } from "react-router";
import { MessageCircle, Plus } from "lucide-react";
import { TODO_STATUS_LABEL, type TodoItem, type TodoPriority } from "@dragon-control/core";
import { useAddTodo, useTodos, useUpdateTodo } from "../../data/todos";
import { useJobs } from "../../data/jobs";
import { JobCard } from "../cave/Progress";
import { DoneCheck } from "../todos/parts";
import { cx } from "../ui";

/**
 * Small tools that open as panels in conversation mode: the to-do list (tick off, add, change
 * priority) and plans (waiting, running, finished). The full pages stay where they are.
 */

const ACTIVE = new Set(["open", "investigating", "waiting-approval"]);
/** Still to deal with (not done). */
export const isActiveTodo = (t: Pick<TodoItem, "status">) => ACTIVE.has(t.status);
const RANK: Record<TodoPriority, number> = { high: 0, medium: 1, low: 2 };
// Amber is the color for "look at this"; red stays for things that failed.
const PRIORITY_CLS: Record<TodoPriority, string> = {
  high: "text-amber",
  medium: "text-muted",
  low: "text-faint",
};
/** Rows shown at first, and added by each "Show 10 more" (the same as the To-do page). */
const PAGE = 10;

export function TodoPanel({
  view: shown,
  onWork,
  aiName = "Ember",
}: {
  view?: "active" | "done";
  /** Work on this: hands an unfinished task to Ember (the Lair's panel). */
  onWork?: (t: TodoItem) => void;
  aiName?: string;
} = {}) {
  const todos = useTodos();
  const update = useUpdateTodo();
  const add = useAddTodo();
  const [own, setView] = useState<"active" | "done">("active");
  // In the Lair the panel's own tabs choose; in the War Room this list has its own switch.
  const view = shown ?? own;
  const [title, setTitle] = useState("");
  // A page at a time, by a click, not an endless list; each view starts from its first page.
  const [paged, setPaged] = useState({ view, rows: PAGE });
  const rows = paged.view === view ? paged.rows : PAGE;
  // What was just added here leads the list until the panel is closed, so a new task is
  // never out of sight on a later page (a new task is low priority, and would sort last).
  const [fresh, setFresh] = useState<string[]>([]);
  const all = (todos.data ?? []).filter((t) => t.savedAt);
  const list = all
    .filter((t) => (view === "active" ? ACTIVE.has(t.status) : t.status === "resolved"))
    .sort((a, b) =>
      view === "done"
        ? // The one just ticked off is on top.
          (b.resolvedAt ?? b.updatedAt).localeCompare(a.resolvedAt ?? a.updatedAt)
        : Number(fresh.includes(b.id)) - Number(fresh.includes(a.id)) ||
          RANK[a.priority] - RANK[b.priority] ||
          b.updatedAt.localeCompare(a.updatedAt),
    );
  const more = Math.min(PAGE, list.length - rows);
  const activeCount = all.filter((t) => ACTIVE.has(t.status)).length;
  const toggle = (t: TodoItem) =>
    update.mutate({ id: t.id, status: t.status === "resolved" ? "open" : "resolved" });
  return (
    <div className="space-y-3" data-testid="talk-todo">
      <div
        hidden={shown !== undefined}
        role="tablist"
        aria-label="Which items"
        className="flex gap-1 rounded-lg border border-line p-1"
      >
        {(["active", "done"] as const).map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={view === v}
            onClick={() => setView(v)}
            className={cx(
              "min-h-9 flex-1 rounded-md text-[0.84rem]",
              view === v ? "bg-gold/15 text-gold" : "text-muted hover:text-ink",
            )}
          >
            {v === "active" ? `To deal with (${activeCount})` : "Done"}
          </button>
        ))}
      </div>
      {todos.isLoading ? (
        <p className="text-[0.84rem] text-muted">Loading…</p>
      ) : todos.error ? (
        <p role="alert" className="text-[0.84rem] text-bad">
          Could not load the list: {todos.error.message}
        </p>
      ) : list.length === 0 ? (
        <p className="text-[0.84rem] text-faint">
          {view === "active" ? "Nothing to deal with." : "Nothing done yet."}
        </p>
      ) : (
        <>
          {/* One line each (12-25, the owner: "too much on screen"): the tick, the title, and
              the two things done from here. Its state shows only when it is not plainly open
              (Ember is on it, or a plan waits for approval). */}
          <ul className="divide-y divide-line" data-testid="talk-todo-rows">
            {list.slice(0, rows).map((t) => (
              <li key={t.id} className="flex items-center gap-1 py-0.5">
                <DoneCheck
                  edge
                  checked={t.status === "resolved"}
                  label={`${t.status === "resolved" ? "Reopen" : "Mark done"}: ${t.title}`}
                  onChange={() => toggle(t)}
                />
                <div className="min-w-0 flex-1 py-1">
                  <p
                    className={cx(
                      "line-clamp-2 text-[0.88rem] leading-snug",
                      t.status === "resolved" ? "text-muted" : "text-ink",
                    )}
                    title={t.title}
                  >
                    <span className="text-faint">#{t.number} </span>
                    {t.title}
                  </p>
                  {t.status !== "open" && t.status !== "resolved" && (
                    <p className="text-[0.74rem] text-gold">{TODO_STATUS_LABEL[t.status]}</p>
                  )}
                </div>
                {onWork && t.status !== "resolved" && (
                  <button
                    type="button"
                    onClick={() => onWork(t)}
                    aria-label={`Work on this with ${aiName}: ${t.title}`}
                    title={`Work on this with ${aiName}`}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted transition-colors duration-150 hover:bg-raised hover:text-gold"
                    data-testid="todo-work-on"
                  >
                    <MessageCircle strokeWidth={1.75} className="h-4 w-4" aria-hidden />
                  </button>
                )}
                <label className="shrink-0">
                  <span className="sr-only">Priority of {t.title}</span>
                  <select
                    value={t.priority}
                    onChange={(e) =>
                      update.mutate({ id: t.id, priority: e.target.value as TodoPriority })
                    }
                    className={cx(
                      "min-h-9 cursor-pointer rounded-md border border-transparent bg-bg px-1 text-[0.76rem] transition-colors duration-150 hover:border-line-strong focus:border-gold/60",
                      PRIORITY_CLS[t.priority],
                    )}
                  >
                    <option value="high">High</option>
                    <option value="medium">Medium</option>
                    <option value="low">Low</option>
                  </select>
                </label>
              </li>
            ))}
          </ul>
          {more > 0 && (
            <button
              type="button"
              onClick={() => setPaged({ view, rows: rows + PAGE })}
              className="inline-flex min-h-9 items-center rounded-lg border border-line-strong px-3 text-[0.8rem] text-ink transition-colors duration-150 hover:border-gold hover:text-gold"
              data-testid="talk-todo-more"
            >
              Show {more} more
              <span className="ml-1.5 text-faint tabular">
                {Math.min(rows, list.length)} of {list.length}
              </span>
            </button>
          )}
        </>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const text = title.trim();
          if (!text) return;
          add.mutate(
            { category: "task", title: text },
            {
              onSuccess: (item) => {
                setTitle("");
                setFresh((f) => [...f, item.id]);
              },
            },
          );
        }}
      >
        <label className="min-w-0 flex-1">
          <span className="sr-only">New to-do item</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Add a task…"
            className="min-h-10 w-full rounded-lg border border-line bg-bg px-3 text-[0.86rem] text-ink placeholder:text-faint focus:border-gold/60 focus:outline-none"
          />
        </label>
        <button
          type="submit"
          disabled={!title.trim() || add.isPending}
          aria-label="Add the task"
          className="flex h-10 w-10 items-center justify-center rounded-lg border border-gold/50 text-gold disabled:opacity-40"
        >
          <Plus strokeWidth={1.75} className="h-4 w-4" />
        </button>
      </form>
      {(add.error || update.error) && (
        <p role="alert" className="text-[0.8rem] text-bad">
          {(add.error ?? update.error)!.message}
        </p>
      )}
      <Link to="/todo" className="inline-block text-[0.78rem] text-gold hover:underline">
        The full to-do page
      </Link>
    </div>
  );
}

export function PlansPanel() {
  const jobs = useJobs();
  const list = [...(jobs.data ?? [])]
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
    .slice(0, 12);
  if (jobs.isLoading) return <p className="text-[0.84rem] text-muted">Loading…</p>;
  if (jobs.error)
    return (
      <p role="alert" className="text-[0.84rem] text-bad">
        Could not load plans: {jobs.error.message}
      </p>
    );
  if (!list.length) return <p className="text-[0.84rem] text-faint">No plans yet.</p>;
  return (
    <div className="space-y-2" data-testid="talk-plans-panel">
      {list.map((j) => (
        <JobCard key={j.id} id={j.id} />
      ))}
    </div>
  );
}
