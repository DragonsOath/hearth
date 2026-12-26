import { Link } from "react-router";
import {
  Clock,
  Flag,
  Hourglass,
  Lightbulb,
  MessageCircle,
  MoreHorizontal,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  TODO_PRIORITY_LABEL,
  TODO_STATUS_LABEL,
  type TodoItem,
  type TodoStatus,
} from "@dragon-control/core";
import { workOnHref } from "../../data/todos";
import { dateTime, shortAgo } from "../../lib/format";
import { cx } from "../ui";
import { DoneCheck, KindTag } from "./parts";
import { rowActions, whenOf, type QuickStatus, type TodoView } from "./todoViews";

/**
 * One item on the To-do page, on one line (the owner, 12-25: "too much on screen"): the tick, its
 * kind in color, the title, where it belongs, and how old it is. Everything else opens on a
 * click. The quick actions take the age's place under a mouse or the keyboard focus; on a touch
 * screen the "More actions" button opens them under the row, so they are always in reach.
 */

/** Where an item belongs: its project (in the project's color), else its system, else who noticed. */
export interface RowContext {
  label: string;
  /** A project's own color; absent for a system or the AI. */
  tint?: string;
}

const CHECK: Record<"active" | "looks-resolved", { label: string; cls: string }> = {
  active: { label: "Still happening", cls: "text-warn" },
  "looks-resolved": { label: "Looks resolved", cls: "text-live" },
};

const quickCls =
  "flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors duration-150 hover:bg-raised hover:text-gold focus-visible:text-gold disabled:opacity-40";

function Quick({
  icon: Icon,
  label,
  onClick,
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={quickCls}
    >
      <Icon strokeWidth={1.6} className="h-4 w-4" aria-hidden />
    </button>
  );
}

const suggestCls =
  "inline-flex min-h-10 items-center rounded-lg px-3 text-[0.8rem] transition-colors duration-150 disabled:opacity-40 pointer-fine:min-h-8";

const stripCls =
  "inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line-strong px-3 text-[0.82rem] text-ink transition-colors duration-150 hover:border-gold hover:text-gold disabled:opacity-40";

