import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pause, Play, RefreshCw } from "lucide-react";
import type {
  PaidDownload,
  PaidIndexerSummary,
  PaidIndexersSettings,
  PaidIndexersView,
  SideCounts,
} from "@dragon-control/core";
import { api } from "../../data/api";
import { Button, Skeleton, cx } from "../ui";
import { agoWords } from "../../lib/format";

/**
 * Paid indexers against free ones (12-09, the owner: "Of everything I wanted, how often could
 * Usenet satisfy my requirements, how often did free sources have to rescue the request, and how
 * long did each source have an advantage?"). Facts and the price per download, never a verdict.
 * Reads only; off until started.
 */

const KEY = ["paid-indexers"];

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
  return min < 60 ? `about ${plural(min, "minute")}` : `about ${Math.round(min / 6) / 10} hours`;
};

/** "Usenet" when every paid indexer is a Usenet one, else "your paid indexers". */
function paidName(v: PaidIndexersView) {
  const paid = v.indexers.filter((i) => i.paid);
  return paid.length && paid.every((i) => i.protocol === "usenet")
    ? "Usenet"
    : "your paid indexers";
}

const waits = (c: SideCounts) =>
  c.medianLagDays === undefined
    ? ""
    : ` (usually ${days(c.medianLagDays)} later${
        c.longestLagDays !== undefined && c.longestLagDays > c.medianLagDays
          ? `, ${days(c.longestLagDays)} at most`
          : ""
      })`;

