import { useState } from "react";
import {
  STALE_ACTION_WORDS,
  STALE_REASON_WORDS,
  staleActionDetail,
  staleReclaim,
  type StaleApproveResult,
  type StaleChoice,
  type StaleReason,
  type WorkspaceItem,
  type WorkspaceView,
} from "@dragon-control/core";
import { useStaleApprove, useStaleChoose } from "../../data/staleShows";
import { bytes } from "../../lib/format";
import { JobCard } from "../cave/Progress";
import { Poster } from "../dashboards/radarr/common";
import { Button, cx } from "../ui";
import { ItemBadge } from "./plan";

/**
 * The Forge sheet of shows nobody is watching (season following, part 3). One row per show: its
 * poster, who asked for it, when it was added, when it was last watched and by how many accounts
 * (counts, never names), and what removing it gets back. Ticked means it goes; untick to keep
 * (remembered at once). The total at the top follows the choices, and Review the plan makes the
 * ONE plan the owner approves. Nothing is removed before that.
 *
 * Motion: the tick draws itself, the total pops when it changes, the button says what it is
 * doing in words, rows rise in, and a refusal shakes once beside its message.
 */

const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const day = (iso: string | undefined) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : undefined;

/** A row's facts, read from the sheet's item. */
function showOf(item: WorkspaceItem) {
  const v = item.values;
  const unreached = (text(v.unreached) ?? "").split(",").filter(Boolean).map(Number);
  return {
    id: item.id,
    title: text(v.title) ?? "A show",
    year: count(v.year) || undefined,
    requester: text(v.requester),
    added: day(text(v.added)),
    lastWatched: day(text(v.lastWatched)),
    accounts: count(v.accounts),
    episodes: count(v.episodes),
    bytes: count(v.bytes),
    unreachedBytes: count(v.unreachedBytes),
    unreached,
    reason: (text(v.reason) ?? "never-started") as StaleReason,
    showKey: text(v.showKey) ?? item.id,
    sonarr: text(v.sonarr) ?? "",
    sonarrName: text(v.sonarrName) ?? "Sonarr",
    poster: text(v.poster),
  };
}
type Show = ReturnType<typeof showOf>;

/** "Last watched Aug 31, 2026 by 1 account, 3 episodes watched", or "Nobody has started it". */
function watchedWords(s: Show) {
  if (!s.accounts) return "Nobody has started it";
  const who = `${s.accounts} account${s.accounts === 1 ? "" : "s"}`;
  const eps = `${s.episodes} episode${s.episodes === 1 ? "" : "s"} watched`;
  return `Last watched ${s.lastWatched ?? "a while ago"} by ${who}, ${eps}`;
}