export function TodoRow({
  item: t,
  view,
  aiName,
  context,
  leaving,
  menuOpen,
  busy,
  onMenu,
  onOpen,
  onStatus,
  onSave,
}: {
  item: TodoItem;
  view: TodoView;
  aiName: string;
  context?: RowContext;
  /** Just dealt with (and where it is going): it settles out while the list catches up. */
  leaving?: TodoStatus;
  /** Touch screens: its actions are open under the row. */
  menuOpen: boolean;
  busy: boolean;
  onMenu: () => void;
  onOpen: () => void;
  onStatus: (to: QuickStatus) => void;
  /** A suggestion goes onto the list, or straight to Later. */
  onSave: (deferred?: boolean) => void;
}) {
  const a = rowActions(t.status);
  const when = whenOf(t);
  const done = t.status === "resolved";
  const waiting = t.status === "waiting-approval";
  const check = t.check && t.check.state !== "unverified" ? CHECK[t.check.state] : undefined;
  const hasMenu = Boolean(a.work || a.later || a.bring || a.dismiss);
  // "All" mixes every state, so each row says its own; elsewhere the tab already says it.
  const state =
    view === "all" && t.status !== "open" && !waiting ? TODO_STATUS_LABEL[t.status] : undefined;
  const age = (
    <time
      dateTime={when.at}
      title={`${when.word} ${dateTime(when.at)}`}
      className="text-[0.76rem] text-faint tabular"
    >
      {shortAgo(when.at)}
    </time>
  );

  return (
    <li
      className="todo-item"
      data-leaving={leaving ? "true" : undefined}
      data-testid="todo-item"
      data-status={t.status}
    >
      <div className="flex flex-wrap items-center gap-x-1 rounded-lg transition-colors duration-150 hover:bg-raised/50 focus-within:bg-raised/50">
        {a.tick ? (
          <DoneCheck
            // Ticked the moment it is pressed, so the mark draws while Hearth saves it.
            checked={(leaving ?? t.status) === "resolved"}
            label={`${done ? "Reopen" : "Mark done"}: ${t.title}`}
            disabled={busy}
            onChange={() => onStatus(done ? "open" : "resolved")}
          />
        ) : (
          <span className="flex h-10 w-9 shrink-0 items-center justify-center" aria-hidden>
            {a.suggestion ? (
              <Lightbulb strokeWidth={1.5} className="h-4 w-4 text-gold" />
            ) : (
              <X strokeWidth={1.5} className="h-4 w-4 text-faint" />
            )}
          </span>
        )}
        <button
          type="button"
          onClick={onOpen}
          className="flex min-h-10 min-w-0 flex-1 items-center gap-1.5 rounded-lg py-1.5 pr-1 text-left @lg:gap-2"
          data-testid="todo-row"
        >
          <KindTag kind={t.category} />{" "}
          {/* Its own narrow column, kept even when empty, so every title starts in line. */}
          <span className="flex w-3.5 shrink-0 justify-center" aria-hidden>
            {t.priority === "high" && !done && (
              <Flag strokeWidth={1.75} className="h-3.5 w-3.5 fill-amber/25 text-amber" />
            )}
          </span>
          <span
            className={cx(
              "line-clamp-2 min-w-0 flex-1 text-[0.92rem] leading-snug @lg:line-clamp-1",
              done || t.status === "dismissed" ? "text-muted" : "text-ink",
            )}
            title={t.title}
          >
            <span className="text-faint tabular">#{t.number} </span>
            {t.title}
            <span className="sr-only">, {TODO_PRIORITY_LABEL[t.priority]} priority</span>
          </span>
          {waiting && (
            <span
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-amber/45 px-2 py-px text-[0.72rem] text-amber"
              title={TODO_STATUS_LABEL[t.status]}
            >
              <Hourglass strokeWidth={1.75} className="h-3 w-3" aria-hidden />
              <span className="sr-only @2xl:not-sr-only">{TODO_STATUS_LABEL[t.status]}</span>
            </span>
          )}
          {state && (
            <span className="hidden shrink-0 rounded-full border border-line-strong px-2 py-px text-[0.72rem] text-muted @lg:inline-flex">
              {state}
            </span>
          )}
          {check && (
            <span
              className={cx(
                "hidden shrink-0 items-center gap-1.5 text-[0.76rem] @2xl:inline-flex",
                check.cls,
              )}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
              {check.label}
            </span>
          )}
          {/* One width whether or not it holds anything, so the column beside it lines up. */}
          <span className="hidden w-[8.5rem] shrink-0 items-center gap-1.5 text-[0.78rem] text-muted @3xl:inline-flex">
            {context?.tint && (
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: context.tint }}
                aria-hidden
              />
            )}
            <span className="truncate">{context?.label}</span>
          </span>
        </button>

        {a.suggestion ? (
          <div className="flex items-center gap-1.5 pr-1 @max-lg:basis-full @max-lg:pb-2 @max-lg:pl-9">
            <span className="mr-1 @max-lg:hidden">{age}</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => onSave()}
              aria-label={`Add #${t.number} to the list`}
              className={cx(suggestCls, "dc-primary font-medium")}
            >
              Add
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onSave(true)}
              aria-label={`Save #${t.number} for later`}
              className={cx(
                suggestCls,
                "border border-line-strong text-ink hover:border-gold hover:text-gold",
              )}
            >
              Later
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onStatus("dismissed")}
              aria-label={`Ignore #${t.number}`}
              className={cx(suggestCls, "text-muted hover:text-gold")}
            >
              Ignore
            </button>
          </div>
        ) : (
          <div className="relative flex min-w-9 shrink-0 items-center justify-end pr-1 pointer-fine:min-w-24">
            {hasMenu && (
              <div className="todo-quick hidden items-center pointer-fine:flex">
                {a.work && (
                  <Link
                    to={workOnHref(t)}
                    aria-label={`Work on it with ${aiName}: ${t.title}`}
                    title={`Work on it with ${aiName}`}
                    className={quickCls}
                  >
                    <MessageCircle strokeWidth={1.6} className="h-4 w-4" aria-hidden />
                  </Link>
                )}
                {a.later && (
                  <Quick
                    icon={Clock}
                    label={`Later: ${t.title}`}
                    disabled={busy}
                    onClick={() => onStatus("deferred")}
                  />
                )}
                {a.bring && (
                  <Quick
                    icon={Undo2}
                    label={`Move to Now: ${t.title}`}
                    disabled={busy}
                    onClick={() => onStatus("open")}
                  />
                )}
                {a.dismiss && (
                  <Quick
                    icon={X}
                    label={`Dismiss: ${t.title}`}
                    disabled={busy}
                    onClick={() => onStatus("dismissed")}
                  />
                )}
              </div>
            )}
            <span className="todo-age pointer-coarse:@max-lg:hidden pointer-fine:pointer-events-none pointer-fine:absolute pointer-fine:right-2">
              {age}
            </span>
            {hasMenu && (
              <button
                type="button"
                aria-expanded={menuOpen}
                aria-label={`More actions: ${t.title}`}
                onClick={onMenu}
                className={cx(
                  "ml-1 flex h-10 w-9 items-center justify-center rounded-lg transition-colors duration-150 pointer-fine:hidden",
                  menuOpen ? "bg-raised text-gold" : "text-muted",
                )}
              >
                <MoreHorizontal strokeWidth={1.6} className="h-5 w-5" aria-hidden />
              </button>
            )}
          </div>
        )}

        {menuOpen && hasMenu && (
          <div
            className="flex basis-full flex-wrap gap-2 pt-0.5 pr-1 pb-2.5 pl-9 pointer-fine:hidden"
            data-testid="todo-row-actions"
          >
            {a.work && (
              <Link to={workOnHref(t)} className={stripCls}>
                <MessageCircle strokeWidth={1.6} className="h-4 w-4" aria-hidden />
                Work on it with {aiName}
              </Link>
            )}
            {a.later && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onStatus("deferred")}
                className={stripCls}
              >
                <Clock strokeWidth={1.6} className="h-4 w-4" aria-hidden />
                Later
              </button>
            )}
            {a.bring && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onStatus("open")}
                className={stripCls}
              >
                <Undo2 strokeWidth={1.6} className="h-4 w-4" aria-hidden />
                Move to Now
              </button>
            )}
            {a.dismiss && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onStatus("dismissed")}
                className={stripCls}
              >
                <X strokeWidth={1.6} className="h-4 w-4" aria-hidden />
                Dismiss
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}
