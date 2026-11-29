import { useQuery } from "@tanstack/react-query";
import { Play } from "lucide-react";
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
  compact = false,
}: {
  type: "movie" | "tv";
  title: string;
  year?: number;
  compact?: boolean;
}) {
  const q = useQuery({
    queryKey: ["recommend-watch", type, title, year],
    queryFn: () =>
      api<{ places: WatchPlace[] }>(
        "GET",
        `/api/recommend/watch?kind=${type === "tv" ? "show" : "movie"}&title=${encodeURIComponent(title)}${year ? `&year=${year}` : ""}`,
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
    </>
  );
}
