import { useEffect, useRef, useState } from "react";
import { Play, X } from "lucide-react";
import {
  premiereProfile,
  type PremiereDetails,
  type PremierePerson,
  type PremiereVideo,
} from "@dragon-control/core";
import {
  frameSrc,
  personSrc,
  trailerSrc,
  usePremiereFrames,
  usePremiereTrailer,
  usePremiereWatched,
} from "../../data/premieres";
import { WatchLinks } from "../dashboards/seerr/WatchLinks";
import { Poster } from "../premieres/Poster";
import { usePosterArt } from "../premieres/PosterDesigns";

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** The Studio video with this title, if one was given its details in Studio. */
export function findPremiere(
  videos: PremiereVideo[],
  title: string,
): (PremiereVideo & { details: PremiereDetails }) | undefined {
  const want = norm(title);
  return videos.find(
    (v): v is PremiereVideo & { details: PremiereDetails } =>
      Boolean(v.details?.title) && norm(v.details!.title) === want,
  );
}

const runtime = (sec?: number) => {
  if (!sec) return undefined;
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : m ? `${m}m` : `${Math.round(sec)}s`;
};

/**
 * A personal video's own window (12-11), for a poster on the media server's Home that Seerr
 * can't know (it only knows published films): what was set for it in Studio, the poster as
 * designed there, the story, the cast with their photos, the trailer, and Watch.
 */
export function PremiereSheet({
  video,
  people,
  onClose,
}: {
  video: PremiereVideo & { details: PremiereDetails };
  people: PremierePerson[];
  onClose: () => void;
}) {
  const d = video.details;
  const profile = premiereProfile(d.profile);
  const frames = usePremiereFrames(video.id);
  const plan = usePremiereWatched(video.id).data?.watched?.poster;
  const art = usePosterArt(video.id, d, people, frames.data, plan).art;
  const trailer = usePremiereTrailer(video.id).data;
  const [playing, setPlaying] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dlg = ref.current;
    if (dlg && !dlg.open) dlg.showModal();
  }, []);
  const style = d.posterStyle ?? "legend";
  const poster = art[style];
  const still = d.posterFrame !== undefined ? frameSrc(video.id, d.posterFrame) : undefined;
  const cast = d.cast
    .map((c) => ({ c, p: people.find((p) => p.id === c.personId) }))
    .filter((x): x is { c: (typeof d.cast)[number]; p: PremierePerson } => Boolean(x.p));
  const maker = d.maker
    ? people.find((p) => p.name.trim().toLowerCase() === d.maker!.trim().toLowerCase())
    : undefined;
  const year = d.date ? Number(d.date.slice(0, 4)) : undefined;
  const facts = [year, runtime(frames.data?.durationSec), profile.name].filter(Boolean).join(" · ");
  return (
    <dialog
      ref={ref}
      aria-label={d.title}
      onClose={onClose}
      onCancel={(e) => {
        // Escape over the playing trailer closes the trailer, not the window.
        if (playing) {
          e.preventDefault();
          setPlaying(false);
        }
      }}
      onClick={(e) => {
        if (e.target === ref.current) ref.current?.close();
      }}
      className="m-auto max-h-[min(92vh,60rem)] w-[min(52rem,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl border border-line-strong bg-panel p-0 text-ink shadow-2xl backdrop:bg-black/75 backdrop:backdrop-blur-sm"
      data-testid="premiere-sheet"
    >
      <div className="relative">
        {still && (
          <div className="absolute inset-x-0 top-0 h-56 overflow-hidden" aria-hidden>
            <img src={still} alt="" className="h-full w-full object-cover opacity-50 blur-[2px]" />
            <div className="absolute inset-0 bg-gradient-to-b from-transparent to-panel" />
          </div>
        )}
        <button
          type="button"
          aria-label="Close"
          onClick={() => ref.current?.close()}
          className="absolute top-3 right-3 z-10 grid h-9 w-9 place-items-center rounded-full bg-black/50 text-ink hover:bg-black/70"
        >
          <X className="h-4 w-4" />
        </button>
        <div className="relative flex flex-wrap items-end gap-5 px-5 pt-24">
          <div className="w-36 shrink-0 overflow-hidden rounded-lg shadow-xl">
            {poster ? (
              <img src={poster} alt={`Poster: ${d.title}`} className="aspect-[2/3] w-full" />
            ) : (
              <Poster details={d} people={people} src={still} />
            )}
          </div>
          <div className="min-w-0 flex-1 pb-1">
            <p className="text-[0.72rem] font-semibold tracking-widest text-faint uppercase">
              {profile.name}
            </p>
            <h2 className="font-display text-[1.7rem] leading-tight">{d.title}</h2>
            {d.tagline && <p className="mt-0.5 text-[0.9rem] text-muted italic">{d.tagline}</p>}
            {facts && <p className="mt-1 text-[0.82rem] text-faint">{facts}</p>}
          </div>
        </div>
      </div>

      <div className="space-y-5 px-5 pt-4 pb-5">
        <div className="flex flex-wrap items-center gap-2">
          {trailer?.state === "ready" && (
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-gold px-4 text-[0.86rem] font-semibold text-bg hover:bg-gold-bright"
            >
              <Play className="h-4 w-4" aria-hidden /> {playing ? "Hide trailer" : "Watch trailer"}
            </button>
          )}
          <WatchLinks type="movie" title={d.title} {...(year ? { year } : {})} />
        </div>
        {playing && trailer?.state === "ready" && (
          <video
            src={trailerSrc(video.id, trailer)}
            controls
            autoPlay
            className="w-full rounded-lg bg-black"
            data-testid="trailer-player"
          />
        )}
        {d.description && (
          <p className="text-[0.92rem] leading-relaxed text-ink">{d.description}</p>
        )}
        {d.maker && (
          <p className="text-[0.84rem]">
            <span className="text-faint">{profile.maker} </span>
            <span className="text-ink">{d.maker}</span>
          </p>
        )}
        {(cast.length > 0 || maker) && (
          <div>
            <p className="mb-2 text-[0.74rem] font-semibold tracking-widest text-faint uppercase">
              {profile.cast}
            </p>
            <ul className="flex flex-wrap gap-4">
              {cast.map(({ c, p }) => (
                <Bubble key={p.id} person={p} line={c.role || profile.cast} />
              ))}
              {maker && !cast.some(({ p }) => p.id === maker.id) && (
                <Bubble person={maker} name={d.maker!} line={profile.maker} />
              )}
            </ul>
          </div>
        )}
      </div>
    </dialog>
  );
}

function Bubble({ person, name, line }: { person: PremierePerson; name?: string; line: string }) {
  const src = personSrc(person);
  const shown = name ?? person.name;
  return (
    <li className="w-20 text-center">
      {src ? (
        <img src={src} alt="" className="mx-auto h-20 w-20 rounded-full object-cover" />
      ) : (
        <span className="mx-auto grid h-20 w-20 place-items-center rounded-full bg-raised text-[1.4rem] font-semibold text-faint">
          {shown.slice(0, 1).toUpperCase()}
        </span>
      )}
      <p className="mt-1 truncate text-[0.78rem] font-semibold text-ink">{shown}</p>
      <p className="truncate text-[0.72rem] text-faint">{line}</p>
    </li>
  );
}
