import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  Clock,
  Film,
  Library,
  Pause,
  Play,
  PlayCircle,
  Tv,
  Undo2,
} from "lucide-react";
import { api, useWorkspace } from "../../data/api";
import { plexArt } from "../../data/dashboards";
import { appKindOf } from "../command/Diagnostics";
import { WorkspaceFrame, type TabDef } from "../command/WorkspaceFrame";
import { ApproveDialog, useApproveHere } from "../jobs/ApproveHere";
import { Refusal } from "../jobs/Refusal";
import { ToolImage } from "../panels/ToolImage";
import { Skeleton, cx } from "../ui";

/**
 * The Plezy panel (12-12, the owner: "make it look like Plezy inside the panel and less like Plex,
 * so I can control stuff from the Plezy panel"). Your Plex the way Plezy shows it: a backdrop hero,
 * Continue watching with progress, Recently added, the libraries as posters, and a title page with
 * its seasons and episodes. Reads Plex through Hearth (plex-panel.ts); a change, like marking a
 * title watched, is a plan you approve, as everywhere in Hearth.
 */

type Tab = "home" | "libraries";

interface Tile {
  id: string;
  type?: string;
  title: string;
  show?: string;
  showId?: string;
  season?: number;
  episode?: number;
  year?: number;
  thumb?: string;
  poster?: string;
  art?: string;
  logo?: string;
  rating?: string;
  summary?: string;
  tagline?: string;
  duration?: number;
  offset?: number;
  audience?: number;
  watched?: boolean;
  episodes?: number;
  episodesWatched?: number;
}
interface HomeView {
  hero: Tile[];
  continuing: Tile[];
  added: Tile[];
}
interface Card {
  id: string;
  type?: string;
  title: string;
  year?: number;
  thumb?: string;
  watched?: boolean;
  episodes?: number;
  episodesWatched?: number;
  index?: number;
}
interface LibraryView {
  sections: { id: string; title: string; type?: string }[];
  section?: string;
  page: number;
  total: number;
  items: Card[];
}
interface ItemView extends Omit<Tile, "show"> {
  show?: string;
  children: Card[];
  childTiles: Tile[];
}

function usePlex<T>(serviceId: string | undefined, view: string, q: Record<string, string> = {}) {
  const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v)).toString();
  return useQuery({
    queryKey: ["dashboard", serviceId, "plex", view, params],
    queryFn: () =>
      api<T>(
        "GET",
        `/api/services/${encodeURIComponent(serviceId!)}/plex/${view}${params ? `?${params}` : ""}`,
      ),
    enabled: Boolean(serviceId),
    staleTime: 20_000,
    placeholderData: keepPreviousData,
  });
}

const minutes = (ms?: number) => (ms ? Math.max(1, Math.round(ms / 60_000)) : undefined);
const left = (t: Pick<Tile, "duration" | "offset">) =>
  t.duration && t.offset ? minutes(t.duration - t.offset) : undefined;
const progress = (t: Pick<Tile, "duration" | "offset">) =>
  t.duration && t.offset ? Math.min(100, Math.round((t.offset / t.duration) * 100)) : 0;
const epLabel = (t: Pick<Tile, "season" | "episode">) =>
  t.season !== undefined && t.episode !== undefined ? `S${t.season} E${t.episode}` : undefined;

