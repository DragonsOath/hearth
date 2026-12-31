import { useAiName } from "../../data/api";
import { ToolImage } from "../panels/ToolImage";
import { usePanelView, useScrollMemory } from "../desk/groups";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Minus,
  Pencil,
  Save,
  List,
  Search,
  TriangleAlert,
  X,
} from "lucide-react";
import { useForgeWaiting } from "./forge";
import { useSwapWorkspace } from "./dock";
import type {
  WorkspaceChoice,
  WorkspaceColumn,
  WorkspaceItem,
  WorkspacePlanView,
} from "@dragon-control/core";
import { Button, cx } from "../ui";
import { usePanelChrome } from "../desk/chrome";
import { bytes } from "../../lib/format";
import { EditDialog, SaveDialog } from "./dialogs";
import { ITEM_STATUS, ItemBadge, PlanCard } from "./plan";
import { AutoRowsBoard } from "../homeRows/AutoRows";
import { PickBoard } from "./pick";
import { CaptureButton } from "../capture/Capture";
import { PanelDecoration, brandStyle, hearthPanelBrand } from "../panels/brands";
import { useMeasuredSize } from "../panels/size";
import {
  useDiscardWorkspace,
  useEditWorkspace,
  useSaveWorkspace,
  useSaveWorkspaceNote,
  useSavedWorkspaces,
  useSelectInWorkspace,
  useSubmitWorkspace,
  useWorkspace,
  useWorkspaceState,
} from "../../data/workspaces";

/**
 * A workspace Ember opened beside the conversation (feature request 20): its items in a
 * fast scrolling list with your choice per item, search, filter, sort, and Submit. Everything
 * shown comes from validated data and these fixed components; nothing the AI wrote runs here.
 * Your choices are saved as you make them. Minimize keeps it; closing a temporary one asks first
 * and removes only the workspace, never files, services, or plans.
 */

const ROW = 44;
/** Cells pinned to the right edge while the rest of the row scrolls sideways. */
const STICKY = "sticky z-[1] h-full bg-panel pl-1 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.6)]";
const OVERSCAN = 12;
const SAVE_DELAY = 400;

type Filter = "all" | "undecided" | "warnings" | `choice:${string}` | `plan:${string}`;
type Sort = { key: string; dir: 1 | -1 } | undefined;

const toneClass = (tone: WorkspaceChoice["tone"], on: boolean, suggested: boolean) =>
  !on
    ? "border-line text-faint hover:border-line-strong hover:text-ink"
    : cx(
        suggested && "border-dashed",
        tone === "good"
          ? "border-ok/70 bg-ok/15 text-ok"
          : tone === "warn"
            ? "border-warn/70 bg-warn/15 text-warn"
            : "border-gold/60 bg-gold/10 text-gold",
      );

/**
 * One tap for the whole list (owner 12-31: "I don't want to tap 42 different options, I want to
 * scan, see it's good and say good"). Real buttons, the first choice leading; the label swaps to
 * say what happened, and the words are announced.
 */
function BulkBar({
  choices,
  count,
  whole,
  onChoose,
}: {
  choices: { value: string; label: string; tone?: "good" | "warn" | "neutral" }[];
  count: number;
  whole: boolean;
  onChoose: (value: string | null) => void;
}) {
  const [done, setDone] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const act = (value: string | null, said: string) => {
    onChoose(value);
    setDone(said);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setDone(null), 1800);
  };
  const scope = whole ? `all ${count}` : `these ${count}`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {choices.map((c, n) => {
        const said = `Marked ${scope} ${c.label}`;
        const showing = done === said;
        return (
          <button
            key={c.value}
            type="button"
            disabled={!count}
            onClick={() => act(c.value, said)}
            className={cx(
              "relative min-h-10 overflow-hidden rounded-xl border px-4 text-[0.86rem] font-medium",
              "transition-[transform,background-color,border-color] duration-150 ease-out active:scale-[0.97]",
              "motion-reduce:transition-none motion-reduce:active:scale-100 disabled:opacity-40",
              n === 0
                ? c.tone === "warn"
                  ? "border-warn/70 bg-warn/15 text-warn"
                  : "border-ok/70 bg-ok/15 text-ok hover:bg-ok/25"
                : "border-line-strong text-muted hover:text-ink",
            )}
          >
            <span
              key={showing ? "done" : "idle"}
              className="inline-block animate-[bulkSwap_180ms_cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:animate-none"
            >
              {showing ? `${c.label}: all ${count} ✓` : `${c.label} ${scope}`}
            </span>
          </button>
        );
      })}
      <button
        type="button"
        disabled={!count}
        onClick={() => act(null, "Cleared")}
        className="min-h-10 px-2 text-[0.8rem] text-faint hover:text-gold disabled:opacity-40"
      >
        {done === "Cleared" ? "Cleared" : "Clear"}
      </button>
      <span className="sr-only" aria-live="polite">
        {done ?? ""}
      </span>
    </div>
  );
}

function Cell({ column, value }: { column: WorkspaceColumn; value: unknown }) {
  if (value === null || value === undefined || value === "")
    return <span className="text-faint">-</span>;
  if (column.kind === "bytes" && typeof value === "number")
    return <span className="tabular-nums">{bytes(value)}</span>;
  if (column.kind === "number" && typeof value === "number")
    return (
      <span className="tabular-nums">
        {/* A year is a label, not a quantity: 1990, never "1,990" (owner 12-31, phone). */}
        {/year/i.test(column.key) || /year/i.test(column.label)
          ? String(value)
          : value.toLocaleString()}
      </span>
    );
  if (column.kind === "badge")
    return (
      <span className="rounded-full border border-line-strong px-2 py-0.5 text-[0.72rem] text-muted">
        {String(value)}
      </span>
    );
  return (
    <span className={cx(column.kind === "path" && "font-mono text-[0.76rem] text-muted")}>
      {String(value)}
    </span>
  );
}

