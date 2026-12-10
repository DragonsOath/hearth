import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pause, Play, RefreshCw } from "lucide-react";
import type {
  PaidCounts,
  PaidGrab,
  PaidIndexerSummary,
  PaidIndexersSettings,
  PaidIndexersView,
} from "@dragon-control/core";
import { api } from "../../data/api";
import { Button, Skeleton, cx } from "../ui";
import { agoWords } from "../../lib/format";

/**
 * Paid indexers (12-09, the owner: "'worth it' is subjective. The user has the information."):
 * for each indexer you pay for, how many downloads came from it that your other indexers didn't
 * have when you got them, and how long the others took, or that they still don't have them.
 * Facts and the price per download, never a verdict. Reads only; off until started.
 */

const KEY = ["paid-indexers"];
const DAY = 86_400_000;

function usePaidIndexers() {
  return useQuery({
    queryKey: KEY,
    queryFn: () => api<PaidIndexersView>("GET", "/api/paid-indexers"),
    staleTime: 20_000,
    refetchInterval: (q) => (q.state.data?.settings.on && q.state.data.queued ? 30_000 : 120_000),
  });
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

const days = (n: number) =>
  n < 1 ? "under a day" : `${Math.round(n)} day${Math.round(n) === 1 ? "" : "s"}`;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const amount = (n: number) =>
  n.toLocaleString(undefined, { maximumFractionDigits: n < 10 ? 2 : 0 });

/** About how long the queue takes: one download every 30 seconds. */
const queueTime = (n: number) => {
  const min = Math.ceil(n / 2);
  return min < 60
    ? `about ${plural(min, "minute")}`
    : `about ${Math.round(min / 6) / 10} hours`;
};

type Filter = "gap" | "only-paid" | "free-later" | "free-first" | "all";

export function PaidIndexersTab() {
  const q = usePaidIndexers();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (b: Partial<PaidIndexersSettings>) =>
      api<PaidIndexersView>("PUT", "/api/paid-indexers/settings", b),
    onSuccess: (v) => qc.setQueryData(KEY, v),
  });
  const check = useMutation({
    mutationFn: () => api<PaidIndexersView>("POST", "/api/paid-indexers/check"),
    onSuccess: (v) => qc.setQueryData(KEY, v),
  });
  const v = q.data;
  if (q.isLoading || !v) return <Skeleton className="h-48" />;
  const error = save.error ?? check.error;
  const started = v.settings.on || v.grabs.length > 0;

  return (
    <div className="@container space-y-4" data-testid="paid-indexers">
      <section className="space-y-2">
        <p className="eyebrow">Paid indexers</p>
        <h3 className="font-display text-[1.3rem] leading-tight text-ink">
          What your paid indexers get you that the others don't
        </h3>
        {!started && (
          <>
            <p className="max-w-prose text-[0.86rem] text-muted">
              Hearth goes through everything Radarr and Sonarr downloaded from an indexer you pay
              for and searches your other indexers for each one, at the same quality or better.
              For each download you see whether the others had it already, got it later (and how
              much later), or still don&rsquo;t have it. Hearth keeps checking the ones they
              don&rsquo;t have, so you see the day one turns up. Add what you pay, and you also
              see the price per download only that indexer had.
            </p>
            <p className="max-w-prose text-[0.78rem] text-faint">
              It only searches: nothing is downloaded and no app is changed. Searches are spaced
              out, one download every 30 seconds, so private trackers aren&rsquo;t flooded.
            </p>
          </>
        )}
      </section>

      {v.blocked && (
        <p
          className="rounded-xl border border-warn/50 bg-warn/5 p-3 text-[0.84rem] text-ink"
          role="alert"
        >
          {v.blocked}
        </p>
      )}

      {started && <Results v={v} onCost={(id, n) => save.mutate({ yearlyCost: costs(v, id, n) })} />}

      <Settings v={v} onSave={(b) => save.mutate(b)} saving={save.isPending} />

      <div className="flex flex-wrap items-center gap-2">
        {v.settings.on ? (
          <>
            <Button onClick={() => check.mutate()} disabled={check.isPending || Boolean(v.blocked)}>
              <RefreshCw className={cx("h-4 w-4", check.isPending && "animate-spin")} aria-hidden />
              Look for new downloads now
            </Button>
            <Button tone="quiet" onClick={() => save.mutate({ on: false })} disabled={save.isPending}>
              <Pause className="h-4 w-4" aria-hidden /> Pause
            </Button>
          </>
        ) : (
          <Button
            tone="primary"
            onClick={() => save.mutate({ on: true })}
            disabled={save.isPending || Boolean(v.blocked)}
            data-testid="paid-indexers-start"
          >
            <Play className="h-4 w-4" aria-hidden /> {v.grabs.length ? "Carry on" : "Start comparing"}
          </Button>
        )}
      </div>
      {error && (
        <p className="text-[0.8rem] text-warn" role="alert">
          {error.message}
        </p>
      )}
    </div>
  );
}

