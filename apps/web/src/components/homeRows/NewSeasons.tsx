import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ArrowRight } from "lucide-react";
import {
  NEW_SEASONS,
  followerNames,
  type MediaServerApp,
  type NewSeasonsRow,
  type SeasonShowStatus,
} from "@dragon-control/core";
import { useNewSeasonsRow, type SeasonView } from "../../data/seasonFollows";
import { Switch, cx } from "../ui";

/**
 * Season following, part 2, inside the Season followers card: each followed show's next season
 * (announced, out, monitored, declined) with the approval that waits for the owner, and the New
 * seasons row's switch for each media server. Motion: a status that changes rises in, the switch
 * slides, its line says what is happening in words, and "Review" draws its underline.
 */

const DOT: Record<MediaServerApp, string> = {
  plex: "bg-[#e5a00d]",
  jellyfin: "bg-[#b48cff]",
  emby: "bg-[#52b54b]",
};

/** The chip's colour: gold needs the owner, green is settled, the rest is quiet. */
function tone(s: SeasonShowStatus) {
  if (s.card === "waiting") return "border-gold/60 bg-gold/10 text-gold";
  if (s.status === "monitored" || s.status === "on-disk" || s.card === "approved")
    return "border-live/40 text-live";
  if (s.status === "ask") return "border-gold/40 text-gold";
  return "border-line text-muted";
}

const WEEKS = [1, 2, 3, 4, 6, 8, 12];
const FIRST = 6;

export function NewSeasons({ view }: { view: SeasonView }) {
  const shows = view.shows ?? [];
  const rows = view.rows ?? [];
  const [quiet, setQuiet] = useState(false);
  const [all, setAll] = useState(false);
  // Something to tell first; shows with nothing new are one press away.
  const news = shows.filter((s) => s.status !== "none" && s.status !== "ended");
  const rest = shows.filter((s) => s.status === "none" || s.status === "ended");
  const waiting = news.filter((s) => s.card === "waiting").length;
  const shown = all ? news : news.slice(0, FIRST);
  if (!shows.length && !rows.length) return null;

  return (
    <div className="mt-4 border-t border-line/60 pt-4" data-testid="new-seasons">
      <h4 className="text-[0.88rem] font-semibold text-ink">
        New seasons
        {waiting > 0 && (
          <span
            // Number pop-in: the count of approvals waiting rises in when it changes.
            key={waiting}
            className="ar-pop ml-2 rounded-full border border-gold/50 px-2 py-0.5 text-[0.72rem] font-medium text-gold"
            data-testid="new-seasons-waiting"
          >
            {waiting} waiting for you
          </span>
        )}
      </h4>
      <p className="mt-1 text-[0.82rem] text-muted">
        Once a day Hearth looks at each followed show for a season after the last one finished.
        {view.sonarr === false
          ? " No Sonarr is linked, so it can only tell you here."
          : " Sonarr monitors nothing until you approve it, one season at a time."}
      </p>

      {news.length > 0 ? (
        <ul className="mt-2 divide-y divide-line/60" data-testid="new-seasons-list">
          {shown.map((s, i) => (
            <ShowRow key={s.showKey} s={s} i={i} />
          ))}
        </ul>
      ) : (
        <p className="sf-in mt-2 text-[0.85rem] text-muted" data-testid="new-seasons-empty">
          {shows.length
            ? "No followed show has a new season right now."
            : "Nobody follows a show yet, so there is nothing to look for."}
        </p>
      )}
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
        {news.length > FIRST && (
          <button
            type="button"
            className="min-h-10 text-[0.82rem] font-medium text-muted underline-offset-4 hover:text-gold hover:underline focus-visible:text-gold focus-visible:underline"
            onClick={() => setAll((x) => !x)}
            aria-expanded={all}
          >
            {all ? "Show fewer" : `Show all ${news.length}`}
          </button>
        )}
        {rest.length > 0 && (
          <button
            type="button"
            className="min-h-10 text-[0.82rem] font-medium text-muted underline-offset-4 hover:text-gold hover:underline focus-visible:text-gold focus-visible:underline"
            onClick={() => setQuiet((x) => !x)}
            aria-expanded={quiet}
            data-testid="new-seasons-quiet"
          >
            {quiet
              ? "Hide shows with nothing new"
              : `Show ${rest.length} show${rest.length === 1 ? "" : "s"} with nothing new`}
          </button>
        )}
      </div>
      {quiet && rest.length > 0 && (
        <ul className="divide-y divide-line/60" data-testid="new-seasons-rest">
          {rest.map((s, i) => (
            <ShowRow key={s.showKey} s={s} i={i} />
          ))}
        </ul>
      )}

      {rows.length > 0 && <RowSwitches rows={rows} weeks={view.rowWeeks ?? NEW_SEASONS.rowWeeks} />}
    </div>
  );
}

