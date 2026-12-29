import { useEffect, useRef, useState } from "react";
import { STALE_SHOWS, type StaleSettings } from "@dragon-control/core";
import { useStaleKeep, useStaleLook, useStaleSettings, useStaleShows } from "../../data/staleShows";
import { agoWords, bytes } from "../../lib/format";
import { Button, cx } from "../ui";
import { useOpenWorkspace } from "../workspace/dock";

/**
 * Season following, part 3, inside the Season followers card: shows nobody is watching. What
 * Hearth found at its last look, Look now (which opens the list in the Forge), the days that
 * decide what is stale, the free space that opens a review, and the Kept list with its undo.
 * Nothing is removed from here: that is the one plan the owner approves on the Forge sheet.
 *
 * Motion: the button says what it is doing in words, the count waiting pops in when it changes,
 * a saved setting answers in words, and a kept show leaves the list when it is undone.
 */

const DAYS = [30, 45, 60, 90, 120, 180, 365];
const GRACE = [7, 14, 30, 60, 90, 180];
const LOW = [0, 5, 10, 15, 20, 25, 30];

const SELECT = "min-h-10 rounded-lg border border-line-strong bg-raised px-2 text-ink";
const LINK =
  "min-h-10 text-[0.82rem] font-medium text-muted underline-offset-4 hover:text-gold hover:underline focus-visible:text-gold focus-visible:underline";