/** The yearly costs with one indexer's changed (empty: removed). */
function costs(v: PaidIndexersView, id: number, n: number | undefined) {
  const next = { ...v.settings.yearlyCost };
  if (n === undefined) delete next[String(id)];
  else next[String(id)] = n;
  return next;
}

function Results({
  v,
  onCost,
}: {
  v: PaidIndexersView;
  onCost: (id: number, n: number | undefined) => void;
}) {
  const t = v.totals;
  const [filter, setFilter] = useState<Filter>("gap");
  const shown = v.grabs.filter((g) =>
    filter === "all"
      ? true
      : filter === "gap"
        ? g.verdict === "free-later" || g.verdict === "only-paid"
        : g.verdict === filter,
  );
  return (
    <section className="space-y-4" aria-label="Results">
      <p className="text-[0.84rem] text-muted">
        {plural(v.allDownloads, "download")} imported
        {v.since ? ` since ${day(v.since)}` : ""}; {t.downloads} came from{" "}
        {v.byIndexer.length === 1 ? v.byIndexer[0]!.name : "your paid indexers"}.
      </p>

      <div className="grid gap-3 @2xl:grid-cols-2">
        {v.byIndexer.map((ix) => (
          <IndexerCard key={ix.name} ix={ix} since={v.since} onCost={onCost} />
        ))}
      </div>

      <p className="text-[0.76rem] text-faint">
        {v.queued
          ? `Still looking at ${plural(v.queued, "download")}, ${queueTime(v.queued)} to go. `
          : ""}
        {v.lastDiscoverAt ? `New downloads read ${agoWords(v.lastDiscoverAt)}. ` : ""}
        Ones the others don&rsquo;t have are checked again: daily for two weeks, then less often.
      </p>

      {v.grabs.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Show">
            {(
              [
                ["gap", `Not elsewhere when you got it (${t.freeLater + t.onlyPaid})`],
                ["only-paid", `Still only there (${t.onlyPaid})`],
                ["free-later", `Elsewhere later (${t.freeLater})`],
                ["free-first", `Elsewhere already (${t.freeFirst})`],
                ["all", `All (${v.grabs.length})`],
              ] as [Filter, string][]
            ).map(([id, text]) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={filter === id}
                onClick={() => setFilter(id)}
                className={cx(
                  "min-h-9 rounded-full border px-3 text-[0.8rem]",
                  filter === id
                    ? "border-gold bg-gold/15 font-semibold text-ink"
                    : "border-line text-muted hover:text-ink",
                )}
              >
                {text}
              </button>
            ))}
          </div>
          <ul className="divide-y divide-line rounded-xl border border-line" data-testid="paid-indexers-list">
            {shown.slice(0, 300).map((g) => (
              <Row key={g.key} g={g} />
            ))}
            {shown.length === 0 && <li className="p-3 text-[0.84rem] text-muted">None yet.</li>}
          </ul>
          {shown.length > 300 && (
            <p className="text-[0.76rem] text-faint">Showing the newest 300 of {shown.length}.</p>
          )}
        </div>
      )}
    </section>
  );
}