function ShowRow({ s, i }: { s: SeasonShowStatus; i: number }) {
  return (
    <li
      className="sf-in flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5"
      style={{ animationDelay: `${Math.min(i, 8) * 30}ms` }}
      data-testid="new-season"
      data-show={s.showKey}
      data-status={s.status}
    >
      <div className="min-w-0 flex-1 basis-48">
        <p className="truncate text-[0.88rem] text-ink">
          <span className="font-semibold">{s.title}</span>
          {s.year ? <span className="text-faint"> ({s.year})</span> : null}
        </p>
        <p className="text-[0.8rem] text-muted">
          {s.words}
          {s.followers?.length ? (
            <span className="text-faint">
              {" · "}
              {followerNames(s.followers)} finished season {s.lastFollowed}
            </span>
          ) : null}
        </p>
        {s.note && <p className="text-[0.75rem] text-faint">{s.note}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span
          // Text state swap: the chip's words rise in when the season's standing changes.
          key={s.state}
          className={cx(
            "tr-swap rounded-full border px-2.5 py-1 text-[0.75rem] font-medium whitespace-nowrap",
            tone(s),
          )}
          data-testid="new-season-state"
        >
          {s.state}
        </span>
        {s.card === "waiting" && s.jobId && (
          <Link
            to={`/jobs/${s.jobId}`}
            className="sf-more inline-flex min-h-10 items-center gap-1 text-[0.82rem] font-medium text-gold"
            data-testid="new-season-review"
          >
            <span className="sf-more-text">Review</span>
            <ArrowRight className="sf-more-arrow h-3.5 w-3.5" strokeWidth={1.75} aria-hidden />
          </Link>
        )}
      </div>
    </li>
  );
}

/** The New seasons row: a switch per media server, and how long a show stays in it. */
function RowSwitches({ rows, weeks }: { rows: NewSeasonsRow[]; weeks: number }) {
  const save = useNewSeasonsRow();
  const [busy, setBusy] = useState<string>();
  // The switch moves the moment it is pressed; the server's answer then confirms or undoes it.
  const [want, setWant] = useState<{ id: string; on: boolean }>();
  const [said, setSaid] = useState<{ id: string; text: string; bad?: boolean }>();
  const back = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(back.current), []);

  const tell = (id: string, text: string, bad = false) => {
    clearTimeout(back.current);
    setSaid({ id, text, ...(bad ? { bad } : {}) });
    // Good news goes back to the row's own line once read; a failure stays until the next try.
    if (!bad) back.current = setTimeout(() => setSaid(undefined), 2600);
  };
  const flip = (r: NewSeasonsRow, enabled: boolean) => {
    if (busy) return;
    setBusy(r.serviceId);
    setWant({ id: r.serviceId, on: enabled });
    setSaid(undefined);
    save.mutate(
      { serviceId: r.serviceId, enabled },
      {
        onSuccess: () => tell(r.serviceId, enabled ? "On" : "Off, and taken off the server"),
        onError: (e) =>
          tell(r.serviceId, e instanceof Error ? e.message : "Could not change it", true),
        onSettled: () => {
          setBusy(undefined);
          setWant(undefined);
        },
      },
    );
  };
  const stay = (n: number) => {
    if (busy) return;
    setBusy("weeks");
    save.mutate(
      { rowWeeks: n },
      {
        onSuccess: () => tell("weeks", "Saved"),
        onError: (e) => tell("weeks", e instanceof Error ? e.message : "Could not save", true),
        onSettled: () => setBusy(undefined),
      },
    );
  };

  return (
    <div className="mt-4 border-t border-line/60 pt-4" data-testid="new-seasons-rows">
      <h4 className="text-[0.88rem] font-semibold text-ink">The {NEW_SEASONS.rowName} row</h4>
      <p className="mt-1 text-[0.82rem] text-muted">
        When an episode of a followed show's new season arrives, the show goes in a row called{" "}
        {NEW_SEASONS.rowName} for everyone on that server. Nobody is texted.
      </p>
      <ul className="mt-2 divide-y divide-line/60">
        {rows.map((r) => {
          const n = r.tiles.length;
          const line =
            busy === r.serviceId
              ? "Working…"
              : said?.id === r.serviceId
                ? said.text
                : !r.enabled
                  ? r.chosen
                    ? "Off"
                    : "Off: Home rows is not set up on this server yet"
                  : r.ok === false && r.lastResult
                    ? r.lastResult
                    : n
                      ? `${n} show${n === 1 ? "" : "s"} in it: ${r.tiles.map((x) => x.title).join(", ")}`
                      : "On: nothing new in it right now";
          const bad = (said?.id === r.serviceId && said.bad) || (r.enabled && r.ok === false);
          return (
            <li
              key={r.serviceId}
              className="flex items-center gap-3 py-2"
              data-testid="new-seasons-row"
              data-server={r.serviceId}
            >
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-[0.88rem] font-medium text-ink">
                  <span
                    className={cx("h-1.5 w-1.5 shrink-0 rounded-full", DOT[r.app])}
                    aria-hidden
                  />
                  <span className="truncate">{r.name}</span>
                </p>
                <p className="text-[0.78rem] text-faint">{r.where}</p>
                <p
                  className={cx("text-[0.8rem]", bad ? "text-bad" : "text-muted")}
                  aria-live="polite"
                  data-testid="new-seasons-row-line"
                >
                  {/* Text state swap: what the switch did, in words. */}
                  <span key={line} className="tr-swap">
                    {busy === r.serviceId ? <span className="ar-shimmer-text">{line}</span> : line}
                  </span>
                </p>
              </div>
              <Switch
                checked={want?.id === r.serviceId ? want.on : r.enabled}
                onChange={(next) => flip(r, next)}
                label={`${NEW_SEASONS.rowName} row on ${r.name}`}
              />
            </li>
          );
        })}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[0.82rem] text-muted">
        <label htmlFor="new-seasons-weeks">A show stays in the row for</label>
        <select
          id="new-seasons-weeks"
          className="min-h-10 rounded-lg border border-line-strong bg-raised px-2 text-ink"
          value={weeks}
          onChange={(e) => stay(Number(e.target.value))}
          data-testid="new-seasons-weeks"
        >
          {[...new Set([...WEEKS, weeks])]
            .sort((a, b) => a - b)
            .map((n) => (
              <option key={n} value={n}>
                {n} week{n === 1 ? "" : "s"}
              </option>
            ))}
        </select>
        <span aria-live="polite" className={said?.id === "weeks" && said.bad ? "text-bad" : ""}>
          {said?.id === "weeks" && (
            <span key={said.text} className="tr-swap">
              {said.text}
            </span>
          )}
        </span>
      </div>
    </div>
  );
}
