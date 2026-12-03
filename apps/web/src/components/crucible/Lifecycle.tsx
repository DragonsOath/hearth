import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_LIFECYCLE,
  QUALITY_WORDS,
  type CrucibleRow,
  type CrucibleStep,
  type LifecycleReport,
  type LifecycleSettings,
  type ShrinkItem,
} from "@dragon-control/core";
import { Button } from "../ui";
import { api } from "../../data/api";
import { ago } from "../../lib/format";

/**
 * Watch-based quality (owner, 12-02): one lifecycle per movie rule. Unwatched, a movie aims for
 * the rule's first step; once watched, it keeps a lower step of the same rule. The rule's own
 * steps and sizes are used, so there's nothing new to size.
 */

const stepWords = (s: CrucibleStep) =>
  `${QUALITY_WORDS[s.quality]}${s.maxGB === null ? "" : ` up to ${s.maxGB} GB`}`;
const days = (n: number) => (n === 0 ? "no" : `${n} day${n === 1 ? "" : "s"}`);
const select = "min-h-9 rounded-md border border-line bg-bg px-1 text-[0.78rem] text-ink";

/** The switch and its few settings, under a movie rule (Everyday and Expert alike). */
export function LifecycleControls({
  row,
  onChange,
}: {
  row: CrucibleRow;
  onChange: (r: CrucibleRow) => void;
}) {
  const l = row.lifecycle;
  const top = row.ladder[0];
  if (!top) return null;
  if (row.ladder.length < 2)
    return (
      <p className="mt-1 text-[0.76rem] text-faint" data-testid="crucible-lifecycle-needs-step">
        Add a second quality to keep watched movies smaller (watch-based quality).
      </p>
    );
  const kept = row.ladder[Math.min(l?.watchedStep ?? 1, row.ladder.length - 1)]!;
  const set = (patch: Partial<typeof DEFAULT_LIFECYCLE>) =>
    onChange({ ...row, upgrade: true, lifecycle: { ...DEFAULT_LIFECYCLE, ...l, ...patch } });
  return (
    <div className="mt-2 rounded-lg border border-line/70 p-2" data-testid="crucible-lifecycle">
      <label className="flex min-h-9 items-start gap-2 text-[0.82rem] text-ink">
        <input
          type="checkbox"
          className="mt-1"
          checked={Boolean(l)}
          onChange={(e) =>
            e.target.checked ? set({}) : onChange({ ...row, lifecycle: undefined })
          }
          data-testid="crucible-lifecycle-on"
        />
        <span>
          Watch-based quality: {stepWords(top)} until it's watched, then {stepWords(kept)}
          <span className="block text-[0.76rem] text-muted">
            You keep the movie either way; only its size changes once someone has watched it.
          </span>
        </span>
      </label>
      {l && (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.78rem] text-muted">
          <label className="flex items-center gap-1">
            Not {QUALITY_WORDS[top.quality]} yet: search again after
            <select
              className={select}
              value={l.lookAfterDays}
              onChange={(e) => set({ lookAfterDays: Number(e.target.value) })}
              aria-label="Days before searching for the first quality again"
            >
              {[0, 14, 30, 60].map((d) => (
                <option key={d} value={d}>
                  {d === 0 ? "never (Radarr's own)" : days(d)}
                </option>
              ))}
            </select>
          </label>
          {row.ladder.length > 2 && (
            <label className="flex items-center gap-1">
              Watched keeps
              <select
                className={select}
                value={l.watchedStep}
                onChange={(e) => set({ watchedStep: Number(e.target.value) })}
                aria-label="What a watched movie keeps"
              >
                {row.ladder.slice(1).map((s, i) => (
                  <option key={s.quality} value={i + 1}>
                    {stepWords(s)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="flex items-center gap-1">
            Shrink
            <select
              className={select}
              value={l.shrinkAfterDays}
              onChange={(e) => set({ shrinkAfterDays: Number(e.target.value) })}
              aria-label="Days after watching before it shrinks"
              data-testid="crucible-lifecycle-after"
            >
              {[0, 7, 14, 30, 60, 90].map((d) => (
                <option key={d} value={d}>
                  {d === 0 ? "straight away" : `${days(d)}`}
                </option>
              ))}
            </select>
            after it's watched,
          </label>
          <label className="flex items-center gap-1">
            with
            <select
              className={select}
              value={l.noticeDays}
              onChange={(e) => set({ noticeDays: Number(e.target.value) })}
              aria-label="Days of notice before it shrinks"
            >
              {[0, 3, 7, 14].map((d) => (
                <option key={d} value={d}>
                  {days(d)}
                </option>
              ))}
            </select>
            notice
          </label>
        </div>
      )}
    </div>
  );
}

const KEY = ["crucible-lifecycle"];
type Movie = { serviceId: string; movieId: number; title?: string };

/** What watch-based quality is doing: shrinks on notice (Protect, Shrink now), Protected, recent. */
export function Lifecycle({ serviceId, active }: { serviceId: string; active: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => api<LifecycleReport>("GET", "/api/crucible/lifecycle"),
    staleTime: 60_000,
  });
  const act = useMutation({
    mutationFn: ({ what, ...b }: Movie & { what: "protect" | "unprotect" | "shrink-now" }) =>
      api<LifecycleReport>("POST", `/api/crucible/lifecycle/${what}`, b),
    onSuccess: (d) => qc.setQueryData(KEY, d),
  });
  const check = useMutation({
    mutationFn: () => api<LifecycleReport>("POST", "/api/crucible/lifecycle/check"),
    onSuccess: (d) => qc.setQueryData(KEY, d),
  });
  const notify = useMutation({
    mutationFn: (s: Partial<LifecycleSettings>) =>
      api<{ settings: LifecycleSettings }>("PUT", "/api/crucible/lifecycle/settings", s),
    onSuccess: (d) =>
      qc.setQueryData<LifecycleReport>(KEY, (old) =>
        old ? { ...old, settings: d.settings } : old,
      ),
  });
  const r = q.data;
  if (!r) return null;
  const shrinks = r.shrinks.filter((s) => s.serviceId === serviceId);
  const prot = r.protected.filter((p) => p.serviceId === serviceId);
  const events = r.events.filter((e) => e.serviceId === serviceId);
  if (!active && !r.active.includes(serviceId) && !shrinks.length && !prot.length && !events.length)
    return null;
  return (
    <section className="space-y-3" data-testid="crucible-lifecycle-report">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[1rem] text-ink">Watch-based quality</h3>
        <span className="text-[0.78rem] text-faint">
          {r.checkedAt ? `Checked ${ago(r.checkedAt)}` : "Not checked yet"}
        </span>
      </div>
      <p className="text-[0.84rem] text-muted">
        Unwatched movies aim for the quality they were wanted in; once someone has watched one, it
        keeps a smaller copy. {r.source ? `What's been watched comes from ${r.source}; ` : ""}
        Hearth keeps only when, never who.
      </p>
      {r.problem && (
        <p
          role="status"
          className="text-[0.82rem] text-warn"
          data-testid="crucible-lifecycle-problem"
        >
          {r.problem}
        </p>
      )}
      {r.recycleBin[serviceId] === false && (
        <p className="rounded-lg border border-line p-2 text-[0.8rem] text-muted">
          Radarr has no recycle bin set, so a replaced copy is deleted, not kept for a while. Set
          one in Radarr (Settings, Media Management) to be able to bring one back.
        </p>
      )}
      {shrinks.length > 0 && (
        <ul className="space-y-2">
          {shrinks.map((s) => (
            <Shrink
              key={s.movieId}
              s={s}
              busy={act.isPending}
              onProtect={() =>
                act.mutate({ what: "protect", serviceId, movieId: s.movieId, title: s.title })
              }
              onNow={() => act.mutate({ what: "shrink-now", serviceId, movieId: s.movieId })}
            />
          ))}
        </ul>
      )}
      {prot.length > 0 && (
        <div data-testid="crucible-protected">
          <h4 className="text-[0.86rem] text-ink">Protected (never shrunk)</h4>
          <ul className="mt-1 flex flex-wrap gap-2">
            {prot.map((p) => (
              <li
                key={p.movieId}
                className="flex items-center gap-1 rounded-full border border-line px-3 py-1 text-[0.8rem] text-muted"
              >
                {p.title}
                <button
                  type="button"
                  className="min-h-9 px-1 text-faint hover:text-gold"
                  aria-label={`Stop protecting ${p.title}`}
                  onClick={() => act.mutate({ what: "unprotect", serviceId, movieId: p.movieId })}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-[0.78rem] text-faint">
        You can also protect a movie by giving it the tag "hearth-protect" in Radarr.
      </p>
      {events.length > 0 && (
        <ul className="space-y-1 text-[0.82rem] text-muted" data-testid="crucible-lifecycle-events">
          {events.slice(0, 6).map((e) => (
            <li key={`${e.movieId}:${e.at}`}>
              {e.sentence} <span className="text-faint">{ago(e.at)}</span>
            </li>
          ))}
        </ul>
      )}
      <label className="flex items-center gap-2 text-[0.84rem] text-muted">
        <input
          type="checkbox"
          checked={r.settings.notify}
          onChange={(e) => notify.mutate({ notify: e.target.checked })}
          data-testid="crucible-lifecycle-notify"
        />
        Tell me in the bell when a movie is upgraded or shrunk (shrinks on notice always show)
      </label>
      <Button
        tone="quiet"
        disabled={check.isPending}
        onClick={() => check.mutate()}
        data-testid="crucible-lifecycle-check"
      >
        {check.isPending ? "Checking…" : "Check now"}
      </Button>
      {(act.isError || check.isError) && (
        <p role="alert" className="text-[0.82rem] text-bad">
          {((act.error ?? check.error) as Error).message}
        </p>
      )}
    </section>
  );
}

const STAGE: Record<ShrinkItem["stage"], string> = {
  notice: "Shrinks soon",
  grabbed: "Downloading the smaller copy",
  importing: "Putting it in place",
  done: "Shrunk",
  none: "No smaller copy yet",
  failed: "Didn't work",
};

function Shrink({
  s,
  busy,
  onProtect,
  onNow,
}: {
  s: ShrinkItem;
  busy: boolean;
  onProtect: () => void;
  onNow: () => void;
}) {
  const waiting = s.stage === "notice" || s.stage === "none";
  return (
    <li className="rounded-xl border border-line p-3" data-testid="crucible-shrink">
      <p className="text-[0.88rem] text-ink">
        {s.title}{" "}
        <span className="text-[0.78rem] text-faint">
          {STAGE[s.stage]}: {s.from.quality ? QUALITY_WORDS[s.from.quality] : ""}
          {s.from.sizeGB !== undefined ? ` ${s.from.sizeGB} GB` : ""} to {stepWords(s.to)}
        </span>
      </p>
      {s.note && <p className="text-[0.82rem] text-muted">{s.note}</p>}
      {waiting && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button disabled={busy} onClick={onProtect} data-testid="crucible-shrink-protect">
            Keep it as it is
          </Button>
          <Button tone="quiet" disabled={busy} onClick={onNow} data-testid="crucible-shrink-now">
            Shrink now
          </Button>
        </div>
      )}
    </li>
  );
}