const CARD_PAGE = 40;

/**
 * The list on a phone (12-30): one card per item, in the page's own scroll. The first column is
 * the card's title (it wraps, never cut to "ONE PIECE (2..."), the other columns are short
 * "label: value" lines, and the choices are full-width buttons a thumb can hit. Long lists come in
 * pages of 40 with a Show more button, so a thousand items don't draw at once.
 */
function CardList({
  items,
  columns,
  choices,
  choiceOf,
  choose,
  aiName,
  nameOf,
  title,
  sort,
  setSort,
  plan,
}: {
  items: WorkspaceItem[];
  columns: WorkspaceColumn[];
  choices: WorkspaceChoice[];
  choiceOf: (item: WorkspaceItem) => { value?: string; suggested: boolean };
  choose: (changes: Record<string, string | null>) => void;
  aiName: string;
  nameOf: (id: string) => string;
  title: string;
  sort: Sort;
  setSort: (s: Sort) => void;
  plan?: WorkspacePlanView;
}) {
  const [limit, setLimit] = useState(CARD_PAGE);
  const [main, ...rest] = columns;
  const sortValue = sort ? `${sort.key}:${sort.dir}` : "";
  return (
    <div className="space-y-2 px-3 py-3" data-testid="workspace-list" aria-label={title}>
      {columns.length > 1 && (
        <label className="flex items-center gap-2 text-[0.78rem] text-faint">
          Sort
          <select
            value={sortValue}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) return setSort(undefined);
              const i = v.lastIndexOf(":");
              setSort({ key: v.slice(0, i), dir: v.slice(i + 1) === "-1" ? -1 : 1 });
            }}
            className="min-h-9 min-w-0 flex-1 rounded-lg border border-line-strong bg-bg px-2 text-[0.82rem] text-ink"
          >
            <option value="">As Ember listed them</option>
            {columns.flatMap((c) => [
              <option key={`${c.key}:1`} value={`${c.key}:1`}>
                {c.label}, A to Z / low to high
              </option>,
              <option key={`${c.key}:-1`} value={`${c.key}:-1`}>
                {c.label}, Z to A / high to low
              </option>,
            ])}
          </select>
        </label>
      )}
      {items.length === 0 ? (
        <p className="px-1 py-8 text-center text-[0.86rem] text-faint">Nothing matches.</p>
      ) : (
        <ul className="space-y-2">
          {items.slice(0, limit).map((item) => {
            const c = choiceOf(item);
            const done = plan?.items[item.id];
            return (
              <li
                key={item.id}
                data-testid="workspace-row"
                data-capture-item
                data-capture-label={nameOf(item.id)}
                data-item={item.id}
                className={cx(
                  "rounded-xl border bg-bg/40 p-3 transition-colors duration-150",
                  c.value ? "border-line-strong" : "border-line",
                )}
              >
                <div className="flex items-start gap-2">
                  {item.warning && (
                    <TriangleAlert
                      strokeWidth={1.5}
                      className="mt-0.5 h-4 w-4 shrink-0 text-amber"
                      aria-label={item.warning}
                    />
                  )}
                  <p className="min-w-0 flex-1 text-[0.92rem] leading-snug font-semibold break-words text-ink">
                    {main ? <Cell column={main} value={item.values[main.key]} /> : item.id}
                  </p>
                  {done && <ItemBadge status={done.status} result={done.result} />}
                </div>
                {rest.length > 0 && (
                  <dl className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[0.78rem]">
                    {rest.map((col) => {
                      const v = item.values[col.key];
                      if (v === undefined || v === null || v === "") return null;
                      return (
                        <div key={col.key} className="flex min-w-0 gap-1">
                          <dt className="text-faint">{col.label}</dt>
                          <dd className="min-w-0 break-words text-muted">
                            <Cell column={col} value={v} />
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                )}
                {item.warning && <p className="mt-1 text-[0.76rem] text-amber">{item.warning}</p>}
                {choices.length > 0 && (
                  <div className="mt-2.5 flex gap-2" role="group" aria-label="Your choice">
                    {choices.map((ch) => {
                      const on = c.value === ch.value;
                      return (
                        <button
                          key={ch.value}
                          type="button"
                          aria-pressed={on}
                          title={on && c.suggested ? `Suggested by ${aiName}` : undefined}
                          onClick={() =>
                            choose({ [item.id]: on && !c.suggested ? null : ch.value })
                          }
                          className={cx(
                            "min-h-11 flex-1 rounded-lg border px-2 text-[0.84rem] font-semibold transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100",
                            toneClass(ch.tone, on, c.suggested),
                          )}
                        >
                          {ch.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {items.length > limit && (
        <Button className="w-full" onClick={() => setLimit((n) => n + CARD_PAGE)}>
          Show more ({items.length - limit} left)
        </Button>
      )}
    </div>
  );
}

/** The panel on a phone: what is decided so far, and one button that opens the whole list. */
function PhoneSummary({
  total,
  decided,
  choices,
  counts,
  hasChoices,
  onOpen,
}: {
  total: number;
  decided: number;
  choices: WorkspaceChoice[];
  counts: Record<string, number>;
  hasChoices: boolean;
  onOpen: () => void;
}) {
  return (
    <div className="space-y-3 px-4 pb-4" data-testid="workspace-phone-summary">
      {hasChoices && (
        <ul className="flex flex-wrap gap-2 text-[0.82rem]">
          <li className="rounded-full border border-line px-3 py-1 text-muted tabular-nums">
            Undecided {total - decided}
          </li>
          {choices.map((c) => (
            <li
              key={c.value}
              className={cx(
                "rounded-full border px-3 py-1 tabular-nums",
                toneClass(c.tone, (counts[c.value] ?? 0) > 0, false),
              )}
            >
              {c.label} {counts[c.value] ?? 0}
            </li>
          ))}
        </ul>
      )}
      <Button
        tone="primary"
        className="min-h-12 w-full text-[0.95rem]"
        onClick={onOpen}
        data-testid="workspace-open-list"
      >
        <List strokeWidth={1.5} className="h-4 w-4" />
        {hasChoices ? `View and decide the list (${total})` : `View the list (${total})`}
      </Button>
      {hasChoices && (
        <p className="text-[0.76rem] text-faint">
          Your choices save as you go. Sending them to Ember changes nothing yet: she makes a plan
          you approve first.
        </p>
      )}
    </div>
  );
}

/**
 * The list on a phone (12-30): full screen over everything, so the whole screen is the list. Done
 * (or Escape, or the back of the sheet) closes it; every choice is already saved as it is made, and
 * Submit waits on the panel underneath.
 */
function ListSheet({
  title,
  progress,
  onClose,
  children,
}: {
  title: string;
  progress: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    const html = document.documentElement;
    const was = html.style.overflow;
    html.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", key);
      html.style.overflow = was;
    };
  }, [onClose]);
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="workspace-sheet"
      // approval-card: solid under every theme (the Hearth theme's colours are see-through).
      className="approval-rise approval-card fixed inset-0 z-[70] flex flex-col"
    >
      <header className="flex items-center gap-3 border-b border-line px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[1.05rem] font-semibold text-ink">{title}</h3>
          <p className="text-[0.78rem] text-muted tabular-nums" aria-live="polite">
            {progress}
          </p>
        </div>
        <Button autoFocus tone="primary" className="min-h-11 px-5" onClick={onClose}>
          Done
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-3 pb-[env(safe-area-inset-bottom)]">
        {children}
      </div>
    </div>,
    document.body,
  );
}

function compare(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/** The exact confirmation the owner asked for before a temporary workspace is discarded. */
function ConfirmClose({
  onCancel,
  onConfirm,
  busy,
  error,
}: {
  onCancel: () => void;
  onConfirm: () => void;
  busy: boolean;
  error?: unknown;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      role="alertdialog"
      aria-labelledby="ws-close-title"
      aria-describedby="ws-close-body"
      onClose={onCancel}
      className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-2xl border border-gold/40 bg-panel p-6 text-ink backdrop:bg-black/70"
    >
      <h2 id="ws-close-title" className="font-display text-[1.35rem] leading-tight">
        Close temporary workspace?
      </h2>
      <div id="ws-close-body" className="mt-3 space-y-2 text-[0.88rem] text-muted">
        <p>
          This panel contains temporary working data. Closing it will discard the list and any
          unsaved selections.
        </p>
        <p>Are you sure you want to close it?</p>
        <p className="text-[0.8rem] text-faint">
          Your files and services are not touched, and an approved plan that is already running
          keeps running; its progress stays in History.
        </p>
      </div>
      {Boolean(error) && (
        <p role="alert" className="mt-3 text-[0.84rem] text-amber">
          Could not close it: {error instanceof Error ? error.message : String(error)}
        </p>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button autoFocus onClick={() => ref.current?.close()}>
          Cancel
        </Button>
        <Button tone="primary" disabled={busy} onClick={onConfirm}>
          {busy ? "Closing…" : "Close & Discard"}
        </Button>
      </div>
    </dialog>
  );
}

function HeaderButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted hover:text-gold"
    >
      {children}
    </button>
  );
}

export function WorkspacePanel({
  id,
  onClose,
  onMinimize,
}: {
  id: string;
  /** Takes the panel away (after a discard, or closing a saved one's view). */
  onClose: () => void;
  /** Hides the panel; it stays listed to reopen. */
  onMinimize: () => void;
}) {
  const aiName = useAiName();
  const chrome = usePanelChrome();
  const query = useWorkspace(id);
  const select = useSelectInWorkspace(id);
  const submit = useSubmitWorkspace(id);
  const setState = useWorkspaceState();
  const save = useSaveWorkspace(id);
  const saveNote = useSaveWorkspaceNote(id);
  const editFile = useEditWorkspace();
  const savedList = useSavedWorkspaces();
  const folders = [
    ...new Set((savedList.data ?? []).map((w) => w.folder).filter((f): f is string => Boolean(f))),
  ].sort();
  const [editing, setEditing] = useState(false);
  // The other Forge projects still waiting for you, one arrow away (this one included).
  const waiting = useForgeWaiting();
  const swap = useSwapWorkspace();
  const ring = waiting.some((w) => w.id === id)
    ? waiting
    : [...waiting, { id, title: "", conversationId: undefined } as (typeof waiting)[number]];
  const at = ring.findIndex((w) => w.id === id);
  const prev = ring.length > 1 ? ring[(at - 1 + ring.length) % ring.length] : undefined;
  const nextWs = ring.length > 1 ? ring[(at + 1) % ring.length] : undefined;
  const [notice, setNotice] = useState<string | undefined>();
  const discard = useDiscardWorkspace();
  const [pending, setPending] = useState<Record<string, string | null>>({});
  // Kept with the workspace group: leaving the page and coming back finds them as they were.
  const [search, setSearch] = usePanelView("search", "");
  const [filter, setFilter] = usePanelView<Filter>("filter", "all");
  const [sort, setSort] = usePanelView<Sort | undefined>("sort", undefined);
  const [confirming, setConfirming] = useState(false);
  // On a phone the list opens full screen over the panel (owner 12-30: "a view list button and
  // I get a pop up that I can view and edit in. Then I close it and on the main page is send").
  const [sheet, setSheet] = useState(false);
  const [saving, setSaving] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(480);
  const listRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const size = useMeasuredSize(sectionRef);
  const areaRef = useRef<HTMLDivElement>(null);
  // Where the list and the area around it were scrolled, kept with the workspace group.
  useScrollMemory(listRef, "list", query.isSuccess);
  useScrollMemory(areaRef, "area", query.isSuccess);
  // A phone scrolls the whole panel as one page (12-30): that scroll is kept too.
  useScrollMemory(sectionRef, "page", query.isSuccess);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingRef = useRef(pending);
  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setHeight(Math.round(e!.contentRect.height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [query.isSuccess]);

  const view = query.data;
  const spec = view?.spec;
  const choices = spec?.choices ?? [];

  const flush = async () => {
    clearTimeout(flushTimer.current);
    const changes = pendingRef.current;
    if (!Object.keys(changes).length) return;
    await select.mutateAsync(changes);
    // Only what was sent; anything chosen meanwhile waits for the next save.
    setPending((p) => {
      const next = { ...p };
      for (const [k, v] of Object.entries(changes)) if (next[k] === v) delete next[k];
      return next;
    });
  };
  useEffect(() => () => void flush().catch(() => undefined), []); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving or reloading the page right after a choice: it is still sent (the page may be gone
  // before the usual short delay is over). Saving a choice never submits anything.
  useEffect(() => {
    const onHide = () => {
      const changes = pendingRef.current;
      if (!Object.keys(changes).length) return;
      void fetch(`/api/workspaces/${encodeURIComponent(id)}/selections`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(changes),
        keepalive: true,
      }).catch(() => undefined);
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [id]);

  const choose = (changes: Record<string, string | null>) => {
    setPending((p) => ({ ...p, ...changes }));
    clearTimeout(flushTimer.current);
    flushTimer.current = setTimeout(() => void flush().catch(() => undefined), SAVE_DELAY);
  };

  const choiceOf = (item: WorkspaceItem): { value?: string; suggested: boolean } => {
    if (item.id in pending) return { value: pending[item.id] ?? undefined, suggested: false };
    const mine = view?.selections[item.id];
    if (mine) return { value: mine, suggested: false };
    const s = spec?.suggested?.[item.id];
    return { value: s, suggested: Boolean(s) };
  };

  const groupBand = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of spec?.items ?? []) if (i.group && !m.has(i.group)) m.set(i.group, m.size);
    return m;
  }, [spec]);

  const shown = useMemo(() => {
    if (!spec) return [];
    const q = search.trim().toLowerCase();
    let list = spec.items.filter((i) => {
      if (
        q &&
        !`${i.id} ${i.group ?? ""} ${Object.values(i.values).join(" ")}`.toLowerCase().includes(q)
      )
        return false;
      const c = choiceOf(i).value;
      if (filter === "undecided") return !c;
      if (filter === "warnings") return Boolean(i.warning);
      if (filter.startsWith("choice:")) return c === filter.slice(7);
      if (filter.startsWith("plan:"))
        return view?.plans?.[0]?.items[i.id]?.status === filter.slice(5);
      return true;
    });
    if (sort)
      list = [...list].sort((a, b) => sort.dir * compare(a.values[sort.key], b.values[sort.key]));
    return list;
    // choiceOf reads view and pending, both listed.
  }, [spec, view, pending, search, filter, sort]); // eslint-disable-line react-hooks/exhaustive-deps

  if (query.isError && !view) {
    return (
      <section className="flex h-full flex-col items-center justify-center gap-4 rounded-2xl border border-gold/20 bg-panel/95 p-6 text-center">
        <p className="text-[0.9rem] text-muted">
          {(query.error as Error).message || "This workspace could not be loaded."}
        </p>
        <Button onClick={onClose}>Close panel</Button>
      </section>
    );
  }
  if (!view || !spec) {
    return (
      // The same ref as the loaded panel: its size is measured from the first frame.
      <section
        ref={sectionRef}
        className="h-full animate-pulse rounded-2xl border border-gold/20 bg-panel/95"
      />
    );
  }

  const decided = spec.items.filter((i) => choiceOf(i).value).length;
  const total = spec.items.length;
  const counts: Record<string, number> = {};
  for (const i of spec.items) {
    const c = choiceOf(i).value;
    if (c) counts[c] = (counts[c] ?? 0) + 1;
  }
  // The pick layout: what counts is how many are selected, against the target.
  const pick = spec.layout?.kind === "pick" ? spec.layout : undefined;
  const picked = pick ? (counts[pick.choice] ?? 0) : 0;
  const start = Math.max(0, Math.floor(scrollTop / ROW) - OVERSCAN);
  const end = Math.min(shown.length, Math.ceil((scrollTop + height) / ROW) + OVERSCAN);
  // The newest plan made from this workspace: its result per item, as its own column.
  const plan = view.plans?.[0];
  const planned = plan ? Object.keys(plan.items).length > 0 : false;
  const template = [
    ...spec.columns.map((c) => (c.kind === "path" ? "minmax(11rem,2fr)" : "minmax(6.5rem,1fr)")),
    ...(planned ? ["5.5rem"] : []),
    ...(choices.length ? [`${choices.length * 5}rem`] : []),
  ].join(" ");
  const minWidth = `${spec.columns.reduce((n, c) => n + (c.kind === "path" ? 11 : 6.5), 0) + (planned ? 5.5 : 0) + choices.length * 5 + 1}rem`;
  // On a narrow panel the list scrolls sideways; your choice (and the plan's result) stay in view.
  const planRight = `${choices.length * 5 + 0.5}rem`;
  const firstText = spec.columns[0]?.key;
  const nameOf = (itemId: string) => {
    const it = spec.items.find((i) => i.id === itemId);
    const v = it && firstText ? it.values[firstText] : undefined;
    return v !== undefined && v !== null && v !== ""
      ? `${String(v)} (${itemId.split("/").pop()})`
      : itemId;
  };
  const temporary = view.kind === "temporary";
  // On a phone the lineup and pick boards scroll as one page with the header, so the work gets
  // the screen instead of a sliver under a pinned header (owner 12-28: "On the phone I can't see
  // the work"). The list layout keeps its own scroller (it only draws the rows in view).
  // 12-30 the list layout too (owner, on a phone: "I can't see shit"): a narrow panel shows each
  // item as a card in the page's own scroll, never a sideways table in a small box.
  const narrow = size === "mobile" || size === "compact";
  const flow = narrow;
  const submittedAt = view.submission?.at;
  const filters: { id: Filter; label: string }[] = [
    { id: "all", label: `All ${total}` },
    ...(choices.length
      ? [{ id: "undecided" as const, label: `Undecided ${total - decided}` }]
      : []),
    ...choices.map((c) => ({
      id: `choice:${c.value}` as Filter,
      label: `${c.label} ${counts[c.value] ?? 0}`,
    })),
    ...(plan && planned
      ? (Object.keys(ITEM_STATUS) as (keyof typeof ITEM_STATUS)[])
          .filter((k) => plan.counts[k])
          .map((k) => ({
            id: `plan:${k}` as Filter,
            label: `Plan: ${ITEM_STATUS[k].label} ${plan.counts[k]}`,
          }))
      : []),
    ...(spec.items.some((i) => i.warning)
      ? [
          {
            id: "warnings" as const,
            label: `Warnings ${spec.items.filter((i) => i.warning).length}`,
          },
        ]
      : []),
  ];

  // Search, filters and "all" buttons: above the list on a desk, inside the list sheet on a phone.
  const controls = (
    <div className="space-y-2 border-b border-line px-4 pb-3">
      <label className="flex min-h-10 items-center gap-2 rounded-lg border border-line-strong bg-bg px-3 focus-within:border-gold">
        <Search strokeWidth={1.5} className="h-4 w-4 shrink-0 text-faint" />
        <span className="sr-only">Search this workspace</span>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search"
          className="min-w-0 flex-1 bg-transparent text-[0.86rem] text-ink placeholder:text-faint focus:outline-none"
        />
      </label>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show">
        {filters.map((f) => (
          <button
            key={f.id}
            type="button"
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
            className={cx(
              "min-h-8 shrink-0 rounded-full border px-3 text-[0.76rem] tabular-nums",
              filter === f.id
                ? "border-gold/60 text-gold"
                : "border-line text-muted hover:text-ink",
            )}
          >
            {f.label}
          </button>
        ))}
      </div>
      {choices.length > 0 && (
        <BulkBar
          choices={choices}
          count={shown.length}
          whole={shown.length === total}
          onChoose={(v) => choose(Object.fromEntries(shown.map((i) => [i.id, v])))}
        />
      )}
    </div>
  );

  const minimize = () => {
    void flush().catch(() => undefined);
    setState.mutate({ id, state: "minimized" });
    onMinimize();
  };
  const doSubmit = async () => {
    await flush();
    await submit.mutateAsync();
  };

  return (
    <section
      ref={sectionRef}
      aria-label={`Workspace: ${spec.title}`}
      data-testid="workspace-panel"
      data-focused={chrome?.focused ? "true" : undefined}
      onMouseDownCapture={chrome?.onFocus}
      onFocusCapture={chrome?.onFocus}
      // Hearth's own look when branding is on, like every other panel.
      data-brand="hearth"
      data-painted="true"
      style={brandStyle(hearthPanelBrand(spec.title))}
      className={cx(
        "cc-slide-in relative isolate flex h-full min-h-0 flex-col rounded-2xl border bg-panel/95 cc-glow",
        flow && "overflow-y-auto overscroll-contain",
        chrome && !chrome.focused ? "border-gold/20" : "border-gold/35",
      )}
    >
      {/* Its frame art is drawn for a panel that holds still: scrolling, it would cross the rows. */}
      {!flow && <PanelDecoration brand={hearthPanelBrand(spec.title)} size={size} />}
      <header
        className={cx(
          // A narrow panel: the buttons wrap under the title instead of squeezing it (11-19).
          "flex flex-wrap items-start gap-x-3 gap-y-1",
          narrow || chrome?.compact ? "px-4 pt-3 pb-2" : "px-5 pt-4 pb-3",
        )}
      >
        <ToolImage id="forge" className={cx("mt-0.5", narrow ? "h-8 w-8" : "h-11 w-11")} />
        <div className={cx("min-w-0 flex-1", narrow ? "basis-0" : "basis-44")}>
          <h2
            className={cx(
              "truncate font-display leading-tight text-ink",
              narrow ? "text-[1.1rem]" : chrome?.compact ? "text-[1.3rem]" : "text-[1.5rem]",
            )}
          >
            {spec.title}
          </h2>
          <p className="mt-0.5 text-[0.78rem] text-muted" data-testid="workspace-kind">
            <span className="text-gold">The Forge</span>
            {temporary
              ? narrow
                ? " · in progress"
                : ` · in progress, from ${aiName} · not saved yet`
              : ` · saved in the Forge Library${view.folder ? ` · ${view.folder}` : ""}`}
          </p>
          {prev && nextWs && (
            <div
              className="mt-1 inline-flex items-center gap-1 rounded-full border border-gold/40 bg-gold/5 text-[0.76rem] text-muted"
              role="group"
              aria-label="Your open Forge projects"
              data-testid="forge-switch"
            >
              <button
                type="button"
                className="flex min-h-8 min-w-8 items-center justify-center rounded-full text-gold hover:bg-gold/15"
                aria-label={`Previous Forge project: ${prev.title}`}
                title={prev.title}
                onClick={() => swap(id, prev)}
                data-testid="forge-prev"
              >
                <ChevronLeft strokeWidth={1.75} className="h-4 w-4" />
              </button>
              <span className="tabular-nums">
                Project {at + 1} of {ring.length}
              </span>
              <button
                type="button"
                className="flex min-h-8 min-w-8 items-center justify-center rounded-full text-gold hover:bg-gold/15"
                aria-label={`Next Forge project: ${nextWs.title}`}
                title={nextWs.title}
                onClick={() => swap(id, nextWs)}
                data-testid="forge-next"
              >
                <ChevronRight strokeWidth={1.75} className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-start">
          {chrome?.controls}
          <CaptureButton target={sectionRef} context={{ panel: spec.title }} />
          <HeaderButton label="Save workspace" onClick={() => setSaving(true)}>
            <Save strokeWidth={1.5} className="h-[1.1rem] w-[1.1rem]" />
          </HeaderButton>
          {!temporary && (
            <HeaderButton label="Edit working file details" onClick={() => setEditing(true)}>
              <Pencil strokeWidth={1.5} className="h-[1.05rem] w-[1.05rem]" />
            </HeaderButton>
          )}
          <HeaderButton label="Minimize workspace" onClick={minimize}>
            <Minus strokeWidth={1.5} className="h-5 w-5" />
          </HeaderButton>
          <HeaderButton
            label={temporary ? "Close and discard workspace" : "Close workspace"}
            onClick={() => {
              if (temporary) setConfirming(true);
              else {
                // A saved sheet stays in the Forge Library; closing only closes its view.
                void flush().catch(() => undefined);
                setState.mutate({ id, state: "closed" });
                onClose();
              }
            }}
          >
            <X strokeWidth={1.5} className="h-5 w-5" />
          </HeaderButton>
        </div>
      </header>

      {notice && (
        <p
          className="mx-5 mb-2 rounded-lg border border-ok/40 bg-ok/10 px-3 py-2 text-[0.8rem] text-ok"
          role="status"
          data-testid="workspace-notice"
        >
          {notice}
        </p>
      )}
      {spec.description && (
        <p className="px-5 pb-2 text-[0.84rem] whitespace-pre-line text-muted">
          {spec.description}
        </p>
      )}

      {spec.layout?.kind === "auto-rows" ? (
        // Ember Automated Rows: the lineup editor, its content is the lineup draft.
        <div className={flow ? "shrink-0" : "min-h-0 flex-1"}>
          <AutoRowsBoard serviceId={spec.layout.serviceId} flow={flow} />
        </div>
      ) : (
        <>
          {/* Plan, filters, and list: on a short screen this area scrolls as a whole. */}
          <div
            ref={areaRef}
            className={cx("flex flex-col", flow ? "shrink-0" : "min-h-0 flex-1 overflow-y-auto")}
          >
            <PlanCard
              view={view}
              nameOf={nameOf}
              replacing={submit.isPending}
              onReplace={() => void doSubmit().catch(() => undefined)}
            />

            {spec.layout?.kind === "pick" ? (
              <PickBoard
                workspaceId={view.id}
                spec={spec}
                choiceOf={choiceOf}
                choose={choose}
                {...(plan ? { plan } : {})}
                narrow={size === "mobile" || size === "compact"}
              />
            ) : (
              <>
                {!narrow && controls}

                {narrow ? (
                  <>
                    <PhoneSummary
                      total={total}
                      decided={decided}
                      choices={choices}
                      counts={counts}
                      hasChoices={choices.length > 0}
                      onOpen={() => setSheet(true)}
                    />
                    {sheet && (
                      <ListSheet
                        title={spec.title}
                        progress={
                          choices.length ? `${decided} of ${total} decided` : `${total} items`
                        }
                        onClose={() => setSheet(false)}
                      >
                        {controls}
                        <CardList
                          items={shown}
                          columns={spec.columns}
                          choices={choices}
                          choiceOf={choiceOf}
                          choose={choose}
                          aiName={aiName}
                          nameOf={nameOf}
                          title={spec.title}
                          sort={sort}
                          setSort={setSort}
                          {...(plan && planned ? { plan } : {})}
                        />
                        {choices.length > 0 && shown.length > 0 && (
                          <div className="border-t border-line px-4 pt-3 pb-6">
                            <p className="mb-2 text-[0.8rem] text-muted">Looked them over?</p>
                            <BulkBar
                              choices={choices}
                              count={shown.length}
                              whole={shown.length === total}
                              onChoose={(v) =>
                                choose(Object.fromEntries(shown.map((i) => [i.id, v])))
                              }
                            />
                          </div>
                        )}
                      </ListSheet>
                    )}
                  </>
                ) : (
                  /* The list scrolls by itself; only the rows in view are drawn. */
                  <div
                    ref={listRef}
                    onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
                    // Solid behind the rows: the window may sit on a theme's moving art.
                    className="relative min-h-[13rem] flex-1 overflow-auto bg-panel/95"
                    data-testid="workspace-list"
                  >
                    <div
                      style={{ minWidth }}
                      role="table"
                      aria-label={spec.title}
                      aria-rowcount={shown.length + 1}
                    >
                      <div
                        role="row"
                        aria-rowindex={1}
                        className="sticky top-0 z-10 grid items-center gap-2 border-b border-line bg-panel px-4 text-[0.72rem] tracking-wide text-faint uppercase"
                        style={{ gridTemplateColumns: template, height: 34 }}
                      >
                        {spec.columns.map((c) => {
                          const on = sort?.key === c.key;
                          return (
                            <span
                              key={c.key}
                              role="columnheader"
                              aria-sort={
                                on ? (sort!.dir === 1 ? "ascending" : "descending") : "none"
                              }
                              className="min-w-0"
                            >
                              <button
                                type="button"
                                aria-label={`Sort by ${c.label}`}
                                onClick={() =>
                                  setSort(
                                    !on
                                      ? { key: c.key, dir: 1 }
                                      : sort!.dir === 1
                                        ? { key: c.key, dir: -1 }
                                        : undefined,
                                  )
                                }
                                className={cx(
                                  "flex w-full min-w-0 items-center gap-1 text-left hover:text-gold",
                                  on && "text-gold",
                                )}
                              >
                                <span className="truncate">{c.label}</span>
                                {on &&
                                  (sort!.dir === 1 ? (
                                    <ArrowUp strokeWidth={1.5} className="h-3 w-3 shrink-0" />
                                  ) : (
                                    <ArrowDown strokeWidth={1.5} className="h-3 w-3 shrink-0" />
                                  ))}
                              </button>
                            </span>
                          );
                        })}
                        {planned && (
                          <span
                            role="columnheader"
                            className={cx("flex items-center", STICKY)}
                            style={{ right: planRight }}
                          >
                            Plan
                          </span>
                        )}
                        {choices.length > 0 && (
                          <span
                            role="columnheader"
                            className={cx("flex items-center", STICKY)}
                            style={{ right: 0 }}
                          >
                            Your choice
                          </span>
                        )}
                      </div>
                      {shown.length === 0 ? (
                        <p className="px-4 py-8 text-center text-[0.86rem] text-faint">
                          Nothing matches.
                        </p>
                      ) : (
                        <div
                          role="rowgroup"
                          style={{ height: shown.length * ROW, position: "relative" }}
                        >
                          {shown.slice(start, end).map((item, n) => {
                            const c = choiceOf(item);
                            const band =
                              item.group !== undefined ? (groupBand.get(item.group) ?? 0) % 2 : 0;
                            return (
                              <div
                                key={item.id}
                                role="row"
                                aria-rowindex={start + n + 2}
                                data-testid="workspace-row"
                                data-capture-item
                                data-capture-label={nameOf(item.id)}
                                data-item={item.id}
                                className={cx(
                                  "absolute inset-x-0 grid items-center gap-2 border-b border-line/60 px-4 text-[0.84rem] text-ink",
                                  band ? "bg-raised/50" : "",
                                  "hover:bg-raised",
                                )}
                                style={{
                                  top: (start + n) * ROW,
                                  height: ROW,
                                  gridTemplateColumns: template,
                                }}
                                title={item.warning ? `${item.id}\n${item.warning}` : item.id}
                              >
                                {spec.columns.map((col, k) => (
                                  <span
                                    key={col.key}
                                    role="cell"
                                    className="flex min-w-0 items-center gap-1.5 truncate"
                                  >
                                    {k === 0 && item.warning && (
                                      <TriangleAlert
                                        strokeWidth={1.5}
                                        className="h-3.5 w-3.5 shrink-0 text-amber"
                                        aria-label={item.warning}
                                      />
                                    )}
                                    <span className="truncate">
                                      <Cell column={col} value={item.values[col.key]} />
                                    </span>
                                  </span>
                                ))}
                                {planned && (
                                  <span
                                    role="cell"
                                    className={cx("flex min-w-0 items-center", STICKY)}
                                    style={{ right: planRight }}
                                  >
                                    {plan!.items[item.id] ? (
                                      <ItemBadge
                                        status={plan!.items[item.id]!.status}
                                        result={plan!.items[item.id]!.result}
                                      />
                                    ) : (
                                      <span className="text-[0.7rem] text-faint">-</span>
                                    )}
                                  </span>
                                )}
                                {choices.length > 0 && (
                                  <span
                                    role="cell"
                                    className={cx("flex gap-1", STICKY)}
                                    style={{ right: 0 }}
                                    aria-label="Your choice"
                                  >
                                    {choices.map((ch) => {
                                      const on = c.value === ch.value;
                                      return (
                                        <button
                                          key={ch.value}
                                          type="button"
                                          aria-pressed={on}
                                          title={
                                            on && c.suggested ? `Suggested by ${aiName}` : undefined
                                          }
                                          onClick={() =>
                                            choose({
                                              [item.id]: on && !c.suggested ? null : ch.value,
                                            })
                                          }
                                          className={cx(
                                            "min-h-8 flex-1 rounded-md border px-1.5 text-[0.74rem] transition-colors",
                                            toneClass(ch.tone, on, c.suggested),
                                          )}
                                        >
                                          {ch.label}
                                        </button>
                                      );
                                    })}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}

      {choices.length > 0 && (
        <footer
          className={cx(
            "border-t border-line bg-panel/95 backdrop-blur-sm",
            // A phone gets one slim row (owner 12-30: "making the send button huge so it's
            // blocking off viewing"): count and bar on the left, a normal-sized Send on the right.
            narrow ? "flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2" : "px-4 py-3",
            // In a page that scrolls as one, Send stays on screen.
            flow && "sticky bottom-0 z-20",
          )}
        >
          <div
            className={cx(
              "flex items-center gap-3",
              narrow ? "min-w-0 flex-1 flex-col-reverse items-stretch gap-1" : "mb-2",
            )}
          >
            <div
              className={cx(
                "flex-1 overflow-hidden rounded-full bg-line",
                narrow ? "h-1" : "h-1.5",
              )}
              role="progressbar"
              aria-label="Decided"
              aria-valuemin={0}
              aria-valuemax={pick ? (pick.target ?? total) : total}
              aria-valuenow={pick ? picked : decided}
            >
              <div
                className="h-full rounded-full bg-gold"
                style={{
                  width: `${Math.min(100, pick ? (picked / ((pick.target ?? total) || 1)) * 100 : total ? (decided / total) * 100 : 0)}%`,
                }}
              />
            </div>
            <span
              className="shrink-0 text-[0.76rem] text-muted tabular-nums"
              data-testid="workspace-progress"
            >
              {pick
                ? `${picked}${pick.target ? ` of ${pick.target}` : ""} selected`
                : `${decided} of ${total} decided`}
            </span>
          </div>
          <div className={cx("flex flex-wrap items-center gap-3", narrow && "shrink-0")}>
            <Button
              tone="primary"
              className={narrow ? "min-h-10 px-4 text-[0.82rem]" : "ml-auto"}
              disabled={submit.isPending || decided === 0}
              onClick={() => void doSubmit().catch(() => undefined)}
            >
              {submit.isPending
                ? "Sending..."
                : (spec.submitLabel ??
                  (pick ? `Send my selection to ${aiName}` : "Submit decisions"))}
            </Button>
          </div>
          <p
            className={cx(
              "text-[0.74rem] text-faint",
              narrow ? "sr-only" : "mt-2",
              narrow && (submit.isError || select.isError) && "not-sr-only basis-full text-bad",
            )}
            role="status"
          >
            {submit.isError
              ? (submit.error as Error).message
              : select.isError
                ? `Your last choices were not saved: ${(select.error as Error).message}`
                : submittedAt
                  ? `Sent ${new Date(submittedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. Ember continues from your exact choices; nothing is deleted or changed until you approve a plan.`
                  : `Submitting sends your choices to ${aiName}. It is not approval: changes still need your approval in a plan.`}
          </p>
        </footer>
      )}

      {confirming && (
        <ConfirmClose
          busy={discard.isPending}
          error={discard.error}
          onCancel={() => {
            discard.reset();
            setConfirming(false);
          }}
          onConfirm={() =>
            discard.mutate(id, {
              onSuccess: () => {
                setConfirming(false);
                onClose();
              },
            })
          }
        />
      )}
      {saving && (
        <SaveDialog
          title={spec.title}
          canFile={temporary}
          folders={folders}
          busy={save.isPending || saveNote.isPending}
          error={((save.error ?? saveNote.error) as Error | null)?.message}
          onCancel={() => setSaving(false)}
          onSave={async (target, input) => {
            // Choices still waiting to be saved go first, so what is saved includes them.
            await flush().catch(() => undefined);
            const done = (message: string) => () => {
              setSaving(false);
              setNotice(message);
            };
            if (target === "file")
              save.mutate(input, {
                onSuccess: done("Saved in the Forge Library. Reopen it any time from the Forge."),
              });
            else
              saveNote.mutate(input.title, {
                onSuccess: done("Saved as a note in Memory. This workspace is unchanged."),
              });
          }}
        />
      )}
      {editing && (
        <EditDialog
          title={spec.title}
          description={spec.description}
          folder={view.folder}
          folders={folders}
          busy={editFile.isPending}
          error={(editFile.error as Error | null)?.message}
          onCancel={() => setEditing(false)}
          onSave={(patch) =>
            editFile.mutate({ id, ...patch }, { onSuccess: () => setEditing(false) })
          }
        />
      )}
    </section>
  );
}
