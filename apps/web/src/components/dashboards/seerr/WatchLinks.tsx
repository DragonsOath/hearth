import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { Play, Plus, Tv } from "lucide-react";
import { platformOf, type PlayerPlatform } from "@dragon-control/core";
import { api } from "../../../data/api";
import { Skeleton } from "../../ui";

/** Where a title you have can be watched (server: /api/recommend/watch). */
interface WatchPlace {
  serviceId: string;
  server: string;
  app: "plex" | "jellyfin" | "emby";
  url: string;
  watched: boolean;
  /** A show: the episode the link opens (where you left off, else the first). */
  episode?: {
    season: number;
    episode: number;
    title?: string;
    how: "resume" | "next" | "start";
  };
}
/** A player added in Settings > Players (server: recommend/players.ts). */
interface PlayerLink {
  playerId: string;
  name: string;
  label: string;
  url?: string;
  /** Kodi: Hearth asks it to play this. */
  play?: { season?: number; episode?: number };
  platforms: PlayerPlatform[];
  serviceId?: string;
}
const here = (): PlayerPlatform | undefined =>
  typeof navigator === "undefined"
    ? undefined
    : platformOf(navigator.userAgent, (navigator.maxTouchPoints ?? 0) > 1);

const APP_NAME = { plex: "Plex", jellyfin: "Jellyfin", emby: "Emby" } as const;
const HOW = { resume: "Resume", next: "Watch", start: "Start" } as const;
const code = (s: number, e: number) =>
  `S${String(s).padStart(2, "0")}E${String(e).padStart(2, "0")}`;

/**
 * Watch it (Curator, the owner 11-24): one button per server that has the title, opening it in
 * that app. Plex opens in Plex's own app (app.plex.tv), Jellyfin and Emby at their address.
 * A show opens at the episode you left off on, else its first (11-28). `compact` is the smaller
 * button for a request card, saying nothing when no server has it.
 */
export function WatchLinks({
  type,
  title,
  year,
  tmdbId,
  compact = false,
}: {
  type: "movie" | "tv";
  title: string;
  year?: number;
  /** Lets players that find titles by TMDB (Plezy, Infuse) open it too. */
  tmdbId?: number;
  compact?: boolean;
}) {
  const q = useQuery({
    queryKey: ["recommend-watch", type, title, year, tmdbId],
    queryFn: () =>
      api<{ places: WatchPlace[]; players?: PlayerLink[] }>(
        "GET",
        `/api/recommend/watch?kind=${type === "tv" ? "show" : "movie"}&title=${encodeURIComponent(title)}${year ? `&year=${year}` : ""}${tmdbId ? `&tmdb=${tmdbId}` : ""}`,
      ),
    staleTime: 5 * 60_000,
  });
  if (q.isLoading) return <Skeleton className={compact ? "h-9 w-36" : "h-10 w-40"} />;
  const places = q.data?.places ?? [];
  if (!places.length && compact) return null;
  if (!places.length)
    return (
      <p className="self-center text-[0.8rem] text-muted" data-testid="watch-none">
        In your library. Hearth couldn&apos;t find it by name on your Plex, Jellyfin or Emby to link
        to it.
      </p>
    );
  const many = new Set(places.map((p) => p.app)).size < places.length;
  const device = here();
  const players = (q.data?.players ?? []).filter(
    (p) => !p.platforms.length || !device || p.platforms.includes(device),
  );
  const size = compact ? "min-h-9 px-3 text-[0.8rem] " : "min-h-11 px-4 text-[0.88rem] ";
  return (
    <>
      {places.map((p, i) => (
        <a
          key={p.serviceId}
          href={p.url}
          target="_blank"
          rel="noopener noreferrer"
          className={
            (compact ? "min-h-9 px-3 text-[0.8rem] " : "min-h-11 px-4 text-[0.88rem] ") +
            (i === 0
              ? "inline-flex max-w-full items-center gap-2 rounded-lg bg-gold font-semibold text-bg hover:brightness-110"
              : "inline-flex max-w-full items-center gap-2 rounded-lg border border-line-strong text-ink hover:border-gold")
          }
          title={
            p.episode
              ? `${code(p.episode.season, p.episode.episode)}${p.episode.title ? ` · ${p.episode.title}` : ""}`
              : undefined
          }
          data-testid="watch-link"
        >
          <Play className="h-4 w-4 shrink-0" fill="currentColor" aria-hidden />
          <span className="truncate">
            {p.episode
              ? `${HOW[p.episode.how]} ${code(p.episode.season, p.episode.episode)} on ${APP_NAME[p.app]}`
              : `Watch on ${APP_NAME[p.app]}`}
            {many ? ` (${p.server})` : ""}
          </span>
          {!p.episode && p.watched && <span className="text-[0.72rem] opacity-75">· seen</span>}
        </a>
      ))}
      {players.map((p) =>
        p.url ? (
          <a
            key={p.playerId + (p.serviceId ?? "")}
            href={p.url}
            // An app's own link (plezy://) opens the app; a web one gets its own tab.
            {...(/^https?:/i.test(p.url) ? { target: "_blank", rel: "noopener noreferrer" } : {})}
            className={
              size +
              "inline-flex max-w-full items-center gap-2 rounded-lg border border-line-strong text-ink hover:border-gold"
            }
            data-testid="player-link"
          >
            <Play className="h-4 w-4 shrink-0" aria-hidden />
            <span className="truncate">{p.label}</span>
          </a>
        ) : (
          <KodiButton
            key={p.playerId}
            player={p}
            className={size}
            title={{ kind: type === "tv" ? "show" : "movie", title, year, tmdbId }}
          />
        ),
      )}
      {!compact && (
        <Link
          to="/settings#players"
          className="inline-flex min-h-11 items-center gap-1.5 self-center px-1 text-[0.8rem] text-muted hover:text-gold"
          data-testid="players-settings-link"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          {players.length ? "Players" : "Add a player, like Plezy or Infuse"}
        </Link>
      )}
    </>
  );
}

/** Kodi has no link: Hearth asks the Kodi box to play it, and says what happened. */
function KodiButton({
  player,
  className,
  title,
}: {
  player: PlayerLink;
  className: string;
  title: { kind: "movie" | "show"; title: string; year?: number; tmdbId?: number };
}) {
  const play = useMutation({
    mutationFn: () =>
      api<{ played: string }>("POST", `/api/players/${encodeURIComponent(player.playerId)}/play`, {
        kind: title.kind,
        title: title.title,
        ...(title.year ? { year: title.year } : {}),
        ...(title.tmdbId ? { tmdb: title.tmdbId } : {}),
        ...player.play,
      }),
  });
  return (
    <span className="inline-flex max-w-full flex-col gap-1">
      <button
        type="button"
        onClick={() => play.mutate()}
        disabled={play.isPending}
        className={
          className +
          "inline-flex max-w-full items-center gap-2 rounded-lg border border-line-strong text-ink hover:border-gold disabled:opacity-60"
        }
        data-testid="player-play"
      >
        <Tv className="h-4 w-4 shrink-0" aria-hidden />
        <span className="truncate">
          {play.isPending ? `Starting on ${player.name}…` : player.label}
        </span>
      </button>
      {(play.isSuccess || play.isError) && (
        <span
          role="status"
          className={"text-[0.75rem] " + (play.isError ? "text-warn" : "text-muted")}
          data-testid="player-play-status"
        >
          {play.isError
            ? play.error instanceof Error
              ? play.error.message
              : `${player.name} didn't start it.`
            : `Playing ${play.data.played} on ${player.name}.`}
        </span>
      )}
    </span>
  );
}