export function StaleShowsBoard({ view, flow }: { view: WorkspaceView; flow?: boolean }) {
  const choose = useStaleChoose(view.id);
  const approve = useStaleApprove(view.id);
  const [made, setMade] = useState<StaleApproveResult>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();

  const shows = view.spec.items.map(showOf);
  const choiceOf = (s: Show): StaleChoice =>
    ((view.selections[s.id] ?? view.spec.suggested?.[s.id]) as StaleChoice | undefined) ?? "whole";
  // The plan made from this sheet: the one just made, else the newest still waiting or running.
  const plan = view.plans?.[0];
  /** Already removed by the plan: no longer something to choose. */
  const gone = (s: Show) => plan?.items[s.id]?.status === "done";
  const going = shows.filter((s) => choiceOf(s) !== "keep" && !gone(s));
  const total = going.reduce((n, s) => n + staleReclaim(choiceOf(s), s), 0);
  const live = plan && ["awaiting-approval", "running"].includes(plan.status) ? plan : undefined;
  const jobId = made?.jobId ?? live?.jobId;
  const several = new Set(shows.map((s) => s.sonarr)).size > 1;

  const pick = (s: Show, choice: StaleChoice) => {
    setError(undefined);
    setBusy(s.id);
    choose.mutate(
      { itemId: s.id, choice },
      {
        onError: (e) => setError((e as Error).message),
        onSettled: () => setBusy(undefined),
      },
    );
  };
  const review = () => {
    setError(undefined);
    approve.mutate(undefined, {
      onSuccess: (out) => setMade(out),
      onError: (e) => setError((e as Error).message),
    });
  };

  if (!shows.length)
    return (
      <p className="p-4 text-[0.9rem] text-muted" data-testid="stale-empty">
        Nothing here any more: every show is being watched, was added lately, or is one you kept.
      </p>
    );

  return (
    <div
      className={cx("flex flex-col", !flow && "h-full min-h-0")}
      data-testid="stale-board"
      data-flow={flow ? "true" : undefined}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line px-4 py-3">
        <p className="text-[0.85rem] text-muted" aria-live="polite">
          You get back{" "}
          <span
            // Number pop-in: the total follows every tick and every change of what goes.
            key={total}
            className="ar-pop font-display text-[1.35rem] text-ink tabular"
            data-testid="stale-total"
          >
            {bytes(total)}
          </span>
        </p>
        <p className="ml-auto text-[0.8rem] text-faint tabular" data-testid="stale-count">
          {going.length} of {shows.filter((s) => !gone(s)).length} ticked to go
          {plan?.freedBytes && !live ? (
            <span className="text-live" data-testid="stale-freed">
              {" "}
              · {bytes(plan.freedBytes)} freed so far
            </span>
          ) : null}
        </p>
      </div>

      <ol
        className={cx(
          "divide-y divide-line/60 px-4",
          !flow && "min-h-[7rem] flex-1 overflow-y-auto",
        )}
        aria-label="Shows nobody is watching"
      >
        {shows.map((s, i) => {
          const choice = choiceOf(s);
          const kept = choice === "keep";
          const result = plan?.items[s.id];
          const done = gone(s);
          return (
            <li
              key={s.id}
              className={cx("sf-in flex gap-3 py-3", (kept || done) && "opacity-70")}
              style={{ animationDelay: `${Math.min(i, 10) * 30}ms` }}
              data-testid="stale-show"
              data-show={s.showKey}
              data-sonarr={s.sonarr}
              data-choice={choice}
            >
              <button
                type="button"
                role="checkbox"
                aria-checked={!kept}
                aria-label={`Remove ${s.title}`}
                title={kept ? "Kept. Tick to let it go" : "Untick to keep it"}
                disabled={busy === s.id || done}
                onClick={() =>
                  pick(
                    s,
                    kept
                      ? ((view.spec.suggested?.[s.id] as StaleChoice | undefined) ?? "whole")
                      : "keep",
                  )
                }
                className="todo-check flex h-10 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg disabled:cursor-default"
                data-testid="stale-tick"
              >
                <span className="todo-check-box flex h-[1.15rem] w-[1.15rem] items-center justify-center rounded-[6px] border">
                  <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true">
                    <path
                      d="M3.5 8.6l3 3 6-6.6"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
              </button>
              <Poster
                serviceId={s.sonarr}
                poster={s.poster}
                title={s.title}
                className="h-[5.25rem] w-14"
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <p className="min-w-0 text-[0.95rem] text-ink">
                    <span className="font-semibold">{s.title}</span>
                    {s.year ? <span className="text-faint"> ({s.year})</span> : null}
                  </p>
                  <span className="rounded-full border border-line-strong px-2 py-0.5 text-[0.7rem] text-muted">
                    {STALE_REASON_WORDS[s.reason]}
                  </span>
                  <span className="ml-auto text-[0.9rem] text-ink tabular" data-testid="stale-size">
                    {kept ? (
                      <span key="kept" className="tr-swap text-live">
                        Kept
                      </span>
                    ) : (
                      <span key={choice} className="tr-swap">
                        {bytes(staleReclaim(choice, s))}
                      </span>
                    )}
                  </span>
                </div>
                <p className="mt-0.5 text-[0.8rem] text-muted">
                  {s.requester ? `Requested by ${s.requester}` : "Nobody asked for it"}
                  {s.added ? ` · Added ${s.added}` : ""}
                  {several ? ` · ${s.sonarrName}` : ""}
                </p>
                <p className="text-[0.8rem] text-muted" data-testid="stale-watched">
                  {watchedWords(s)}
                </p>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <label className="sr-only" htmlFor={`stale-action-${i}`}>
                    What goes for {s.title}
                  </label>
                  <select
                    id={`stale-action-${i}`}
                    className="min-h-10 max-w-full rounded-lg border border-line-strong bg-raised px-2 text-[0.84rem] text-ink disabled:opacity-60"
                    value={kept ? "" : choice}
                    disabled={kept || done || busy === s.id}
                    onChange={(e) => pick(s, e.target.value as StaleChoice)}
                    data-testid="stale-action"
                  >
                    {kept && <option value="">Kept</option>}
                    <option value="whole">{STALE_ACTION_WORDS.whole}</option>
                    {s.unreached.length > 0 && (
                      <option value="seasons">{STALE_ACTION_WORDS.seasons}</option>
                    )}
                    <option value="files">{STALE_ACTION_WORDS.files}</option>
                  </select>
                  {result && <ItemBadge status={result.status} result={result.result} />}
                </div>
                <p className="mt-1 text-[0.76rem] text-faint" data-testid="stale-detail">
                  {result?.result ?? staleActionDetail(choice, s.unreached)}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
      {flow && !jobId && (
        // On a phone this is said once, after the list, so the pinned bar is only the button.
        <p className="px-4 pb-3 text-[0.74rem] text-faint">
          Review the plan makes one plan for you to approve. Each show is checked again just before
          it goes: one that was watched since, or is downloading, is skipped.
        </p>
      )}

      <div
        className={cx(
          "space-y-2 border-t border-line px-4 py-3",
          // Beside the list, the plan's card never takes the whole sheet: the rows stay in view.
          !flow && "max-h-[60%] shrink-0 overflow-y-auto",
          // Pinned to the bottom of the phone screen while the list scrolls under it; not once
          // the plan's card shows, which is what is read next.
          flow && !jobId && "sticky bottom-0 z-10 bg-panel/95 backdrop-blur-md",
        )}
        data-testid="stale-footer"
      >
        {made && made.left.length > 0 && (
          <ul
            className="space-y-0.5 text-[0.78rem] text-amber"
            aria-label="Left out of the plan"
            data-testid="stale-left"
          >
            {made.left.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
        {made && made.summary.length > 0 && (
          <ul
            className="space-y-0.5 text-[0.78rem] text-muted"
            aria-label="What approving does"
            data-testid="stale-summary"
          >
            {made.summary.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
        {error && (
          <p role="alert" className="ar-shake text-[0.82rem] text-bad" data-testid="stale-error">
            {error}
          </p>
        )}
        {jobId ? (
          <JobCard id={jobId} />
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <p
              className={cx("min-w-0 flex-1 basis-56 text-[0.74rem] text-faint", flow && "hidden")}
            >
              This makes one plan for you to approve. Each show is checked again just before it
              goes: one that was watched since, or is downloading, is skipped.
            </p>
            <Button
              tone="primary"
              className="ml-auto min-h-10"
              disabled={approve.isPending || going.length === 0}
              onClick={review}
              data-testid="stale-approve"
            >
              {/* Text state swap: the label says what is happening, and is read out. */}
              <span aria-live="polite">
                <span
                  key={approve.isPending ? "busy" : going.length ? "go" : "none"}
                  className="tr-swap"
                >
                  {approve.isPending ? (
                    <span className="ar-shimmer-text">Checking each show…</span>
                  ) : going.length ? (
                    "Review the plan"
                  ) : (
                    "Everything is kept"
                  )}
                </span>
              </span>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
