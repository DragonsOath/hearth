import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { useWorkspace } from "../../data/api";
import { appKindOf } from "../command/Diagnostics";
import { TitleSheet } from "../dashboards/seerr/DiscoverRows";
import { useSeerrView, type SearchResult } from "../dashboards/seerr/data";
import { usePremieres } from "../../data/premieres";
import { ApproveDialog, useApproveHere } from "../jobs/ApproveHere";
import { Skeleton } from "../ui";
import { findPremiere, PremiereSheet } from "./PremiereSheet";

/**
 * A poster on Plex's, Jellyfin's or Emby's Home opens the same window as a poster in Seerr
 * (12-07, the owner: "make that the same kind of pop up for clicking on a poster on Plex,
 * Jellyfin or Emby"): banner, trailer, ratings, cast, More like this, and Watch, since it is in
 * the library. The title is found in Seerr by its name, year and kind; an episode opens its show.
 */

export interface OpenHint {
  title: string;
  year?: number;
  kind?: "movie" | "tv";
}

/** The Seerr this Hearth has, if any: the window is Seerr's, so without one posters stay still. */
export function useSeerrId(): string | undefined {
  const ws = useWorkspace().data;
  return (ws?.services ?? []).find((s) => appKindOf(s) === "seerr")?.id;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * Plex names some titles with a bracket: "The Goldbergs (2013)" is the 2013 show (the year is a
 * hint), "Ghosts (US)" the American one (a country tag Seerr leaves out).
 */
export function cleanHint(h: OpenHint): OpenHint {
  let title = h.title.trim();
  let year = h.year;
  for (;;) {
    const m = /^(.*\S)\s*\(([^()]{1,6})\)$/.exec(title);
    if (!m) break;
    if (/^\d{4}$/.test(m[2]!)) year ??= Number(m[2]);
    else if (!/^[A-Za-z]{2,3}$/.test(m[2]!)) break;
    title = m[1]!;
  }
  return { ...h, title, ...(year ? { year } : {}) };
}

/** The best of Seerr's search results for a title, or none when nothing is close enough. */
export function pickMatch(results: SearchResult[], hint: OpenHint): SearchResult | undefined {
  const h = cleanHint(hint);
  const want = norm(h.title);
  let best: { r: SearchResult; score: number } | undefined;
  for (const r of results) {
    const name = norm(r.title);
    // The same name or nothing: a near name with the right year is often another title.
    if (name !== want) continue;
    let score = 4;
    if (h.year && r.year) score += r.year === h.year ? 3 : Math.abs(r.year - h.year) === 1 ? 1 : -2;
    if (h.kind && r.mediaType === h.kind) score += 1;
    if (!best || score > best.score) best = { r, score };
  }
  return best && best.score >= 3 ? best.r : undefined;
}

/** A small window while Seerr is asked, or when it doesn't know the title. */
function Waiting({
  hint,
  missing,
  onClose,
}: {
  hint: OpenHint;
  missing: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={hint.title}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) ref.current?.close();
      }}
      className="m-auto w-[min(26rem,calc(100vw-1.5rem))] rounded-2xl border border-line-strong bg-panel p-5 text-ink shadow-2xl backdrop:bg-black/75 backdrop:backdrop-blur-sm"
      data-testid="open-title-waiting"
    >
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-display text-[1.2rem] leading-tight">{cleanHint(hint).title}</h2>
        <button
          type="button"
          aria-label="Close"
          onClick={() => ref.current?.close()}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted hover:bg-raised hover:text-ink"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      {missing ? (
        <p className="mt-2 text-[0.88rem] text-muted" data-testid="open-title-missing">
          Seerr couldn&apos;t find this title, so there are no details to show.
        </p>
      ) : (
        <Skeleton className="mt-3 h-16" />
      )}
    </dialog>
  );
}

/** Opens one library title in Seerr's window. */
export function OpenTitle({
  seerr,
  hint,
  onClose,
}: {
  seerr: string;
  hint: OpenHint;
  onClose: () => void;
}) {
  const h = cleanHint(hint);
  const q = useSeerrView<{ results: SearchResult[] }>(
    seerr,
    "search",
    { query: h.title },
    true,
    10 * 60_000,
  );
  const act = useApproveHere(seerr, "From a poster on the media server's Home.");
  // A personal video given its details in Studio (12-11): Seerr only knows published films, so
  // Studio's own window opens instead, with its poster, story, cast and trailer.
  const studio = usePremieres().data;
  const premiere = hint.kind !== "tv" && studio ? findPremiere(studio.videos, h.title) : undefined;
  const match = q.data ? pickMatch(q.data.results, hint) : undefined;
  if (premiere) return <PremiereSheet video={premiere} people={studio!.people} onClose={onClose} />;
  return (
    <>
      {match ? (
        <TitleSheet
          key={`${match.mediaType}:${match.tmdbId}`}
          serviceId={seerr}
          r={match}
          have
          act={act}
          onClose={onClose}
        />
      ) : (
        <Waiting hint={hint} missing={!q.isLoading} onClose={onClose} />
      )}
      <ApproveDialog c={act} />
    </>
  );
}
