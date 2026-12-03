import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_LIFECYCLE,
  QUALITY_WORDS,
  lifecycleLines,
  lifecycleSettingsLines,
  type CrucibleLifecycle,
  type CrucibleRow,
  type CrucibleStep,
  type LifecycleReport,
  type LifecycleSettings,
  type LifecycleTitle,
  type ShrinkItem,
} from "@dragon-control/core";
import { Button } from "../ui";
import { api } from "../../data/api";
import { ago } from "../../lib/format";

/**
 * First-Watch Quality (owner, 12-02): premium storage for movies nobody has watched yet. One
 * lifecycle per movie rule: its first step until the first watch is done, a smaller step after.
 * The rule's own steps and sizes are used, so there's nothing new to size. Every place here is a
 * data-hearth-target, so Ember's Show & Tell can point at exactly what it set.
 */

const stepWords = (s: CrucibleStep) =>
  `${QUALITY_WORDS[s.quality]}${s.maxGB === null ? "" : ` up to ${s.maxGB} GB`}`;
const days = (n: number) => (n === 0 ? "no" : `${n} day${n === 1 ? "" : "s"}`);
const select = "min-h-9 rounded-md border border-line bg-bg px-1 text-[0.78rem] text-ink";

/** The switch and its settings, under a movie rule (Everyday and Expert alike). */
export function LifecycleControls({
  row,
  onChange,
}: {
  row: CrucibleRow;
  onChange: (r: CrucibleRow) => void;
}) {
  const [more, setMore] = useState(false);
  const l = row.lifecycle;
  const top = row.ladder[0];
  if (!top) return null;
  if (row.ladder.length < 2)
    return (
      <p className="mt-1 text-[0.76rem] text-faint" data-testid="crucible-lifecycle-needs-step">
        Add a second quality to keep watched movies smaller (First-Watch Quality).
      </p>
    );
  const kept = row.ladder[Math.min(l?.watchedStep ?? 1, row.ladder.length - 1)]!;
  const set = (patch: Partial<CrucibleLifecycle>) =>
    onChange({ ...row, upgrade: true, lifecycle: { ...DEFAULT_LIFECYCLE, ...l, ...patch } });
  const target = (what: string) => `lifecycle:${row.id}:${what}`;
  return (
    <div
      className="mt-2 rounded-lg border border-line/70 p-2"
      data-testid="crucible-lifecycle"
      data-hearth-target={`lifecycle:${row.id}`}
    >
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
          First-Watch Quality: {stepWords(top)} for the first watch, then {stepWords(kept)}
          <span className="block text-[0.76rem] text-muted">
            Premium storage goes to movies nobody has watched yet. You keep every movie; only its
            size changes once its first watch is done.
          </span>
        </span>
      </label>
      {l && (
        <>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.78rem] text-muted">
            <label className="flex items-center gap-1" data-hearth-target={target("look")}>
              Not {QUALITY_WORDS[top.quality]} yet: search again after
              <select
                className={select}
                value={l.lookAfterDays}
                onChange={(e) => set({ lookAfterDays: Number(e.target.value) })}
                aria-label="Days before searching for the first-watch quality again"
              >
                {[0, 7, 14, 30, 60].map((d) => (
                  <option key={d} value={d}>
                    {d === 0 ? "never (Radarr's own)" : days(d)}
                  </option>
                ))}
              </select>
            </label>
            {row.ladder.length > 2 && (
              <label className="flex items-center gap-1" data-hearth-target={target("keeps")}>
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
            <label className="flex items-center gap-1" data-hearth-target={target("after")}>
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
                    {d === 0 ? "straight away" : days(d)}
                  </option>
                ))}
              </select>
              after it's watched,
            </label>
            <label className="flex items-center gap-1" data-hearth-target={target("notice")}>
              <select
                className={select}
                value={l.approve ? "approve" : String(l.noticeDays)}
                onChange={(e) =>
                  e.target.value === "approve"
                    ? set({ approve: true })
                    : set({ approve: false, noticeDays: Number(e.target.value) })
                }
                aria-label="Notice or approval before it shrinks"
                data-testid="crucible-lifecycle-notice"
              >
                {[0, 3, 7, 14].map((d) => (
                  <option key={d} value={d}>
                    {d === 0 ? "without notice" : `with ${days(d)}' notice`}
                  </option>
                ))}
                <option value="approve">only when I approve each one</option>
              </select>
            </label>
          </div>
          <button
            type="button"
            className="mt-1 min-h-9 text-[0.78rem] text-gold underline-offset-4 hover:underline"
            aria-expanded={more}
            onClick={() => setMore(!more)}
            data-testid="crucible-lifecycle-more"
          >
            {more ? "Fewer options" : "More options: savings, sound, HDR"}
          </button>
          {more && (
            <div className="mt-1 space-y-1 text-[0.78rem] text-muted">
              <label
                className="flex flex-wrap items-center gap-1"
                data-hearth-target={target("savings")}
              >
                Only shrink when it saves at least
                <select
                  className={select}
                  value={l.minSavingsGB ?? DEFAULT_LIFECYCLE.minSavingsGB}
                  onChange={(e) => set({ minSavingsGB: Number(e.target.value) })}
                  aria-label="Smallest saving worth a shrink"
                  data-testid="crucible-lifecycle-savings"
                >
                  {[0, 2, 5, 10, 20].map((g) => (
                    <option key={g} value={g}>
                      {g} GB
                    </option>
                  ))}
                </select>
              </label>
              <label
                className="flex flex-wrap items-center gap-1"
                data-hearth-target={target("audio")}
              >
                The smaller copy keeps
                <select
                  className={select}
                  value={l.keepAudio ?? "any"}
                  onChange={(e) =>
                    set({ keepAudio: e.target.value as CrucibleLifecycle["keepAudio"] })
                  }
                  aria-label="Sound the smaller copy must keep"
                >
                  <option value="any">any sound</option>
                  <option value="surround">surround sound (5.1 or more)</option>
                  <option value="atmos">Dolby Atmos</option>
                </select>
              </label>
              <label
                className="flex min-h-9 items-center gap-2"
                data-hearth-target={target("atmos")}
              >
                <input
                  type="checkbox"
                  checked={Boolean(l.keepAtmos)}
                  onChange={(e) => set({ keepAtmos: e.target.checked })}
                  data-testid="crucible-lifecycle-keep-atmos"
                />
                Never shrink a movie whose copy has Dolby Atmos
              </label>
              <p className="pt-1 text-faint">For the first watch, prefer:</p>
              <label className="flex min-h-9 items-center gap-2" data-hearth-target={target("hdr")}>
                <input
                  type="checkbox"
                  checked={Boolean(l.preferHdr)}
                  onChange={(e) => set({ preferHdr: e.target.checked })}
                />
                HDR (Dolby Vision, HDR10)
              </label>
              <label
                className="flex min-h-9 items-center gap-2"
                data-hearth-target={target("lossless")}
              >
                <input
                  type="checkbox"
                  checked={Boolean(l.preferAudio)}
                  onChange={(e) => set({ preferAudio: e.target.checked })}
                />
                Atmos or lossless audio (TrueHD, DTS-HD, DTS:X)
              </label>
            </div>
          )}
          <ul
            className="mt-2 list-disc space-y-0.5 pl-5 text-[0.76rem] text-faint"
            data-testid="crucible-lifecycle-lines"
          >
            {lifecycleLines(row).map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const KEY = ["crucible-lifecycle"];
type Movie = { serviceId: string; movieId: number; title?: string };
type Act = "protect" | "unprotect" | "shrink-now" | "leave-alone" | "include";

const STATES: { state: LifecycleTitle["state"]; label: string }[] = [
  { state: "shrinking", label: "Shrinking, or waiting for you" },
  { state: "held", label: "Kept for someone's first watch" },
  { state: "temporary", label: "A temporary copy for now" },
  { state: "waiting", label: "Waiting for a copy" },
  { state: "ready", label: "Ready for a first watch" },
  { state: "watched", label: "Watched, shrinking later" },
  { state: "kept-small", label: "Watched and kept small" },
  { state: "protected", label: "Protected" },
  { state: "left-alone", label: "Left as they are" },
  { state: "unknown", label: "Can't tell yet" },
];

/** What First-Watch Quality is doing: storage, who counts, each movie, and the history. */
export function Lifecycle({ serviceId, active }: { serviceId: string; active: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => api<LifecycleReport>("GET", "/api/crucible/lifecycle"),
    staleTime: 60_000,
  });
  const act = useMutation({
    mutationFn: ({ what, ...b }: Movie & { what: Act }) =>
      api<LifecycleReport>("POST", `/api/crucible/lifecycle/${what}`, b),
    onSuccess: (d) => qc.setQueryData(KEY, d),
  });
  const check = useMutation({
    mutationFn: () => api<LifecycleReport>("POST", "/api/crucible/lifecycle/check"),
    onSuccess: (d) => qc.setQueryData(KEY, d),
  });
  const r = q.data;
  if (!r) return null;
  const shrinks = r.shrinks.filter((s) => s.serviceId === serviceId);
  const prot = r.protected.filter((p) => p.serviceId === serviceId);
  const left = r.leftAlone.filter((p) => p.serviceId === serviceId);
  const events = r.events.filter((e) => e.serviceId === serviceId);
  const titles = r.titles.filter((t) => t.serviceId === serviceId);
  if (!active && !r.active.includes(serviceId) && !shrinks.length && !prot.length && !events.length)
    return null;
  const month = r.totals.months[new Date().toISOString().slice(0, 7)];
  const doing = (m: Movie, what: Act) => act.mutate({ what, ...m });
  return (
    <section
      className="space-y-4"
      data-testid="crucible-lifecycle-report"
      data-hearth-target="lifecycle"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[1rem] text-ink">First-Watch Quality</h3>
        <span className="text-[0.78rem] text-faint">
          {r.checkedAt ? `Checked ${ago(r.checkedAt)}` : "Not checked yet"}
        </span>
      </div>
      <p className="text-[0.84rem] text-muted">
        The best copy for a movie's first watch; a smaller one once it has been watched, so premium
        storage goes to what nobody has seen yet.{" "}
        {r.source ? `What's been watched comes from ${r.source}.` : ""}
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
      <dl
        className="grid grid-cols-2 gap-2 sm:grid-cols-4"
        data-testid="crucible-lifecycle-storage"
        data-hearth-target="lifecycle:storage"
      >
        {[
          ["Reclaimed this month", `${month?.reclaimedGB ?? 0} GB`],
          ["Reclaimed in all", `${r.totals.reclaimedGB} GB`],
          ["Upgraded for a first watch", String(r.totals.upgraded)],
          ["Made smaller after watching", String(r.totals.shrunk)],
        ].map(([k, v]) => (
          <div key={k} className="rounded-lg border border-line p-2">
            <dt className="text-[0.72rem] text-faint">{k}</dt>
            <dd className="text-[1rem] text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      {r.freeGB[serviceId] !== undefined && (
        <p className="text-[0.78rem] text-faint">
          {r.freeGB[serviceId]} GB free where Radarr keeps movies.
        </p>
      )}
      {r.recycleBin[serviceId] === false && (
        <p className="rounded-lg border border-line p-2 text-[0.8rem] text-muted">
          Radarr has no recycle bin set, so a replaced copy would be deleted rather than kept for a
          while. Until one is set (Radarr, Settings, Media Management), every shrink waits for your
          approval.
        </p>
      )}
      <WhoCounts r={r} />
      {shrinks.length > 0 && (
        <ul className="space-y-2" data-hearth-target="lifecycle:shrinks">
          {shrinks.map((s) => (
            <Shrink
              key={s.movieId}
              s={s}
              busy={act.isPending}
              onProtect={() => doing({ serviceId, movieId: s.movieId, title: s.title }, "protect")}
              onNow={() => doing({ serviceId, movieId: s.movieId }, "shrink-now")}
            />
          ))}
        </ul>
      )}
      <Board titles={titles} busy={act.isPending} serviceId={serviceId} onAct={doing} />
      {(prot.length > 0 || left.length > 0) && (
        <div
          className="space-y-2"
          data-testid="crucible-protected"
          data-hearth-target="lifecycle:exceptions"
        >
          {[
            {
              list: prot,
              name: "Protected (never shrunk)",
              undo: "unprotect" as const,
              verb: "Stop protecting",
            },
            {
              list: left,
              name: "Left as they are (no upgrades or shrinks)",
              undo: "include" as const,
              verb: "Put back under the policy:",
            },
          ]
            .filter((x) => x.list.length)
            .map((x) => (
              <div key={x.name}>
                <h4 className="text-[0.86rem] text-ink">{x.name}</h4>
                <ul className="mt-1 flex flex-wrap gap-2">
                  {x.list.map((p) => (
                    <li
                      key={p.movieId}
                      className="flex items-center gap-1 rounded-full border border-line px-3 py-1 text-[0.8rem] text-muted"
                    >
                      {p.title}
                      <button
                        type="button"
                        className="min-h-9 px-1 text-faint hover:text-gold"
                        aria-label={`${x.verb} ${p.title}`}
                        onClick={() => doing({ serviceId, movieId: p.movieId }, x.undo)}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
        </div>
      )}
      <p className="text-[0.78rem] text-faint">
        You can also protect a movie by giving it the tag "hearth-protect" in Radarr.
      </p>
      {events.length > 0 && (
        <div data-hearth-target="lifecycle:history">
          <h4 className="text-[0.86rem] text-ink">What happened</h4>
          <ul
            className="mt-1 space-y-1 text-[0.82rem] text-muted"
            data-testid="crucible-lifecycle-events"
          >
            {events.slice(0, 12).map((e) => (
              <li key={`${e.movieId}:${e.at}:${e.kind}`}>
                {e.sentence}
                {e.reason ? <span className="text-faint"> Why: {e.reason}</span> : null}{" "}
                <span className="text-faint">{ago(e.at)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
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

/** Whose watching counts, favourites, and the bell: Hearth's own settings, saved as you change them. */
function WhoCounts({ r }: { r: LifecycleReport }) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (s: Partial<LifecycleSettings>) =>
      api<{ settings: LifecycleSettings }>("PUT", "/api/crucible/lifecycle/settings", s),
    onSuccess: (d) =>
      qc.setQueryData<LifecycleReport>(KEY, (old) =>
        old ? { ...old, settings: d.settings } : old,
      ),
  });
  // Shown as changed at once, saved behind (and corrected by what the server saved).
  const [draft, setDraft] = useState<LifecycleSettings>(r.settings);
  const s = draft;
  const change = (patch: Partial<LifecycleSettings>) => {
    setDraft({ ...draft, ...patch });
    save.mutate(patch, { onSuccess: (d) => setDraft(d.settings) });
  };
  const people = [...new Set([...r.people, ...s.household])];
  const chosen = new Set(s.household.map((x) => x.toLowerCase()));
  return (
    <div
      className="space-y-2 rounded-lg border border-line p-3 text-[0.82rem] text-muted"
      data-testid="crucible-lifecycle-who"
      data-hearth-target="lifecycle:who"
    >
      <h4 className="text-[0.86rem] text-ink">When is a movie's first watch done?</h4>
      {(
        [
          ["everyone", "When everyone in the household has watched it"],
          ["requester", "When the person who asked for it (in Seerr) has watched it"],
          ["person", "When one person has watched it"],
        ] as const
      ).map(([v, label]) => (
        <label key={v} className="flex min-h-9 items-center gap-2">
          <input
            type="radio"
            name="lifecycle-who"
            checked={s.watchedBy === v}
            onChange={() => change({ watchedBy: v })}
            data-testid={`crucible-lifecycle-who-${v}`}
          />
          {label}
        </label>
      ))}
      {s.watchedBy === "everyone" && (
        <div className="pl-6">
          <p className="text-[0.78rem] text-faint">
            The household:{" "}
            {s.household.length
              ? "the people ticked."
              : `everyone who watched a movie in the last 6 months${r.householdNow.length ? ` (${r.householdNow.join(", ")})` : ""}. Tick names to choose instead.`}
          </p>
          {people.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-x-3">
              {people.map((p) => (
                <label key={p} className="flex min-h-9 items-center gap-1">
                  <input
                    type="checkbox"
                    checked={chosen.has(p.toLowerCase())}
                    onChange={(e) =>
                      change({
                        household: e.target.checked
                          ? [...s.household, p]
                          : s.household.filter((x) => x.toLowerCase() !== p.toLowerCase()),
                      })
                    }
                  />
                  {p}
                </label>
              ))}
            </div>
          )}
        </div>
      )}
      {s.watchedBy === "person" && (
        <label className="flex items-center gap-2 pl-6">
          Whose:
          <select
            className={select}
            value={s.person ?? ""}
            onChange={(e) => change({ person: e.target.value })}
            aria-label="Whose watching counts"
          >
            <option value="">Choose</option>
            {people.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="flex min-h-9 items-center gap-2">
        <input
          type="checkbox"
          checked={s.protectFavorites}
          onChange={(e) => change({ protectFavorites: e.target.checked })}
        />
        Protect favourites (Jellyfin) and movies rated 4 stars or more (Plex)
      </label>
      <label className="flex min-h-9 items-center gap-2">
        <input
          type="checkbox"
          checked={s.notifyUpgrades}
          onChange={(e) => change({ notifyUpgrades: e.target.checked })}
          data-testid="crucible-lifecycle-notify-upgrades"
        />
        Tell me in the bell when a movie is upgraded for its first watch
      </label>
      <label className="flex min-h-9 items-center gap-2">
        <input
          type="checkbox"
          checked={s.notify}
          onChange={(e) => change({ notify: e.target.checked })}
          data-testid="crucible-lifecycle-notify"
        />
        Tell me when a movie is made smaller (notices and problems always show)
      </label>
      <ul
        className="list-disc space-y-0.5 pl-5 text-[0.76rem] text-faint"
        data-testid="crucible-lifecycle-settings-lines"
      >
        {lifecycleSettingsLines(s, r.householdNow).map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

/** Each movie under First-Watch Quality, grouped by where it is, with what it says and does. */
function Board({
  titles,
  busy,
  serviceId,
  onAct,
}: {
  titles: LifecycleTitle[];
  busy: boolean;
  serviceId: string;
  onAct: (m: Movie, what: Act) => void;
}) {
  const [open, setOpen] = useState<LifecycleTitle["state"]>();
  if (!titles.length) return null;
  const counts = new Map<string, number>();
  for (const t of titles) counts.set(t.state, (counts.get(t.state) ?? 0) + 1);
  const shown = STATES.filter((x) => counts.get(x.state));
  return (
    <div data-testid="crucible-lifecycle-board" data-hearth-target="lifecycle:movies">
      <h4 className="text-[0.86rem] text-ink">Your movies</h4>
      <div className="mt-1 flex flex-wrap gap-2">
        {shown.map((x) => (
          <button
            key={x.state}
            type="button"
            aria-pressed={open === x.state}
            className={`min-h-9 rounded-full border px-3 text-[0.8rem] ${open === x.state ? "border-gold text-gold" : "border-line text-muted"}`}
            onClick={() => setOpen(open === x.state ? undefined : x.state)}
            data-testid={`crucible-lifecycle-state-${x.state}`}
          >
            {x.label}: {counts.get(x.state)}
          </button>
        ))}
      </div>
      {open && (
        <ul className="mt-2 space-y-1">
          {titles
            .filter((t) => t.state === open)
            .slice(0, 100)
            .map((t) => {
              const m = { serviceId, movieId: t.movieId, title: t.title };
              return (
                <li key={t.movieId} className="rounded-lg border border-line p-2 text-[0.82rem]">
                  <span className="text-ink">{t.title}</span>{" "}
                  <span className="text-muted">{t.sentence}</span>
                  <span className="mt-1 flex flex-wrap gap-3 text-[0.78rem]">
                    {t.state !== "protected" && t.state !== "left-alone" && (
                      <button
                        type="button"
                        disabled={busy}
                        className="min-h-9 text-gold"
                        onClick={() => onAct(m, "protect")}
                      >
                        Protect
                      </button>
                    )}
                    {t.state !== "left-alone" ? (
                      <button
                        type="button"
                        disabled={busy}
                        className="min-h-9 text-muted hover:text-gold"
                        onClick={() => onAct(m, "leave-alone")}
                      >
                        Leave it as it is
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        className="min-h-9 text-gold"
                        onClick={() => onAct(m, "include")}
                      >
                        Put it back under the policy
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
        </ul>
      )}
    </div>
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
          {s.needsApproval && s.stage === "notice" ? "Waiting for your OK" : STAGE[s.stage]}:{" "}
          {s.from.quality ? QUALITY_WORDS[s.from.quality] : ""}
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
            {s.needsApproval ? "Approve: shrink it" : "Shrink now"}
          </Button>
        </div>
      )}
    </li>
  );
}