export function StaleShowsSection() {
  const view = useStaleShows();
  const look = useStaleLook();
  const save = useStaleSettings();
  const keep = useStaleKeep();
  const open = useOpenWorkspace();
  const [phase, setPhase] = useState<"idle" | "looking" | "looked" | "failed">("idle");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [keptOpen, setKeptOpen] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad?: boolean }>();
  const back = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(back.current), []);

  const v = view.data;
  if (!v) return null;
  const s = v.settings;

  const run = () => {
    if (phase === "looking") return;
    clearTimeout(back.current);
    setPhase("looking");
    look.mutate(undefined, {
      onSuccess: (out) => {
        setPhase("looked");
        // The list is in the Forge: it opens there, ready to go through.
        if (out.workspaceId) open({ id: out.workspaceId });
      },
      onError: () => setPhase("failed"),
      onSettled: () => (back.current = setTimeout(() => setPhase("idle"), 2400)),
    });
  };
  const set = (patch: Partial<StaleSettings>) =>
    save.mutate(patch, {
      onSuccess: () => setSaid({ text: "Saved. It counts from the next look." }),
      onError: (e) => setSaid({ text: (e as Error).message, bad: true }),
    });
  const options = (list: number[], now: number) =>
    [...new Set([...list, now])].sort((a, b) => a - b);

  return (
    <div className="mt-4 border-t border-line/60 pt-4" data-testid="stale-shows">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <h4 className="min-w-0 flex-1 basis-40 pt-2 text-[0.88rem] font-semibold text-ink">
          Shows nobody is watching
          {v.sheet && (
            <span
              // Number pop-in: how many wait on the sheet rises in when it changes.
              key={v.sheet.shows}
              className="ar-pop ml-2 rounded-full border border-gold/50 px-2 py-0.5 text-[0.72rem] font-medium text-gold"
              data-testid="stale-waiting"
            >
              {v.sheet.shows} to go through
            </span>
          )}
        </h4>
        <div className="ml-auto flex flex-wrap gap-2">
          {v.sheet && (
            <Button
              tone="primary"
              className="min-h-10 px-4"
              onClick={() => open({ id: v.sheet!.workspaceId })}
              data-testid="stale-open"
            >
              Open the list
            </Button>
          )}
          <Button
            tone="outline"
            className="min-h-10 px-4"
            onClick={run}
            aria-disabled={phase === "looking"}
            disabled={!v.sonarr}
            data-testid="stale-look"
          >
            {/* Text state swap: the label says what is happening, and is read out. */}
            <span aria-live="polite">
              <span key={phase} className="tr-swap">
                {phase === "looking" ? (
                  <span className="ar-shimmer-text">Looking…</span>
                ) : phase === "looked" ? (
                  "Looked"
                ) : phase === "failed" ? (
                  "Could not look"
                ) : (
                  "Look now"
                )}
              </span>
            </span>
          </Button>
        </div>
        <p className="w-full text-[0.82rem] text-muted">
          Once a week, and when a drive runs low, Hearth looks for shows somebody asked for that
          nobody started, and shows everyone stopped watching. It lays them out in the Forge for you
          to go through. Nothing is removed until you approve the plan there.
          {!v.sonarr && " No Sonarr is linked, so there is nothing to look at yet."}
        </p>
      </div>

      {(v.lastResult || look.isError) && (
        <p
          className={cx("mt-2 text-[0.82rem]", look.isError ? "text-bad" : "text-ink")}
          role="status"
          data-testid="stale-result"
        >
          <span key={v.lastResult} className="tr-swap">
            {look.isError ? (look.error as Error).message : v.lastResult}
          </span>
          {v.lastLookAt && !look.isError && (
            <span className="text-faint"> Looked {agoWords(v.lastLookAt)}.</span>
          )}
        </p>
      )}
      {v.sheet && (
        <p className="mt-1 text-[0.8rem] text-muted" data-testid="stale-sheet-line">
          As ticked now, about {bytes(v.sheet.bytes)} comes back.
        </p>
      )}
      {v.low.map((d) => (
        <p key={d.mount} className="mt-1 text-[0.8rem] text-amber" role="status">
          {d.label} is down to {d.freePercent}% free.
        </p>
      ))}

      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
        <button
          type="button"
          className={LINK}
          onClick={() => setSettingsOpen((x) => !x)}
          aria-expanded={settingsOpen}
          data-testid="stale-settings-toggle"
        >
          {settingsOpen ? "Hide what counts as stale" : "What counts as stale"}
        </button>
        {v.kept.length > 0 && (
          <button
            type="button"
            className={LINK}
            onClick={() => setKeptOpen((x) => !x)}
            aria-expanded={keptOpen}
            data-testid="stale-kept-toggle"
          >
            {keptOpen ? "Hide kept shows" : `Kept shows (${v.kept.length})`}
          </button>
        )}
      </div>

      {settingsOpen && (
        <div
          className="sf-in mt-1 space-y-2 text-[0.82rem] text-muted"
          data-testid="stale-settings"
        >
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="stale-never">Asked for, and nobody started it after</label>
            <select
              id="stale-never"
              className={SELECT}
              value={s.neverStartedDays}
              onChange={(e) => set({ neverStartedDays: Number(e.target.value) })}
              data-testid="stale-never-days"
            >
              {options(DAYS, s.neverStartedDays).map((n) => (
                <option key={n} value={n}>
                  {n} days
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="stale-dropped">Started, and nobody has watched it for</label>
            <select
              id="stale-dropped"
              className={SELECT}
              value={s.droppedDays}
              onChange={(e) => set({ droppedDays: Number(e.target.value) })}
              data-testid="stale-dropped-days"
            >
              {options(DAYS, s.droppedDays).map((n) => (
                <option key={n} value={n}>
                  {n} days
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="stale-grace">Leave a show alone for its first</label>
            <select
              id="stale-grace"
              className={SELECT}
              value={s.graceDays}
              onChange={(e) => set({ graceDays: Number(e.target.value) })}
              data-testid="stale-grace-days"
            >
              {options(GRACE, s.graceDays).map((n) => (
                <option key={n} value={n}>
                  {n} days
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="stale-low">Also look when a drive has less than</label>
            <select
              id="stale-low"
              className={SELECT}
              value={s.lowSpacePercent}
              onChange={(e) => set({ lowSpacePercent: Number(e.target.value) })}
              data-testid="stale-low-space"
            >
              {options(LOW, s.lowSpacePercent).map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? "Never for low space" : `${n}% free`}
                </option>
              ))}
            </select>
          </div>
          <p className="text-[0.76rem] text-faint">
            Never stale: a show anyone is watching, one somebody finished the latest season of, one
            with a new season waiting for your OK, anything downloading, and any show you kept.
            Hearth looks every {STALE_SHOWS.everyDays} days.
          </p>
          <p aria-live="polite" className={cx("min-h-5", said?.bad && "text-bad")}>
            {said && (
              <span key={said.text} className={cx("tr-swap", said.bad && "ar-shake")}>
                {said.text}
              </span>
            )}
          </p>
        </div>
      )}

      {keptOpen && v.kept.length > 0 && (
        <ul className="divide-y divide-line/60" data-testid="stale-kept">
          {v.kept.map((k, i) => (
            <li
              key={k.showKey}
              className="sf-in flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
              style={{ animationDelay: `${Math.min(i, 8) * 30}ms` }}
              data-testid="stale-kept-show"
              data-show={k.showKey}
            >
              <p className="min-w-0 flex-1 basis-40 truncate text-[0.86rem] text-ink">
                {k.title}
                {k.year ? <span className="text-faint"> ({k.year})</span> : null}
                <span className="text-faint"> · kept {agoWords(k.at)}</span>
              </p>
              <Button
                tone="outline"
                className="min-h-10 px-3"
                disabled={keep.isPending}
                onClick={() => keep.mutate({ showKey: k.showKey, keep: false })}
                aria-label={`Suggest ${k.title} again`}
              >
                Suggest again
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
