import { useEffect, useRef, useState } from "react";
import { UserCheck } from "lucide-react";
import {
  seasonFollowWords,
  type MediaServerApp,
  type SeasonFollowEntry,
} from "@dragon-control/core";
import { useSeasonFollows, useSeasonFollowsCheck } from "../../data/seasonFollows";
import { agoWords } from "../../lib/format";
import { Button, Skeleton, cx } from "../ui";
import { NewSeasons } from "./NewSeasons";
import { StaleShowsSection } from "./StaleShowsCard";

/**
 * Season followers (docs/design/SEASON_FOLLOWING.md, part 1): who has finished a season of which
 * show, on every media server, for every account (the owner's own included). Part 2 (NewSeasons)
 * sits under the list: each followed show's next season and the New seasons row. Part 3
 * (StaleShowsSection) is last: shows nobody is watching, gone through in the Forge. Motion: the
 * skeleton gives way to the rows, the count pops when it changes, and Check now says what it is
 * doing in words.
 */

const DOT: Record<MediaServerApp, string> = {
  plex: "bg-[#e5a00d]",
  jellyfin: "bg-[#b48cff]",
  emby: "bg-[#52b54b]",
};

const DAY = 86_400_000;
/** "3 days ago" for something recent, the date for something older. */
function when(iso: string, now = Date.now()) {
  const at = Date.parse(iso);
  if (now - at < 30 * DAY) return agoWords(iso, now);
  return new Date(at).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

const FIRST = 8;

export function SeasonFollowersCard() {
  const view = useSeasonFollows();
  const check = useSeasonFollowsCheck();
  const [phase, setPhase] = useState<"idle" | "checking" | "checked" | "failed">("idle");
  const [all, setAll] = useState(false);
  const [others, setOthers] = useState(false);
  const back = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(back.current), []);

  const run = () => {
    if (phase === "checking") return;
    clearTimeout(back.current);
    setPhase("checking");
    check.mutate(undefined, {
      onSuccess: () => setPhase("checked"),
      onError: () => setPhase("failed"),
      // The words go back to the start once they have been read.
      onSettled: () => (back.current = setTimeout(() => setPhase("idle"), 2400)),
    });
  };

  const v = view.data;
  const servers = v?.servers ?? [];
  const followers = (v?.entries ?? []).filter((e) => e.state === "following");
  const rest = (v?.entries ?? []).filter((e) => e.state !== "following");
  const shown = all ? followers : followers.slice(0, FIRST);
  const many = servers.length > 1;
  const checked = servers
    .map((s) => s.lastSyncAt)
    .filter((x): x is string => Boolean(x))
    .sort()[0];
  const unread = servers.filter((s) => s.error);

  return (
    <section
      aria-label="Season followers"
      data-testid="season-followers"
      className="rounded-2xl border border-line bg-panel/90 p-4"
    >
      <div className="flex flex-wrap items-start gap-3">
        <span
          className="mt-0.5 grid h-9 w-9 place-items-center rounded-xl bg-gold/12 text-gold"
          aria-hidden
        >
          <UserCheck strokeWidth={1.5} className="h-4.5 w-4.5" />
        </span>
        <h3 className="min-w-0 flex-1 basis-32 pt-1.5 text-[0.95rem] font-semibold whitespace-nowrap text-ink">
          Season followers
          {v && followers.length > 0 && (
            <span
              // Number pop-in: the count rises in when it changes.
              key={followers.length}
              className="ar-pop ml-2 rounded-full border border-line px-2 py-0.5 text-[0.72rem] font-medium text-muted"
              data-testid="season-followers-count"
            >
              {followers.length}
            </span>
          )}
        </h3>
        <Button
          tone="outline"
          className="ml-auto min-h-10 px-4"
          onClick={run}
          aria-disabled={phase === "checking"}
          data-testid="season-followers-check"
        >
          {/* Text state swap: the label says what is happening, and is read out. */}
          <span aria-live="polite">
            <span key={phase} className="tr-swap">
              {phase === "checking" ? (
                <span className="ar-shimmer-text">Checking…</span>
              ) : phase === "checked" ? (
                "Checked"
              ) : phase === "failed" ? (
                "Could not check"
              ) : (
                "Check now"
              )}
            </span>
          </span>
        </Button>
        <p className="w-full text-[0.82rem] text-muted">
          Someone who finishes a season of a show follows that show. Hearth works it out from your
          media servers' own watch history, for every account, yours included. It stays in Hearth.
        </p>
      </div>

      {unread.map((s) => (
        <p key={s.serviceId} className="mt-3 text-[0.82rem] text-bad" role="status">
          Hearth could not read {s.name}: {s.error}
        </p>
      ))}

      <div className="mt-3" aria-busy={view.isLoading}>
        {view.isLoading ? (
          <div className="space-y-2" data-testid="season-followers-loading">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        ) : view.isError ? (
          <p className="text-[0.85rem] text-bad" role="alert">
            Hearth could not load the list. It tries again on its own.
          </p>
        ) : !followers.length && !rest.length ? (
          <p className="sf-in text-[0.85rem] text-muted" data-testid="season-followers-empty">
            {checked
              ? "Nobody has finished a season yet. Hearth looks again every hour."
              : "Hearth has not read the watch history yet. It does within a minute or two of starting, then every hour."}
          </p>
        ) : (
          <>
            {followers.length > 0 ? (
              <ul className="divide-y divide-line/60" data-testid="season-followers-list">
                {shown.map((e, i) => (
                  <Row key={`${e.serviceId}|${e.accountId}|${e.showKey}`} e={e} i={i} many={many} />
                ))}
              </ul>
            ) : (
              <p className="sf-in text-[0.85rem] text-muted">Nobody has finished a season yet.</p>
            )}
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              {followers.length > FIRST && (
                <button
                  type="button"
                  className="min-h-10 text-[0.82rem] font-medium text-muted underline-offset-4 hover:text-gold hover:underline focus-visible:text-gold focus-visible:underline"
                  onClick={() => setAll((x) => !x)}
                  aria-expanded={all}
                >
                  {all ? "Show fewer" : `Show all ${followers.length}`}
                </button>
              )}
              {rest.length > 0 && (
                <button
                  type="button"
                  className="min-h-10 text-[0.82rem] font-medium text-muted underline-offset-4 hover:text-gold hover:underline focus-visible:text-gold focus-visible:underline"
                  onClick={() => setOthers((x) => !x)}
                  aria-expanded={others}
                  data-testid="season-followers-others"
                >
                  {others
                    ? "Hide seasons in progress"
                    : `Show ${rest.length} season${rest.length === 1 ? "" : "s"} in progress`}
                </button>
              )}
            </div>
            {others && rest.length > 0 && (
              <ul className="divide-y divide-line/60" data-testid="season-followers-progress">
                {rest.map((e, i) => (
                  <Row key={`${e.serviceId}|${e.accountId}|${e.showKey}`} e={e} i={i} many={many} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      {/* Part 2: each followed show's next season, and the New seasons row. */}
      {v && <NewSeasons view={v} />}

      {/* Part 3: shows nobody is watching, gone through in the Forge. */}
      <StaleShowsSection />

      {checked && (
        <p className="mt-2 text-[0.75rem] text-faint" data-testid="season-followers-checked">
          Last read {agoWords(checked)}. Hearth looks every hour
          {v?.checkedAt ? `, and for new seasons once a day (last ${agoWords(v.checkedAt)})` : ""}.
        </p>
      )}
    </section>
  );
}

function Row({ e, i, many }: { e: SeasonFollowEntry; i: number; many: boolean }) {
  const date = e.state === "following" && e.finishedAt ? e.finishedAt : e.lastPlayedAt;
  return (
    <li
      className="sf-in flex flex-wrap items-center gap-x-3 gap-y-0.5 py-2.5"
      style={{ animationDelay: `${Math.min(i, 8) * 30}ms` }}
      data-testid="season-follower"
      data-server={e.serviceId}
    >
      <span
        className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line-strong text-[0.8rem] font-semibold text-gold"
        aria-hidden
      >
        {(e.account.trim()[0] ?? "?").toUpperCase()}
      </span>
      <div className="min-w-0 flex-1 basis-40">
        <p className="truncate text-[0.88rem] text-ink">
          <span className="font-semibold">{e.account}</span>
          <span className="text-muted"> · </span>
          {e.title}
          {e.year ? <span className="text-faint"> ({e.year})</span> : null}
        </p>
        {(many || e.later) && (
          <p className="flex flex-wrap items-center gap-x-2 text-[0.78rem] text-muted">
            {many && (
              <span className="inline-flex items-center gap-1.5">
                <span className={cx("h-1.5 w-1.5 rounded-full", DOT[e.app])} aria-hidden />
                {e.server}
              </span>
            )}
            {e.later && (
              <span>
                {e.later.state === "watching" ? "Now on" : "Stopped in"} season {e.later.season} (
                {e.later.watched} of {e.later.total})
              </span>
            )}
          </p>
        )}
      </div>
      <div className="ml-11 text-[0.82rem] sm:ml-auto sm:text-right">
        <p className={cx("font-medium", e.state === "following" ? "text-ink" : "text-muted")}>
          {seasonFollowWords(e)}
        </p>
        <p className="text-[0.75rem] text-faint">
          <time dateTime={date}>{when(date)}</time>
        </p>
      </div>
    </li>
  );
}