function IndexerCard({
  ix,
  since,
  onCost,
}: {
  ix: PaidIndexerSummary;
  since?: string;
  onCost: (id: number, n: number | undefined) => void;
}) {
  const gap = ix.freeLater + ix.onlyPaid;
  const spanDays = since ? (Date.now() - Date.parse(since)) / DAY : 0;
  // A yearly pace only once there's a month to go on.
  const perYear = spanDays >= 30 ? Math.round((gap * 365) / spanDays) : undefined;
  return (
    <article className="space-y-3 rounded-2xl border border-line p-4" data-testid="paid-indexer-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="font-display text-[1.15rem] text-ink">{ix.name}</h4>
        <span className="text-[0.78rem] text-faint">
          {plural(ix.downloads, "download")}
          {ix.checked < ix.downloads ? `, ${ix.checked} checked so far` : ""}
        </span>
      </div>
      <Counts c={ix} />
      <p className="text-[0.84rem] text-ink">
        {ix.checked === 0
          ? "Nothing checked yet."
          : `${plural(gap, "download")} ${gap === 1 ? "wasn't" : "weren't"} on your other indexers when you got ${gap === 1 ? "it" : "them"}${
              perYear !== undefined ? `, about ${perYear} a year at this pace` : ""
            }.`}
        {ix.medianLagDays !== undefined &&
          ` The ones that turned up elsewhere took ${days(ix.medianLagDays)} in the middle case${
            ix.longestLagDays !== undefined && ix.longestLagDays > ix.medianLagDays
              ? `, ${days(ix.longestLagDays)} at the longest`
              : ""
          }.`}
      </p>
      {ix.id !== undefined && (
        <Cost ix={ix} gap={gap} perYear={perYear} onCost={(n) => onCost(ix.id!, n)} />
      )}
    </article>
  );
}

function Counts({ c }: { c: PaidCounts }) {
  const share = (n: number) => (c.checked ? `${(n / c.checked) * 100}%` : "0%");
  return (
    <div className="space-y-2">
      {c.checked > 0 && (
        <div
          className="flex h-3 overflow-hidden rounded-full bg-line"
          role="img"
          aria-label={`${c.onlyPaid} still only there, ${c.freeLater} elsewhere later, ${c.freeFirst} elsewhere already`}
        >
          <span className="bg-gold" style={{ width: share(c.onlyPaid) }} />
          <span className="bg-gold/45" style={{ width: share(c.freeLater) }} />
          <span className="bg-muted/30" style={{ width: share(c.freeFirst) }} />
        </div>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[0.78rem] text-muted">
        <Key className="bg-gold" label={`${c.onlyPaid} still only there`} />
        <Key className="bg-gold/45" label={`${c.freeLater} elsewhere later`} />
        <Key className="bg-muted/30" label={`${c.freeFirst} elsewhere already`} />
      </div>
    </div>
  );
}

function Key({ className, label }: { className: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cx("h-2.5 w-2.5 rounded-full", className)} aria-hidden />
      {label}
    </span>
  );
}

/** What it costs a year, and what that comes to per download the others didn't have. */
function Cost({
  ix,
  gap,
  perYear,
  onCost,
}: {
  ix: PaidIndexerSummary;
  gap: number;
  perYear?: number;
  onCost: (n: number | undefined) => void;
}) {
  const [text, setText] = useState(ix.yearlyCost !== undefined ? String(ix.yearlyCost) : "");
  const n = text.trim() === "" ? undefined : Number(text);
  const valid = n === undefined || (Number.isFinite(n) && n >= 0);
  const each =
    ix.yearlyCost !== undefined && perYear ? ix.yearlyCost / perYear : undefined;
  return (
    <div className="space-y-1.5 border-t border-line pt-3">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) onCost(n);
        }}
      >
        <label className="text-[0.8rem] text-muted" htmlFor={`cost-${ix.id}`}>
          What you pay a year
        </label>
        <input
          id={`cost-${ix.id}`}
          inputMode="decimal"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="60"
          className="min-h-9 w-24 rounded-lg border border-line bg-raised px-2.5 text-[0.86rem] text-ink"
        />
        <Button
          type="submit"
          className="min-h-9 px-3"
          disabled={!valid || n === ix.yearlyCost}
        >
          Save
        </Button>
      </form>
      {ix.yearlyCost !== undefined && (
        <p className="text-[0.8rem] text-muted" data-testid="paid-indexer-cost">
          {each !== undefined
            ? `${amount(ix.yearlyCost)} a year comes to about ${amount(each)} for each download the others didn't have when you got it.`
            : gap === 0
              ? `${amount(ix.yearlyCost)} a year, and nothing so far that the others didn't have.`
              : "After a month of downloads, this shows the price for each one the others didn't have."}
        </p>
      )}
    </div>
  );
}