type Filter = "paid-ahead" | "free-ahead" | "paid" | "free" | "all";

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
  const started = v.settings.on || v.downloads.length > 0;

  return (
    <div className="@container space-y-4" data-testid="paid-indexers">
      <section className="space-y-2">
        <p className="eyebrow">Paid indexers</p>
        <h3 className="font-display text-[1.3rem] leading-tight text-ink">
          What you get from paid indexers, and what free ones fill in
        </h3>
        {!started && (
          <>
            <p className="max-w-prose text-[0.86rem] text-muted">
              Hearth goes through everything Radarr and Sonarr downloaded and looks each one up on
              the other side, at the same quality or better: a download from an indexer you pay for
              on your free indexers, and a download from a free indexer on your paid ones. You see
              how often the paid side came through, how often free indexers filled in (and whether
              the paid side didn&rsquo;t have it yet or its copy failed), and how many days each
              side was ahead. Hearth keeps checking what the other side doesn&rsquo;t have, so the
              day it turns up is caught. Add what you pay, and you also see the price per download
              only the paid side had.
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

      {started && (
        <Results v={v} onCost={(id, n) => save.mutate({ yearlyCost: costs(v, id, n) })} />
      )}

      <Settings v={v} onSave={(b) => save.mutate(b)} saving={save.isPending} />

      <div className="flex flex-wrap items-center gap-2">
        {v.settings.on ? (
          <>
            <Button onClick={() => check.mutate()} disabled={check.isPending || Boolean(v.blocked)}>
              <RefreshCw className={cx("h-4 w-4", check.isPending && "animate-spin")} aria-hidden />
              Look for new downloads now
            </Button>
            <Button
              tone="quiet"
              onClick={() => save.mutate({ on: false })}
              disabled={save.isPending}
            >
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
            <Play className="h-4 w-4" aria-hidden />{" "}
            {v.downloads.length ? "Carry on" : "Start comparing"}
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
  const paid = paidName(v);
  const Paid = paid === "Usenet" ? "Usenet" : "Paid indexers";
  const total = v.paid.downloads + v.free.downloads;
  const [filter, setFilter] = useState<Filter>("paid-ahead");
  const ahead = (d: PaidDownload) => d.verdict === "other-later" || d.verdict === "only-here";
  const shown = v.downloads.filter((d) =>
    filter === "all"
      ? true
      : filter === "paid-ahead"
        ? d.side === "paid" && ahead(d)
        : filter === "free-ahead"
          ? d.side === "free" && ahead(d)
          : d.side === filter,
  );
  const p = v.paid;
  const f = v.free;
  return (
    <section className="space-y-4" aria-label="Results">
      <p
        className="font-display text-[1.15rem] leading-snug text-ink"
        data-testid="paid-indexers-headline"
      >
        Of {plural(total, "download")}
        {v.since ? ` since ${day(v.since)}` : ""}, {paid} supplied {p.downloads} and free indexers{" "}
        {f.downloads}.
      </p>

      <div className="grid gap-3 @2xl:grid-cols-2">
        <SideCard
          title={`${Paid} came through: ${p.downloads}`}
          counts={p}
          rows={[
            { tone: "lead", n: p.otherLater, text: `free indexers got later${waits(p)}` },
            { tone: "lead", n: p.onlyHere, text: "free indexers still don't have" },
            { tone: "even", n: p.otherFirst, text: "free indexers had too" },
          ]}
          testId="paid-side"
        />
        <SideCard
          title={`Free indexers filled in: ${f.downloads}`}
          counts={f}
          rows={[
            { tone: "lead", n: f.otherLater, text: `${paid} got later${waits(f)}` },
            { tone: "lead", n: f.onlyHere, text: `${paid} still doesn't have` },
            {
              tone: "even",
              n: f.otherFirst,
              text: `${paid} had too${
                f.paidFailed ? `; its download failed on ${f.paidFailed}` : ""
              }`,
            },
          ]}
          testId="free-side"
        />
      </div>

      {v.byIndexer.length > 0 && (
        <div className="grid gap-3 @2xl:grid-cols-2">
          {v.byIndexer.map((ix) => (
            <IndexerCard key={ix.name} ix={ix} spanDays={v.spanDays ?? 0} onCost={onCost} />
          ))}
        </div>
      )}

      <p className="text-[0.76rem] text-faint">
        {v.queued
          ? `Still looking at ${plural(v.queued, "download")}, ${queueTime(v.queued)} to go. `
          : ""}
        {v.lastDiscoverAt ? `New downloads read ${agoWords(v.lastDiscoverAt)}. ` : ""}
        What the other side doesn&rsquo;t have is checked again: daily for two weeks, then less
        often. Waits are from the other copy&rsquo;s upload date.
      </p>

      {v.downloads.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Show">
            {(
              [
                ["paid-ahead", `${Paid} ahead (${p.otherLater + p.onlyHere})`],
                ["free-ahead", `Free ahead (${f.otherLater + f.onlyHere})`],
                ["paid", `From ${paid} (${p.downloads})`],
                ["free", `From free indexers (${f.downloads})`],
                ["all", `All (${v.downloads.length})`],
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
          <ul
            className="divide-y divide-line rounded-xl border border-line"
            data-testid="paid-indexers-list"
          >
            {shown.slice(0, 300).map((d) => (
              <Row key={d.key} d={d} paid={paid} />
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

function SideCard({
  title,
  counts,
  rows,
  testId,
}: {
  title: string;
  counts: SideCounts;
  rows: { tone: "lead" | "even"; n: number; text: string }[];
  testId: string;
}) {
  const share = (n: number) => (counts.checked ? `${(n / counts.checked) * 100}%` : "0%");
  return (
    <article className="space-y-3 rounded-2xl border border-line p-4" data-testid={testId}>
      <h4 className="font-display text-[1.1rem] text-ink">{title}</h4>
      {counts.checked > 0 && (
        <div className="flex h-3 overflow-hidden rounded-full bg-line" aria-hidden>
          <span className="bg-gold" style={{ width: share(counts.onlyHere) }} />
          <span className="bg-gold/45" style={{ width: share(counts.otherLater) }} />
          <span className="bg-muted/30" style={{ width: share(counts.otherFirst) }} />
        </div>
      )}
      <ul className="space-y-1 text-[0.84rem]">
        {rows.map((r) => (
          <li key={r.text} className="flex gap-2">
            <b
              className={cx(
                "w-8 shrink-0 text-right font-display tabular-nums",
                r.tone === "lead" ? "text-gold" : "text-muted",
              )}
            >
              {r.n}
            </b>
            <span className="text-ink">{r.text}</span>
          </li>
        ))}
      </ul>
      {counts.checked < counts.downloads && (
        <p className="text-[0.76rem] text-faint">
          {counts.downloads - counts.checked} not looked up yet.
        </p>
      )}
    </article>
  );
}

function IndexerCard({
  ix,
  spanDays,
  onCost,
}: {
  ix: PaidIndexerSummary;
  spanDays: number;
  onCost: (id: number, n: number | undefined) => void;
}) {
  const gap = ix.otherLater + ix.onlyHere;
  // A yearly pace only once there's a month to go on.
  const perYear = spanDays >= 30 ? Math.round((gap * 365) / spanDays) : undefined;
  return (
    <article
      className="space-y-2 rounded-2xl border border-line p-4"
      data-testid="paid-indexer-card"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="font-display text-[1.05rem] text-ink">{ix.name}</h4>
        <span className="text-[0.78rem] text-faint">{plural(ix.downloads, "download")}</span>
      </div>
      <p className="text-[0.84rem] text-muted">
        {ix.checked === 0
          ? "Nothing looked up yet."
          : `${plural(gap, "download")} ${gap === 1 ? "wasn't" : "weren't"} on your free indexers when you got ${gap === 1 ? "it" : "them"}${
              perYear !== undefined ? `, about ${perYear} a year at this pace` : ""
            }.`}
      </p>
      {ix.id !== undefined && (
        <Cost ix={ix} gap={gap} perYear={perYear} onCost={(n) => onCost(ix.id!, n)} />
      )}
    </article>
  );
}

/** What it costs a year, and what that comes to per download the free indexers didn't have. */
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
  const each = ix.yearlyCost !== undefined && perYear ? ix.yearlyCost / perYear : undefined;
  return (
    <div className="space-y-1.5 border-t border-line pt-2">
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
        <Button type="submit" className="min-h-9 px-3" disabled={!valid || n === ix.yearlyCost}>
          Save
        </Button>
      </form>
      {ix.yearlyCost !== undefined && (
        <p className="text-[0.8rem] text-muted" data-testid="paid-indexer-cost">
          {each !== undefined
            ? `${amount(ix.yearlyCost)} a year comes to about ${amount(each)} for each download your free indexers didn't have when you got it.`
            : gap === 0
              ? `${amount(ix.yearlyCost)} a year, and nothing so far that your free indexers didn't have.`
              : "After a month of downloads, this shows the price for each one your free indexers didn't have."}
        </p>
      )}
    </div>
  );
}

function verdictText(
  d: PaidDownload,
  paid: string,
): { text: string; tone: "gold" | "muted" | "faint" } {
  const other =
    d.side === "paid" ? "Free indexers" : paid === "Usenet" ? "Usenet" : "Paid indexers";
  const where = d.other?.indexer ? ` (${d.other.indexer})` : "";
  switch (d.verdict) {
    case "unchecked":
      return { text: d.error ?? "Not looked up yet", tone: "faint" };
    case "other-first":
      return d.paidFailed
        ? { text: `${other} had it, but its download failed${where}`, tone: "muted" }
        : { text: `${other} had it too${where}`, tone: "muted" };
    case "other-later":
      return { text: `${other} got it ${days(d.lagDays ?? 0)} later${where}`, tone: "gold" };
    case "only-here": {
      const lesser = d.lesser
        ? d.lesser.why === "quality"
          ? `; ${d.lesser.indexer} has a lower quality copy`
          : `; ${d.lesser.indexer} has one nobody is seeding`
        : "";
      const verb = other === "Usenet" ? "doesn't" : "don't";
      return { text: d.error ?? `${other} ${verb} have it yet${lesser}`, tone: "gold" };
    }
  }
}

function Row({ d, paid }: { d: PaidDownload; paid: string }) {
  const said = verdictText(d, paid);
  return (
    <li className="flex flex-col gap-0.5 p-3 @md:flex-row @md:items-baseline @md:gap-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[0.88rem] text-ink" title={d.release}>
          {d.title}
          {d.resolution ? (
            <span className="text-faint">
              {" "}
              · {d.resolution === 2160 ? "4K" : `${d.resolution}p`}
            </span>
          ) : null}
        </p>
        <p className="text-[0.74rem] text-faint">
          From {d.indexer}, {day(d.grabbedAt)}
          {d.verdict === "only-here" && d.nextCheckAt ? ` · next look ${day(d.nextCheckAt)}` : ""}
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
              Tick the ones you pay for. Every other indexer counts as free.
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
                  <span className="text-[0.74rem] text-faint">
                    {i.protocol === "usenet" ? "Usenet" : "torrent"}
                  </span>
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
            <span className="block">
              Count downloads from (for example, when you started paying)
            </span>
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