export function PlezyPanel({ onClose }: { onClose: () => void }) {
  const ws = useWorkspace();
  const plexes = (ws.data?.services ?? []).filter((s) => appKindOf(s) === "plex");
  const [chosen, setChosen] = useState<string>();
  const plex = plexes.find((s) => s.id === chosen) ?? plexes[0];
  const [tab, setTab] = useState<Tab>("home");
  const [open, setOpen] = useState<string>();
  const tabs: TabDef<Tab>[] = [
    { id: "home", label: "Home" },
    { id: "libraries", label: "Libraries" },
  ];
  return (
    <WorkspaceFrame
      label="Plezy"
      testId="plezy-panel"
      icon={<ToolImage id="plezy" />}
      title="Plezy"
      subtitle="Your Plex the way Plezy shows it: what to watch next, every library, every episode."
      tabs={tabs}
      tab={tab}
      onTab={(t) => {
        setTab(t);
        setOpen(undefined);
      }}
      onClose={onClose}
      capture={{ panel: "Plezy", tab }}
    >
      {/* Plezy's own look inside the panel: near-black, white type, white pill buttons. */}
      <div className="-m-1 rounded-xl bg-[#0b0b0d] p-3 text-[#f5f5f7] sm:p-4" data-testid="plezy">
        {plexes.length > 1 && (
          <label className="mb-3 flex items-center gap-2 text-[0.8rem] text-[#a1a1aa]">
            Server
            <select
              value={plex?.id}
              onChange={(e) => {
                setChosen(e.target.value);
                setOpen(undefined);
              }}
              className="min-h-9 rounded-full border border-[#3f3f46] bg-[#1c1c20] px-3 text-white"
              data-testid="plezy-server"
            >
              {plexes.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {!plex ? (
          <p className="p-6 text-center text-[0.9rem] text-[#a1a1aa]">
            Add Plex to Hearth first (Settings, Discover): Plezy shows what your Plex has.
          </p>
        ) : open ? (
          <TitlePage serviceId={plex.id} id={open} onBack={() => setOpen(undefined)} />
        ) : tab === "libraries" ? (
          <Libraries serviceId={plex.id} onOpen={setOpen} />
        ) : (
          <Home serviceId={plex.id} onOpen={setOpen} onLibraries={() => setTab("libraries")} />
        )}
      </div>
    </WorkspaceFrame>
  );
}

/** A Plex picture through Hearth, or a quiet block when there is none or it fails. */
function Art({
  serviceId,
  path,
  className,
  alt = "",
  icon,
}: {
  serviceId: string;
  path?: string;
  className?: string;
  alt?: string;
  icon?: "film" | "tv";
}) {
  const [failed, setFailed] = useState(false);
  if (!path || failed)
    return (
      <div
        className={cx("flex items-center justify-center bg-[#1c1c20] text-[#52525b]", className)}
      >
        {icon === "tv" ? <Tv className="h-6 w-6" /> : <Film className="h-6 w-6" />}
      </div>
    );
  return (
    <img
      src={plexArt(serviceId, path)}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      className={cx("object-cover", className)}
    />
  );
}

function SectionTitle({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <h3 className="mt-6 mb-3 flex items-center gap-2 text-[1.15rem] font-medium tracking-tight">
      {icon}
      {children}
    </h3>
  );
}

function Home({
  serviceId,
  onOpen,
  onLibraries,
}: {
  serviceId: string;
  onOpen: (id: string) => void;
  onLibraries: () => void;
}) {
  const q = usePlex<HomeView>(serviceId, "home");
  if (q.isLoading) return <Skeleton className="h-96 rounded-2xl" />;
  if (q.error)
    return (
      <p className="text-[0.86rem] text-amber">Could not read Plex: {(q.error as Error).message}</p>
    );
  const h = q.data!;
  return (
    <div>
      {h.hero.length > 0 && <Hero serviceId={serviceId} items={h.hero} onOpen={onOpen} />}
      {h.continuing.length > 0 && (
        <section aria-label="Continue watching">
          <SectionTitle icon={<PlayCircle className="h-5 w-5" />}>Continue watching</SectionTitle>
          <ul
            className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3"
            data-testid="plezy-continue"
          >
            {h.continuing.slice(0, 8).map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => onOpen(t.showId ?? t.id)}
                  className="group block w-full text-left"
                >
                  <div className="relative overflow-hidden rounded-lg">
                    <Art
                      serviceId={serviceId}
                      path={t.type === "episode" ? t.thumb : (t.art ?? t.thumb)}
                      className="aspect-video w-full transition-transform duration-300 group-hover:scale-[1.03]"
                      icon={t.type === "episode" ? "tv" : "film"}
                    />
                    <div className="absolute inset-x-0 bottom-0 h-1 bg-white/25">
                      <div className="h-full bg-white" style={{ width: `${progress(t)}%` }} />
                    </div>
                  </div>
                  <p className="mt-1.5 truncate text-[0.86rem] font-medium">{t.show ?? t.title}</p>
                  <p className="truncate text-[0.76rem] text-[#a1a1aa]">
                    {[epLabel(t), t.show ? t.title : t.year, left(t) && `${left(t)} min left`]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {h.added.length > 0 && (
        <section aria-label="Recently added">
          <SectionTitle icon={<Clock className="h-5 w-5" />}>
            <button type="button" onClick={onLibraries} className="hover:underline">
              Recently added
            </button>
          </SectionTitle>
          <PosterGrid serviceId={serviceId} items={h.added.slice(0, 16)} onOpen={onOpen} />
        </section>
      )}
    </div>
  );
}

/** Plezy's hero: a backdrop, the title's logo or name, its facts and a white pill button. */
function Hero({
  serviceId,
  items,
  onOpen,
}: {
  serviceId: string;
  items: Tile[];
  onOpen: (id: string) => void;
}) {
  const [i, setI] = useState(0);
  // It moves on by itself unless paused or the reader asked for less motion.
  const [paused, setPaused] = useState(
    () =>
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    if (paused || items.length < 2) return;
    const t = window.setInterval(() => setI((x) => (x + 1) % items.length), 8000);
    return () => window.clearInterval(t);
  }, [paused, items.length]);
  const t = items[i % items.length]!;
  const facts = [
    t.type === "episode" || t.type === "show" ? "TV Show" : "Movie",
    t.rating,
    t.year,
  ].filter(Boolean);
  const mins = left(t);
  return (
    <section
      aria-label="Featured"
      aria-roledescription="carousel"
      className="relative overflow-hidden rounded-2xl"
      data-testid="plezy-hero"
    >
      <Art serviceId={serviceId} path={t.art} className="aspect-[16/8] w-full min-h-72" />
      <div className="absolute inset-0 bg-gradient-to-t from-[#0b0b0d] via-[#0b0b0d]/40 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-3 p-5 text-center">
        {t.logo ? (
          <Art
            serviceId={serviceId}
            path={t.logo}
            alt={t.show ?? t.title}
            className="max-h-24 w-auto max-w-[70%] !object-contain"
          />
        ) : (
          <h2 className="text-[clamp(1.8rem,5vw,3.4rem)] leading-none font-semibold tracking-tight drop-shadow-lg">
            {t.show ?? t.title}
          </h2>
        )}
        <p className="text-[0.84rem] text-[#e4e4e7]">{facts.join(" · ")}</p>
        <button
          type="button"
          onClick={() => onOpen(t.showId ?? t.id)}
          className="inline-flex min-h-11 items-center gap-2.5 rounded-full bg-white px-6 text-[0.9rem] font-semibold text-black transition-transform active:scale-[0.97]"
          data-testid="plezy-hero-open"
        >
          <Play className="h-4 w-4 fill-black" />
          {mins ? (
            <>
              <span className="h-1 w-10 overflow-hidden rounded-full bg-black/20">
                <span className="block h-full bg-black" style={{ width: `${progress(t)}%` }} />
              </span>
              {mins} min left
            </>
          ) : (
            "See it"
          )}
        </button>
        {t.summary && (
          <p className="line-clamp-2 max-w-xl text-[0.82rem] text-[#d4d4d8]">
            {epLabel(t) && <b className="text-white">{epLabel(t)}: </b>}
            {t.summary}
          </p>
        )}
        {items.length > 1 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPaused((p) => !p)}
              aria-label={paused ? "Play the featured titles" : "Pause the featured titles"}
              className="grid h-9 w-9 place-items-center rounded-full text-white/90 hover:bg-white/10"
            >
              {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
            </button>
            {items.map((x, n) => (
              <button
                key={x.id}
                type="button"
                onClick={() => setI(n)}
                aria-label={`Show ${x.show ?? x.title}`}
                aria-current={n === i % items.length}
                className="grid h-9 w-5 place-items-center"
              >
                <span
                  className={cx(
                    "h-1.5 rounded-full bg-white transition-all",
                    n === i % items.length ? "w-5" : "w-1.5 opacity-50",
                  )}
                />
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/** Posters that wrap (no sideways scrolling), with Plezy's unwatched-count badge. */
function PosterGrid({
  serviceId,
  items,
  onOpen,
}: {
  serviceId: string;
  items: (Card | Tile)[];
  onOpen: (id: string) => void;
}) {
  return (
    <ul
      className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-3"
      data-testid="plezy-posters"
    >
      {items.map((t) => {
        const unwatched =
          t.episodes !== undefined ? t.episodes - (t.episodesWatched ?? 0) : undefined;
        const poster = "poster" in t && t.poster ? t.poster : t.thumb;
        const showLike = t.type === "show" || t.type === "season" || t.type === "episode";
        return (
          <li key={t.id}>
            <button
              type="button"
              onClick={() => onOpen("showId" in t && t.showId ? t.showId : t.id)}
              className="group block w-full text-left"
              data-testid="plezy-poster"
            >
              <div className="relative overflow-hidden rounded-lg">
                <Art
                  serviceId={serviceId}
                  path={poster}
                  alt=""
                  className="aspect-[2/3] w-full transition-transform duration-300 group-hover:scale-[1.03]"
                  icon={showLike ? "tv" : "film"}
                />
                {unwatched !== undefined && unwatched > 0 ? (
                  <span className="absolute top-1.5 right-1.5 grid min-w-6 place-items-center rounded-full bg-white px-1.5 text-[0.7rem] font-bold text-black">
                    {unwatched}
                  </span>
                ) : t.watched ? (
                  <span
                    className="absolute top-1.5 right-1.5 grid h-6 w-6 place-items-center rounded-full bg-white text-black"
                    aria-label="Watched"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </span>
                ) : null}
              </div>
              <p className="mt-1.5 truncate text-[0.82rem] font-medium">
                {"show" in t && t.show ? t.show : t.title}
              </p>
              {t.year && <p className="text-[0.74rem] text-[#a1a1aa]">{t.year}</p>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Libraries({ serviceId, onOpen }: { serviceId: string; onOpen: (id: string) => void }) {
  const [section, setSection] = useState<string>();
  const [page, setPage] = useState(1);
  const [unwatched, setUnwatched] = useState(false);
  const q = usePlex<LibraryView>(serviceId, "library", {
    ...(section ? { section } : {}),
    page: String(page),
    ...(unwatched ? { filter: "unwatched" } : {}),
  });
  const v = q.data;
  const current = v?.section ?? section;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Libraries">
        <Library className="h-5 w-5 text-[#a1a1aa]" aria-hidden />
        {(v?.sections ?? []).map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => {
              setSection(s.id);
              setPage(1);
            }}
            aria-pressed={s.id === current}
            className={cx(
              "min-h-9 rounded-full px-4 text-[0.84rem] transition-colors",
              s.id === current
                ? "bg-white text-black"
                : "bg-[#1c1c20] text-[#e4e4e7] hover:bg-[#27272a]",
            )}
          >
            {s.title}
          </button>
        ))}
        <button
          type="button"
          onClick={() => {
            setUnwatched((u) => !u);
            setPage(1);
          }}
          aria-pressed={unwatched}
          className={cx(
            "min-h-9 rounded-full border px-4 text-[0.8rem]",
            unwatched
              ? "border-white text-white"
              : "border-[#3f3f46] text-[#a1a1aa] hover:text-white",
          )}
        >
          Unwatched only
        </button>
      </div>
      {q.isLoading && !v ? (
        <Skeleton className="h-80 rounded-xl" />
      ) : q.error ? (
        <p className="text-[0.86rem] text-amber">
          Could not read Plex: {(q.error as Error).message}
        </p>
      ) : !v?.items.length ? (
        <p className="text-[0.86rem] text-[#a1a1aa]">Nothing here yet.</p>
      ) : (
        <>
          <PosterGrid serviceId={serviceId} items={v.items} onOpen={onOpen} />
          <div className="flex items-center justify-between text-[0.8rem] text-[#a1a1aa]">
            <span>
              {v.total} {v.total === 1 ? "title" : "titles"}
            </span>
            <span className="flex gap-2">
              {page > 1 && (
                <button
                  type="button"
                  onClick={() => setPage(page - 1)}
                  className="min-h-9 rounded-full bg-[#1c1c20] px-4 text-white"
                >
                  Previous
                </button>
              )}
              {page * 60 < v.total && (
                <button
                  type="button"
                  onClick={() => setPage(page + 1)}
                  className="min-h-9 rounded-full bg-white px-4 font-medium text-black"
                >
                  Next page
                </button>
              )}
            </span>
          </div>
        </>
      )}
    </div>
  );
}

function TitlePage({
  serviceId,
  id,
  onBack,
}: {
  serviceId: string;
  id: string;
  onBack: () => void;
}) {
  const q = usePlex<ItemView>(serviceId, "item", { id });
  const act = useApproveHere(serviceId, "From the Plezy panel.");
  const t = q.data;
  const seasons = t?.type === "show" ? t.childTiles.filter((c) => c.type === "season") : [];
  const [season, setSeason] = useState<string>();
  const firstUnwatched = seasons.find((s) => !s.watched) ?? seasons[0];
  const seasonId = season ?? firstUnwatched?.id;
  const episodes = usePlex<ItemView>(t?.type === "show" ? serviceId : undefined, "item", {
    ...(seasonId ? { id: seasonId } : {}),
  });
  if (q.isLoading) return <Skeleton className="h-96 rounded-2xl" />;
  if (q.error || !t)
    return (
      <div className="space-y-3">
        <BackButton onBack={onBack} />
        <p className="text-[0.86rem] text-amber">
          Could not read this title: {(q.error as Error)?.message}
        </p>
      </div>
    );
  const mins = minutes(t.duration);
  const facts = [
    t.year,
    t.rating,
    mins && (mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`),
    t.audience !== undefined && `${Math.round(t.audience * 10)}%`,
  ].filter(Boolean) as (string | number)[];
  const unwatched = t.episodes !== undefined ? t.episodes - (t.episodesWatched ?? 0) : undefined;
  return (
    <article className="space-y-5" aria-label={t.title} data-testid="plezy-title">
      <ApproveDialog c={act} />
      <div className="relative overflow-hidden rounded-2xl">
        <Art serviceId={serviceId} path={t.art} className="aspect-[16/7] w-full min-h-64" />
        <div className="absolute inset-0 bg-gradient-to-t from-[#0b0b0d] via-[#0b0b0d]/30 to-transparent" />
        <div className="absolute top-3 left-3">
          <BackButton onBack={onBack} />
        </div>
        <div className="absolute inset-x-0 bottom-0 space-y-3 p-5">
          {t.logo ? (
            <Art
              serviceId={serviceId}
              path={t.logo}
              alt={t.title}
              className="max-h-24 w-auto max-w-[60%] !object-contain"
            />
          ) : (
            <h2 className="text-[clamp(1.8rem,4.5vw,3rem)] leading-none font-semibold tracking-tight">
              {t.title}
            </h2>
          )}
          <div className="flex flex-wrap gap-2">
            {facts.map((f) => (
              <span
                key={String(f)}
                className="rounded-full bg-white/10 px-3 py-1 text-[0.78rem] backdrop-blur"
              >
                {f}
              </span>
            ))}
            {unwatched !== undefined && unwatched > 0 && (
              <span className="rounded-full bg-white/10 px-3 py-1 text-[0.78rem] backdrop-blur">
                {unwatched} unwatched
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={act.busy}
          onClick={() =>
            void act.propose(
              "app-plex-control",
              { op: t.watched ? "unwatched" : "watched", ratingKey: t.id },
              `Mark ${t.title} ${t.watched ? "unwatched" : "watched"}`,
            )
          }
          className={cx(
            "inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-[0.88rem] font-semibold transition-transform active:scale-[0.97]",
            t.watched ? "bg-[#1c1c20] text-white" : "bg-white text-black",
          )}
          data-testid="plezy-mark"
        >
          {t.watched ? <Undo2 className="h-4 w-4" /> : <Check className="h-4 w-4" />}
          {t.watched ? "Mark unwatched" : "Mark watched"}
        </button>
      </div>
      <Refusal reason={act.error} />
      {(t.tagline || t.summary) && (
        <section aria-label="Overview" className="space-y-2">
          <h3 className="text-[1.1rem] font-medium">Overview</h3>
          {t.tagline && <p className="text-[0.88rem] text-[#e4e4e7] italic">{t.tagline}</p>}
          {t.summary && (
            <p className="max-w-3xl text-[0.9rem] leading-relaxed text-[#d4d4d8]">{t.summary}</p>
          )}
        </section>
      )}
      {seasons.length > 0 && (
        <section aria-label="Episodes" className="space-y-3" data-testid="plezy-episodes">
          <h3 className="text-[1.1rem] font-medium">Episodes</h3>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Seasons">
            {seasons.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSeason(s.id)}
                aria-pressed={s.id === seasonId}
                className={cx(
                  "min-h-9 rounded-full px-4 text-[0.84rem]",
                  s.id === seasonId
                    ? "bg-white text-black"
                    : "bg-[#1c1c20] text-[#e4e4e7] hover:bg-[#27272a]",
                )}
              >
                {s.title}
              </button>
            ))}
          </div>
          {episodes.isLoading && !episodes.data ? (
            <Skeleton className="h-40 rounded-xl" />
          ) : (
            <ul className="space-y-3">
              {(episodes.data?.childTiles ?? []).map((e) => (
                <li key={e.id} className="flex gap-3" data-testid="plezy-episode">
                  <div className="relative w-40 shrink-0 overflow-hidden rounded-lg sm:w-48">
                    <Art
                      serviceId={serviceId}
                      path={e.thumb}
                      className="aspect-video w-full"
                      icon="tv"
                    />
                    {progress(e) > 0 && (
                      <div className="absolute inset-x-0 bottom-0 h-1 bg-white/25">
                        <div className="h-full bg-white" style={{ width: `${progress(e)}%` }} />
                      </div>
                    )}
                    {e.watched && (
                      <span
                        className="absolute top-1.5 right-1.5 grid h-6 w-6 place-items-center rounded-full bg-white text-black"
                        aria-label="Watched"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="text-[0.9rem] font-medium">
                      <span className="text-[#a1a1aa]">E{e.episode ?? "?"}</span> {e.title}
                    </p>
                    {minutes(e.duration) && (
                      <p className="text-[0.76rem] text-[#a1a1aa]">{minutes(e.duration)}m</p>
                    )}
                    {e.summary && (
                      <p className="mt-1 line-clamp-2 text-[0.8rem] text-[#d4d4d8]">{e.summary}</p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </article>
  );
}

function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <button
      type="button"
      onClick={onBack}
      aria-label="Back"
      className="grid h-10 w-10 place-items-center rounded-full bg-black/55 text-white backdrop-blur hover:bg-black/75"
    >
      <ArrowLeft className="h-5 w-5" />
    </button>
  );
}