function verdictText(g: PaidGrab): { text: string; tone: "gold" | "muted" | "faint" } {
  switch (g.verdict) {
    case "unchecked":
      return { text: g.error ?? "Not looked for yet", tone: "faint" };
    case "free-first":
      return { text: `Already on ${g.free?.indexer ?? "another indexer"}`, tone: "muted" };
    case "free-later":
      return {
        text: `On ${g.free?.indexer ?? "another indexer"} ${days(g.lagDays ?? 0)} later`,
        tone: "gold",
      };
    case "only-paid": {
      const lesser = g.lesser
        ? g.lesser.why === "quality"
          ? ` (${g.lesser.indexer} has a lower quality copy)`
          : ` (${g.lesser.indexer} has one nobody is seeding)`
        : "";
      return { text: g.error ?? `Not on your other indexers yet${lesser}`, tone: "gold" };
    }
  }
}

function Row({ g }: { g: PaidGrab }) {
  const said = verdictText(g);
  return (
    <li className="flex flex-col gap-0.5 p-3 @md:flex-row @md:items-baseline @md:gap-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[0.88rem] text-ink" title={g.release}>
          {g.title}
          {g.resolution ? (
            <span className="text-faint"> · {g.resolution === 2160 ? "4K" : `${g.resolution}p`}</span>
          ) : null}
        </p>
        <p className="text-[0.74rem] text-faint">
          {g.indexer}, {day(g.grabbedAt)}
          {g.verdict === "only-paid" && g.nextCheckAt ? ` · next look ${day(g.nextCheckAt)}` : ""}
        </p>
      </div>
      <p
        className={cx(
          "text-[0.8rem] @md:text-right",
          said.tone === "gold" ? "text-gold" : said.tone === "muted" ? "text-muted" : "text-faint",
        )}
      >
        {said.text}
      </p>
    </li>
  );
}

function Settings({
  v,
  onSave,
  saving,
}: {
  v: PaidIndexersView;
  onSave: (b: Partial<PaidIndexersSettings>) => void;
  saving: boolean;
}) {
  const [since, setSince] = useState(v.settings.since ?? "");
  const paid = v.indexers.filter((i) => i.paid).map((i) => i.id);
  const toggle = (id: number) =>
    onSave({ paid: paid.includes(id) ? paid.filter((x) => x !== id) : [...paid, id] });
  return (
    <details className="rounded-xl border border-line p-3" open={!v.settings.on}>
      <summary className="cursor-pointer text-[0.86rem] font-semibold text-ink">
        Which indexers you pay for, and from when
      </summary>
      <div className="mt-3 space-y-3">
        {v.indexers.length > 0 && (
          <fieldset className="space-y-1.5">
            <legend className="text-[0.8rem] text-muted">
              Tick the ones you pay for. Every other indexer is what they&rsquo;re compared with.
            </legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {v.indexers.map((i) => (
                <label
                  key={i.id}
                  className="flex min-h-9 cursor-pointer items-center gap-2 text-[0.86rem] text-ink"
                >
                  <input
                    type="checkbox"
                    checked={i.paid}
                    disabled={saving}
                    onChange={() => toggle(i.id)}
                    className="h-4 w-4 accent-[var(--color-gold)]"
                  />
                  {i.name}
                  <span className="text-[0.74rem] text-faint">{i.protocol === "usenet" ? "Usenet" : "torrent"}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            onSave({ since });
          }}
        >
          <label className="space-y-1 text-[0.8rem] text-muted">
            <span className="block">Count downloads from (for example, when you started paying)</span>
            <input
              type="date"
              value={since}
              onChange={(e) => setSince(e.target.value)}
              className="min-h-10 rounded-lg border border-line bg-raised px-3 text-[0.86rem] text-ink"
            />
          </label>
          <Button type="submit" disabled={saving || since === (v.settings.since ?? "")}>
            Save
          </Button>
          <span className="text-[0.74rem] text-faint">
            Empty: from the first paid download Hearth finds.
          </span>
        </form>
      </div>
    </details>
  );
}
