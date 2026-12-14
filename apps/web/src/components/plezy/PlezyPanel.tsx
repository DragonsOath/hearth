import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  Clock,
  ExternalLink,
  Film,
  Layers,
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
import { OpenTitle, useSeerrId, type OpenHint } from "../homeRows/OpenTitle";
import { ApproveDialog, useApproveHere } from "../jobs/ApproveHere";
import { Refusal } from "../jobs/Refusal";
import { ToolImage } from "../panels/ToolImage";
import { Skeleton, cx } from "../ui";
import { THEMES, themeVars, usePlezyPrefs, type PlezyPrefs, type ThemeId } from "./plezyPrefs";

/**
 * The Screening Room (12-12, renamed 12-14: the Plezy name and logo are edde746's trademark, so
 * Hearth shows neither). Your Plex as a player app shows it: a backdrop hero,
 * Continue watching with progress, Recently added, the libraries and their collections as posters,
 * and a title page with its seasons and episodes. 12-13: a film opens the same window as a poster
 * on Plex's Home (banner, trailer, cast); Play and the panel's icon open the player app
 * itself (plezy://); and Settings holds the panel's own General and Appearance.
 * Reads Plex through Hearth (plex-panel.ts); a change, like marking a title watched, is a plan you
 * approve, as everywhere in Hearth.
 */

type Tab = "home" | "libraries" | "collections" | "settings";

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
  seasonPoster?: string;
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
  count?: number;
}
interface HomeView {
  hero: Tile[];
  continuing: Tile[];
  added: Tile[];
  server?: string;
}
interface LibraryView {
  sections: { id: string; title: string; type?: string }[];
  section?: string;
  page: number;
  total: number;
  items: Tile[];
}
interface CollectionsView {
  sections: { id: string; title: string; type?: string }[];
  section?: string;
  items: (Tile & { count: number; smart: boolean })[];
}
interface CollectionView {
  id: string;
  title: string;
  summary?: string;
  art?: string;
  items: Tile[];
  server?: string;
}
interface ItemView extends Tile {
  children: Tile[];
  childTiles: Tile[];
  server?: string;
}

/** What opening a title needs: its id, and for a film the name and year the window looks up. */
type Opener = Pick<Tile, "id" | "type" | "title" | "year"> & { showId?: string };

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

/** The player app's own link to play one title on this device (lib/services/deep_links/deep_link.dart). */
export function plezyPlay(server: string | undefined, id: string, next = false) {
  if (!server) return undefined;
  const q = new URLSearchParams({ server, id, ...(next ? { mode: "next" } : {}) });
  return `plezy://play?${q.toString()}`;
}
const PLEZY_OPEN = "plezy://open";

const CARD_MIN = { compact: "7rem", normal: "8.5rem", comfortable: "10.5rem" } as const;
const WIDE_MIN = { compact: "12rem", normal: "14rem", comfortable: "17rem" } as const;
const GAP = { tight: "0.5rem", normal: "0.75rem", spacious: "1.25rem" } as const;

/** The panel's look and behavior settings, read by every part of it. */
interface Look {
  prefs: PlezyPrefs;
  /** Hover zoom, only with full effects. */
  zoom: string;
}
const lookOf = (prefs: PlezyPrefs): Look => ({
  prefs,
  zoom:
    prefs.effects === "full" ? "transition-transform duration-300 group-hover:scale-[1.03]" : "",
});

function usePrefersLight() {
  const [light, setLight] = useState(
    () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: light)").matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const m = matchMedia("(prefers-color-scheme: light)");
    const on = () => setLight(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return light;
}

export function PlezyPanel({ onClose }: { onClose: () => void }) {
  const ws = useWorkspace();
  const plexes = (ws.data?.services ?? []).filter((s) => appKindOf(s) === "plex");
  const [chosen, setChosen] = useState<string>();
  const plex = plexes.find((s) => s.id === chosen) ?? plexes[0];
  const [prefs, setPrefs] = usePlezyPrefs();
  const [tab, setTab] = useState<Tab>(prefs.start);
  const [open, setOpen] = useState<string>();
  const [collection, setCollection] = useState<string>();
  const [win, setWin] = useState<OpenHint>();
  const seerr = useSeerrId();
  const light = usePrefersLight();
  const look = lookOf(prefs);
  // A film opens the same window as a poster on Plex's Home (12-13); a show, its own page with
  // its seasons and episodes. Without Seerr, or when chosen in Settings, a film opens a page too.
  const openTitle = (t: Opener) => {
    if (t.type === "movie" && seerr && prefs.movieOpens === "window")
      setWin({ title: t.title, ...(t.year ? { year: t.year } : {}), kind: "movie" });
    else setOpen(t.showId ?? t.id);
  };
  const tabs: TabDef<Tab>[] = [
    { id: "home", label: "Home" },
    { id: "libraries", label: "Libraries" },
    { id: "collections", label: "Collections" },
    { id: "settings", label: "Settings" },
  ];
  const suffix = prefs.serverNames && plex ? ` · ${plex.name}` : "";
  return (
    <WorkspaceFrame
      label="Screening Room"
      testId="plezy-panel"
      icon={
        <a
          href={PLEZY_OPEN}
          title="Open the player app"
          aria-label="Open the player app"
          data-testid="plezy-launch-icon"
        >
          <ToolImage id="plezy" />
        </a>
      }
      title="Screening Room"
      subtitle="Your Plex, ready to watch: what to watch next, every library and collection, every episode."
      actions={
        <a
          href={PLEZY_OPEN}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line px-3 text-[0.78rem] text-muted transition-colors hover:border-gold/50 hover:text-ink"
          data-testid="plezy-launch"
        >
          <ExternalLink className="h-3.5 w-3.5" /> Open player app
        </a>
      }
      tabs={tabs}
      tab={tab}
      onTab={(t) => {
        setTab(t);
        setOpen(undefined);
        setCollection(undefined);
      }}
      onClose={onClose}
      capture={{ panel: "Screening Room", tab }}
    >
      {/* The panel's own look, in the theme picked in Settings. */}
      <div
        className="-m-1 rounded-xl bg-[var(--pz-bg)] p-3 text-[var(--pz-text)] sm:p-4"
        style={themeVars(prefs.theme, light) as CSSProperties}
        data-testid="plezy"
        data-theme={prefs.theme}
      >
        {plexes.length > 1 && tab !== "settings" && (
          <label className="mb-3 flex items-center gap-2 text-[0.8rem] text-[var(--pz-muted)]">
            Server
            <select
              value={plex?.id}
              onChange={(e) => {
                setChosen(e.target.value);
                setOpen(undefined);
                setCollection(undefined);
              }}
              className="min-h-9 rounded-full border border-[var(--pz-line)] bg-[var(--pz-surface)] px-3 text-[var(--pz-text)]"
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
        {tab === "settings" ? (
          <Settings prefs={prefs} set={setPrefs} hasSeerr={Boolean(seerr)} />
        ) : !plex ? (
          <p className="p-6 text-center text-[0.9rem] text-[var(--pz-muted)]">
            Add Plex to Hearth first (Settings, Discover): the Screening Room shows what your Plex
            has.
          </p>
        ) : open ? (
          <TitlePage serviceId={plex.id} id={open} look={look} onBack={() => setOpen(undefined)} />
        ) : tab === "collections" ? (
          collection ? (
            <CollectionPage
              serviceId={plex.id}
              id={collection}
              look={look}
              onOpen={openTitle}
              onBack={() => setCollection(undefined)}
            />
          ) : (
            <Collections serviceId={plex.id} look={look} onOpen={setCollection} />
          )
        ) : tab === "libraries" ? (
          <Libraries serviceId={plex.id} look={look} onOpen={openTitle} />
        ) : (
          <Home
            serviceId={plex.id}
            look={look}
            suffix={suffix}
            onOpen={openTitle}
            onLibraries={() => setTab("libraries")}
          />
        )}
        {win && seerr && (
          <OpenTitle
            key={`${win.title}-${win.year ?? ""}`}
            seerr={seerr}
            hint={win}
            onClose={() => setWin(undefined)}
          />
        )}
        {/* Why it has its own name (12-14, the owner): Plezy's name and logo are its maker's
            trademark, so the panel never wears them; naming the app here only explains that. */}
        <p
          className="mt-6 border-t border-[var(--pz-line)] pt-3 text-[0.72rem] leading-relaxed text-[var(--pz-muted)]"
          data-testid="screening-disclosure"
        >
          This panel shows up because Plezy is one of your players. The Plezy name and logo belong
          to its maker, edde746, so this panel has its own. It is separate from Plezy and not made
          or endorsed by its maker. Its buttons open the Plezy app installed on this device.
        </p>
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
  icon?: "film" | "tv" | "stack";
}) {
  const [failed, setFailed] = useState(false);
  if (!path || failed)
    return (
      <div
        className={cx(
          "flex items-center justify-center bg-[var(--pz-surface)] text-[var(--pz-muted)]",
          className,
        )}
      >
        {icon === "tv" ? (
          <Tv className="h-6 w-6" />
        ) : icon === "stack" ? (
          <Layers className="h-6 w-6" />
        ) : (
          <Film className="h-6 w-6" />
        )}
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

function SectionTitle({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <h3 className="mt-6 mb-3 flex items-center gap-2 text-[1.15rem] font-medium tracking-tight">
      {icon}
      {children}
    </h3>
  );
}

/** The white pill (the theme's accent), as a button or a link. */
const pill =
  "inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-[0.88rem] font-semibold transition-transform active:scale-[0.97]";
const pillPrimary = "bg-[var(--pz-accent)] text-[var(--pz-on-accent)]";
const pillQuiet = "bg-[var(--pz-surface)] text-[var(--pz-text)] hover:bg-[var(--pz-raised)]";
const chip = (on: boolean) =>
  cx(
    "min-h-9 rounded-full px-4 text-[0.84rem] transition-colors",
    on
      ? "bg-[var(--pz-accent)] text-[var(--pz-on-accent)]"
      : "bg-[var(--pz-surface)] text-[var(--pz-text)] hover:bg-[var(--pz-raised)]",
  );

function Home({
  serviceId,
  look,
  suffix,
  onOpen,
  onLibraries,
}: {
  serviceId: string;
  look: Look;
  suffix: string;
  onOpen: (t: Opener) => void;
  onLibraries: () => void;
}) {
  const q = usePlex<HomeView>(serviceId, "home");
  if (q.isLoading) return <Skeleton className="h-96 rounded-2xl" />;
  if (q.error)
    return (
      <p className="text-[0.86rem] text-amber">Could not read Plex: {(q.error as Error).message}</p>
    );
  const h = q.data!;
  const { prefs } = look;
  return (
    <div>
      {prefs.hero && h.hero.length > 0 && (
        <Hero serviceId={serviceId} items={h.hero} look={look} onOpen={onOpen} />
      )}
      {h.continuing.length > 0 && (
        <section aria-label="Continue watching">
          <SectionTitle icon={<PlayCircle className="h-5 w-5" />}>
            Continue watching{suffix}
          </SectionTitle>
          <ul
            className="grid gap-[var(--pz-gap)]"
            style={
              {
                "--pz-gap": GAP[prefs.spacing],
                gridTemplateColumns: `repeat(auto-fill,minmax(${
                  prefs.episodePoster === "thumbnail"
                    ? WIDE_MIN[prefs.density]
                    : CARD_MIN[prefs.density]
                },1fr))`,
              } as CSSProperties
            }
            data-testid="plezy-continue"
          >
            {h.continuing.slice(0, 8).map((t) => (
              <li key={t.id}>
                <ContinueCard
                  serviceId={serviceId}
                  t={t}
                  look={look}
                  play={prefs.continueAction === "play" ? plezyPlay(h.server, t.id) : undefined}
                  onOpen={onOpen}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      {h.added.length > 0 && (
        <section aria-label="Recently added">
          <SectionTitle icon={<Clock className="h-5 w-5" />}>
            <button type="button" onClick={onLibraries} className="hover:underline">
              Recently added{suffix}
            </button>
          </SectionTitle>
          <PosterGrid
            serviceId={serviceId}
            items={h.added.slice(0, 16)}
            look={look}
            onOpen={onOpen}
          />
        </section>
      )}
    </div>
  );
}

/**
 * One Continue watching card: a still, or the show's or season's poster (Settings, Episode
 * picture), with how far along you are. Opens the title, or plays it in the player app (Settings,
 * Continue watching).
 */
function ContinueCard({
  serviceId,
  t,
  look,
  play,
  onOpen,
}: {
  serviceId: string;
  t: Tile;
  look: Look;
  play?: string;
  onOpen: (t: Opener) => void;
}) {
  const { prefs } = look;
  const episode = t.type === "episode";
  const poster = prefs.episodePoster !== "thumbnail";
  const path = episode
    ? prefs.episodePoster === "season"
      ? (t.seasonPoster ?? t.poster)
      : prefs.episodePoster === "series"
        ? t.poster
        : t.thumb
    : poster
      ? (t.poster ?? t.thumb)
      : (t.art ?? t.thumb);
  const body = (
    <>
      <div className="relative overflow-hidden rounded-lg">
        <Art
          serviceId={serviceId}
          path={path}
          className={cx(poster ? "aspect-[2/3]" : "aspect-video", "w-full", look.zoom)}
          icon={episode ? "tv" : "film"}
        />
        <div className="absolute inset-x-0 bottom-0 h-1 bg-white/25">
          <div className="h-full bg-[var(--pz-accent)]" style={{ width: `${progress(t)}%` }} />
        </div>
        {play && (
          <span className="absolute inset-0 grid place-items-center bg-black/0 opacity-0 transition-opacity group-hover:bg-black/35 group-hover:opacity-100">
            <Play className="h-8 w-8 fill-white text-white" />
          </span>
        )}
      </div>
      <p className="mt-1.5 truncate text-[0.86rem] font-medium">{t.show ?? t.title}</p>
      <p className="truncate text-[0.76rem] text-[var(--pz-muted)]">
        {[
          prefs.episodeNumbers && epLabel(t),
          t.show ? t.title : t.year,
          left(t) && `${left(t)} min left`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
    </>
  );
  return play ? (
    <a
      href={play}
      className="group block"
      aria-label={`Play ${t.show ?? t.title} on this device`}
      data-testid="plezy-continue-play"
    >
      {body}
    </a>
  ) : (
    <button type="button" onClick={() => onOpen(t)} className="group block w-full text-left">
      {body}
    </button>
  );
}

/** The hero: a backdrop, the title's logo or name, its facts and a pill button. */
function Hero({
  serviceId,
  items,
  look,
  onOpen,
}: {
  serviceId: string;
  items: Tile[];
  look: Look;
  onOpen: (t: Opener) => void;
}) {
  const [i, setI] = useState(0);
  // It moves on by itself unless paused, effects are reduced, or the reader asked for less motion.
  const [paused, setPaused] = useState(
    () =>
      look.prefs.effects === "reduced" ||
      (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches),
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
      <div className="absolute inset-0 bg-gradient-to-t from-[var(--pz-bg)] via-[var(--pz-bg)]/40 to-transparent" />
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
        <p className="text-[0.84rem]">{facts.join(" · ")}</p>
        <button
          type="button"
          onClick={() => onOpen(t)}
          className={cx(pill, pillPrimary, "px-6")}
          data-testid="plezy-hero-open"
        >
          <Play className="h-4 w-4 fill-current" />
          {mins ? (
            <>
              <span className="h-1 w-10 overflow-hidden rounded-full bg-current/20">
                <span className="block h-full bg-current" style={{ width: `${progress(t)}%` }} />
              </span>
              {mins} min left
            </>
          ) : (
            "See it"
          )}
        </button>
        {t.summary && (
          <p className="line-clamp-2 max-w-xl text-[0.82rem] text-[var(--pz-muted)]">
            {look.prefs.episodeNumbers && epLabel(t) && (
              <b className="text-[var(--pz-text)]">{epLabel(t)}: </b>
            )}
            {t.summary}
          </p>
        )}
        {items.length > 1 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPaused((p) => !p)}
              aria-label={paused ? "Play the featured titles" : "Pause the featured titles"}
              className="grid h-9 w-9 place-items-center rounded-full hover:bg-[var(--pz-raised)]"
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
                    "h-1.5 rounded-full bg-[var(--pz-text)] transition-all",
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

/** The badge in a poster's corner: unwatched episodes, a check, or a collection's size. */
function Badge({ t, look }: { t: Tile; look: Look }) {
  const { prefs } = look;
  const cls =
    "absolute top-1.5 right-1.5 grid min-w-6 place-items-center rounded-full bg-[var(--pz-accent)] px-1.5 text-[0.7rem] font-bold text-[var(--pz-on-accent)]";
  if (t.type === "collection" && t.count !== undefined)
    return (
      <span className={cls} aria-label={`${t.count} titles`}>
        {t.count}
      </span>
    );
  const unwatched = t.episodes !== undefined ? t.episodes - (t.episodesWatched ?? 0) : undefined;
  if (prefs.unwatchedCount && unwatched !== undefined && unwatched > 0)
    return (
      <span className={cls} aria-label={`${unwatched} unwatched`}>
        {unwatched}
      </span>
    );
  if (prefs.watchedMarks && t.watched)
    return (
      <span className={cx(cls, "h-6 w-6 px-0")} aria-label="Watched">
        <Check className="h-3.5 w-3.5" />
      </span>
    );
  return null;
}

/** Posters that wrap (no sideways scrolling), or a list (Settings, View), with unwatched and watched badges. */
function PosterGrid({
  serviceId,
  items,
  look,
  onOpen,
}: {
  serviceId: string;
  items: Tile[];
  look: Look;
  onOpen: (t: Opener) => void;
}) {
  const { prefs } = look;
  const iconOf = (t: Tile) =>
    t.type === "collection"
      ? "stack"
      : t.type === "show" || t.type === "season" || t.type === "episode"
        ? "tv"
        : "film";
  if (prefs.view === "list")
    return (
      <ul className="divide-y divide-[var(--pz-line)]" data-testid="plezy-posters">
        {items.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              onClick={() => onOpen(t)}
              className="flex w-full items-center gap-3 py-2 text-left hover:bg-[var(--pz-surface)]"
              data-testid="plezy-poster"
            >
              <div className="relative w-12 shrink-0 overflow-hidden rounded-md">
                <Art
                  serviceId={serviceId}
                  path={t.poster ?? t.thumb}
                  className="aspect-[2/3] w-full"
                  icon={iconOf(t)}
                />
              </div>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[0.9rem] font-medium">
                  {t.show ?? t.title}
                </span>
                <span className="block text-[0.76rem] text-[var(--pz-muted)]">
                  {[
                    t.year,
                    t.type === "collection" && t.count !== undefined && `${t.count} titles`,
                    prefs.unwatchedCount &&
                      t.episodes !== undefined &&
                      t.episodes - (t.episodesWatched ?? 0) > 0 &&
                      `${t.episodes - (t.episodesWatched ?? 0)} unwatched`,
                    prefs.watchedMarks && t.watched && "Watched",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    );
  return (
    <ul
      className="grid gap-[var(--pz-gap)]"
      style={
        {
          "--pz-gap": GAP[prefs.spacing],
          gridTemplateColumns: `repeat(auto-fill,minmax(${CARD_MIN[prefs.density]},1fr))`,
        } as CSSProperties
      }
      data-testid="plezy-posters"
    >
      {items.map((t) => (
        <li key={t.id}>
          <button
            type="button"
            onClick={() => onOpen(t)}
            className="group block w-full text-left"
            data-testid="plezy-poster"
          >
            <div className="relative overflow-hidden rounded-lg">
              <Art
                serviceId={serviceId}
                path={t.poster ?? t.thumb}
                alt=""
                className={cx("aspect-[2/3] w-full", look.zoom)}
                icon={iconOf(t)}
              />
              <Badge t={t} look={look} />
            </div>
            <p className="mt-1.5 truncate text-[0.82rem] font-medium">{t.show ?? t.title}</p>
            {t.year && <p className="text-[0.74rem] text-[var(--pz-muted)]">{t.year}</p>}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Libraries({
  serviceId,
  look,
  onOpen,
}: {
  serviceId: string;
  look: Look;
  onOpen: (t: Opener) => void;
}) {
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
        <Library className="h-5 w-5 text-[var(--pz-muted)]" aria-hidden />
        {(v?.sections ?? []).map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => {
              setSection(s.id);
              setPage(1);
            }}
            aria-pressed={s.id === current}
            className={chip(s.id === current)}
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
              ? "border-[var(--pz-text)] text-[var(--pz-text)]"
              : "border-[var(--pz-line)] text-[var(--pz-muted)] hover:text-[var(--pz-text)]",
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
        <p className="text-[0.86rem] text-[var(--pz-muted)]">Nothing here yet.</p>
      ) : (
        <>
          <PosterGrid serviceId={serviceId} items={v.items} look={look} onOpen={onOpen} />
          <div className="flex items-center justify-between text-[0.8rem] text-[var(--pz-muted)]">
            <span>
              {v.total} {v.total === 1 ? "title" : "titles"}
            </span>
            <span className="flex gap-2">
              {page > 1 && (
                <button type="button" onClick={() => setPage(page - 1)} className={chip(false)}>
                  Previous
                </button>
              )}
              {page * 60 < v.total && (
                <button type="button" onClick={() => setPage(page + 1)} className={chip(true)}>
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

/** Each library's collections, as Plex keeps them (12-13: "make sure collections show"). */
function Collections({
  serviceId,
  look,
  onOpen,
}: {
  serviceId: string;
  look: Look;
  onOpen: (id: string) => void;
}) {
  const [section, setSection] = useState<string>();
  const q = usePlex<CollectionsView>(serviceId, "collections", section ? { section } : {});
  const v = q.data;
  const current = v?.section ?? section;
  return (
    <div className="space-y-4" data-testid="plezy-collections">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Libraries">
        <Layers className="h-5 w-5 text-[var(--pz-muted)]" aria-hidden />
        {(v?.sections ?? []).map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => setSection(s.id)}
            aria-pressed={s.id === current}
            className={chip(s.id === current)}
          >
            {s.title}
          </button>
        ))}
      </div>
      {q.isLoading && !v ? (
        <Skeleton className="h-80 rounded-xl" />
      ) : q.error ? (
        <p className="text-[0.86rem] text-amber">
          Could not read Plex: {(q.error as Error).message}
        </p>
      ) : !v?.items.length ? (
        <p className="text-[0.86rem] text-[var(--pz-muted)]">
          This library has no collections yet. Plex makes them in its Manage tab, or Ember can plan
          one for you.
        </p>
      ) : (
        <PosterGrid
          serviceId={serviceId}
          items={v.items}
          look={look}
          onOpen={(t) => onOpen(t.id)}
        />
      )}
    </div>
  );
}

function CollectionPage({
  serviceId,
  id,
  look,
  onOpen,
  onBack,
}: {
  serviceId: string;
  id: string;
  look: Look;
  onOpen: (t: Opener) => void;
  onBack: () => void;
}) {
  const q = usePlex<CollectionView>(serviceId, "collection", { id });
  if (q.isLoading) return <Skeleton className="h-96 rounded-2xl" />;
  const c = q.data;
  if (q.error || !c)
    return (
      <div className="space-y-3">
        <BackButton onBack={onBack} />
        <p className="text-[0.86rem] text-amber">
          Could not read this collection: {(q.error as Error)?.message}
        </p>
      </div>
    );
  return (
    <section className="space-y-4" aria-label={c.title} data-testid="plezy-collection">
      <div className="flex items-center gap-3">
        <BackButton onBack={onBack} />
        <div className="min-w-0">
          <h2 className="truncate text-[1.5rem] font-semibold tracking-tight">{c.title}</h2>
          <p className="text-[0.8rem] text-[var(--pz-muted)]">
            {c.items.length} {c.items.length === 1 ? "title" : "titles"}
          </p>
        </div>
      </div>
      {c.summary && <p className="max-w-3xl text-[0.88rem] text-[var(--pz-muted)]">{c.summary}</p>}
      <PosterGrid serviceId={serviceId} items={c.items} look={look} onOpen={onOpen} />
    </section>
  );
}

function TitlePage({
  serviceId,
  id,
  look,
  onBack,
}: {
  serviceId: string;
  id: string;
  look: Look;
  onBack: () => void;
}) {
  const { prefs } = look;
  const q = usePlex<ItemView>(serviceId, "item", { id });
  const act = useApproveHere(serviceId, "From the Screening Room.");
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
  const play = plezyPlay(t.server, t.id, t.type === "show" || t.type === "season");
  return (
    <article className="space-y-5" aria-label={t.title} data-testid="plezy-title">
      <ApproveDialog c={act} />
      <div className="relative overflow-hidden rounded-2xl">
        <Art serviceId={serviceId} path={t.art} className="aspect-[16/7] w-full min-h-64" />
        <div className="absolute inset-0 bg-gradient-to-t from-[var(--pz-bg)] via-[var(--pz-bg)]/30 to-transparent" />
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
                className="rounded-full bg-[var(--pz-surface)]/80 px-3 py-1 text-[0.78rem]"
              >
                {f}
              </span>
            ))}
            {prefs.unwatchedCount && unwatched !== undefined && unwatched > 0 && (
              <span className="rounded-full bg-[var(--pz-surface)]/80 px-3 py-1 text-[0.78rem]">
                {unwatched} unwatched
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {play && (
          <a href={play} className={cx(pill, pillPrimary)} data-testid="plezy-play">
            <Play className="h-4 w-4 fill-current" />
            {t.offset ? `Resume · ${left(t)} min left` : "Play on this device"}
          </a>
        )}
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
          className={cx(pill, play || t.watched ? pillQuiet : pillPrimary)}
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
          {t.tagline && <p className="text-[0.88rem] italic">{t.tagline}</p>}
          {t.summary && (
            <p className="max-w-3xl text-[0.9rem] leading-relaxed text-[var(--pz-muted)]">
              {t.summary}
            </p>
          )}
        </section>
      )}
      {seasons.length > 0 && (
        <section aria-label="Episodes" className="space-y-3" data-testid="plezy-episodes">
          <h3 className="text-[1.1rem] font-medium">Episodes</h3>
          <div
            className={cx("flex flex-wrap", prefs.seasonPosters ? "gap-3" : "gap-2")}
            role="group"
            aria-label="Seasons"
          >
            {seasons.map((s) =>
              prefs.seasonPosters ? (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSeason(s.id)}
                  aria-pressed={s.id === seasonId}
                  className="group w-20 text-left"
                  data-testid="plezy-season-poster"
                >
                  <div
                    className={cx(
                      "overflow-hidden rounded-lg ring-2",
                      s.id === seasonId ? "ring-[var(--pz-accent)]" : "ring-transparent",
                    )}
                  >
                    <Art
                      serviceId={serviceId}
                      path={s.thumb}
                      className="aspect-[2/3] w-full"
                      icon="tv"
                    />
                  </div>
                  <p className="mt-1 truncate text-[0.76rem]">{s.title}</p>
                </button>
              ) : (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSeason(s.id)}
                  aria-pressed={s.id === seasonId}
                  className={chip(s.id === seasonId)}
                >
                  {s.title}
                </button>
              ),
            )}
          </div>
          {episodes.isLoading && !episodes.data ? (
            <Skeleton className="h-40 rounded-xl" />
          ) : (
            <ul className="space-y-3">
              {(episodes.data?.childTiles ?? []).map((e) => {
                // Blurs what hasn't been watched yet, when asked to (Settings).
                const hidden = prefs.hideSpoilers && !e.watched && progress(e) === 0;
                const playEp = plezyPlay(t.server, e.id);
                return (
                  <li key={e.id} className="flex gap-3" data-testid="plezy-episode">
                    <div className="relative w-40 shrink-0 overflow-hidden rounded-lg sm:w-48">
                      <Art
                        serviceId={serviceId}
                        path={e.thumb}
                        className={cx("aspect-video w-full", hidden && "scale-110 blur-md")}
                        icon="tv"
                      />
                      {progress(e) > 0 && (
                        <div className="absolute inset-x-0 bottom-0 h-1 bg-white/25">
                          <div
                            className="h-full bg-[var(--pz-accent)]"
                            style={{ width: `${progress(e)}%` }}
                          />
                        </div>
                      )}
                      {prefs.watchedMarks && e.watched && (
                        <span
                          className="absolute top-1.5 right-1.5 grid h-6 w-6 place-items-center rounded-full bg-[var(--pz-accent)] text-[var(--pz-on-accent)]"
                          aria-label="Watched"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </span>
                      )}
                      {playEp && (
                        <a
                          href={playEp}
                          aria-label={`Play ${e.title} on this device`}
                          className="absolute inset-0 grid place-items-center opacity-0 transition-opacity hover:bg-black/35 hover:opacity-100 focus-visible:opacity-100"
                          data-testid="plezy-episode-play"
                        >
                          <Play className="h-7 w-7 fill-white text-white" />
                        </a>
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-[0.9rem] font-medium">
                        {prefs.episodeNumbers && (
                          <span className="text-[var(--pz-muted)]">E{e.episode ?? "?"} </span>
                        )}
                        {e.title}
                      </p>
                      {minutes(e.duration) && (
                        <p className="text-[0.76rem] text-[var(--pz-muted)]">
                          {minutes(e.duration)}m
                        </p>
                      )}
                      {e.summary &&
                        (hidden ? (
                          <p
                            className="mt-1 text-[0.8rem] text-[var(--pz-muted)] italic"
                            data-testid="plezy-spoiler"
                          >
                            Hidden until you watch it.
                          </p>
                        ) : (
                          <p className="mt-1 line-clamp-2 text-[0.8rem] text-[var(--pz-muted)]">
                            {e.summary}
                          </p>
                        ))}
                    </div>
                  </li>
                );
              })}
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
      className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-black/55 text-white backdrop-blur hover:bg-black/75"
    >
      <ArrowLeft className="h-5 w-5" />
    </button>
  );
}

/* ------------------------------ Settings ------------------------------ */

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2" data-testid="plezy-settings-group">
      <h3 className="text-[0.78rem] font-semibold tracking-wide text-[var(--pz-muted)] uppercase">
        {title}
      </h3>
      <div className="divide-y divide-[var(--pz-line)] rounded-xl bg-[var(--pz-surface)]">
        {children}
      </div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-[0.9rem] font-medium">{label}</p>
        {hint && <p className="text-[0.78rem] text-[var(--pz-muted)]">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { id: T; name: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={o.id === value}
          onClick={() => onChange(o.id)}
          className={cx(
            "min-h-9 rounded-full px-3.5 text-[0.8rem] transition-colors",
            o.id === value
              ? "bg-[var(--pz-accent)] text-[var(--pz-on-accent)]"
              : "bg-[var(--pz-raised)] text-[var(--pz-text)] hover:bg-[var(--pz-line)]",
          )}
        >
          {o.name}
        </button>
      ))}
    </div>
  );
}

function Switch({
  label,
  on,
  onChange,
}: {
  label: string;
  on: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={cx(
        "relative h-7 w-12 shrink-0 rounded-full transition-colors",
        on ? "bg-[var(--pz-accent)]" : "bg-[var(--pz-raised)]",
      )}
    >
      <span
        className={cx(
          "absolute top-1 left-1 h-5 w-5 rounded-full transition-transform",
          on ? "translate-x-5 bg-[var(--pz-on-accent)]" : "bg-[var(--pz-muted)]",
        )}
      />
    </button>
  );
}

const THEME_IDS: ThemeId[] = [...(Object.keys(THEMES) as ThemeId[]), "system"];

/**
 * General and Appearance settings, for this panel on this device (the player app keeps its own
 * settings in each copy of the app, and no other app can change them).
 */
function Settings({
  prefs,
  set,
  hasSeerr,
}: {
  prefs: PlezyPrefs;
  set: (c: Partial<PlezyPrefs> | "reset") => void;
  hasSeerr: boolean;
}) {
  const toggle = (k: keyof PlezyPrefs, label: string, hint?: string) => (
    <Row label={label} hint={hint}>
      <Switch label={label} on={prefs[k] as boolean} onChange={(v) => set({ [k]: v })} />
    </Row>
  );
  return (
    <div className="space-y-6" data-testid="plezy-settings">
      <p className="text-[0.82rem] text-[var(--pz-muted)]">
        General and Appearance settings for this panel, kept on this device. The player app keeps
        its own settings in each copy:{" "}
        <a href={PLEZY_OPEN} className="underline underline-offset-2">
          open the app
        </a>{" "}
        to change them there.
      </p>
      <Group title="General">
        <Row label="Startup section" hint="Where the panel opens.">
          <Choice
            label="Startup section"
            value={prefs.start}
            options={[
              { id: "home", name: "Home" },
              { id: "libraries", name: "Libraries" },
              { id: "collections", name: "Collections" },
            ]}
            onChange={(start) => set({ start })}
          />
        </Row>
        <Row
          label="Continue watching action"
          hint="Play starts it in the player app on this device."
        >
          <Choice
            label="Continue watching action"
            value={prefs.continueAction}
            options={[
              { id: "details", name: "Open details" },
              { id: "play", name: "Play" },
            ]}
            onChange={(continueAction) => set({ continueAction })}
          />
        </Row>
        <Row
          label="Movie details"
          hint={
            hasSeerr
              ? "The window has the trailer, ratings and cast, like a poster on Plex's Home."
              : "The window needs Seerr in Hearth; until then a movie opens its page."
          }
        >
          <Choice
            label="Movie details"
            value={prefs.movieOpens}
            options={[
              { id: "window", name: "Window" },
              { id: "page", name: "Page" },
            ]}
            onChange={(movieOpens) => set({ movieOpens })}
          />
        </Row>
      </Group>

      <Group title="Appearance">
        <Row label="Theme">
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Theme">
            {THEME_IDS.map((id) => {
              const t = id === "system" ? undefined : THEMES[id];
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={prefs.theme === id}
                  onClick={() => set({ theme: id })}
                  className={cx(
                    "flex min-h-9 items-center gap-2 rounded-full border px-3 text-[0.8rem]",
                    prefs.theme === id
                      ? "border-[var(--pz-accent)]"
                      : "border-[var(--pz-line)] hover:border-[var(--pz-muted)]",
                  )}
                  data-testid={`plezy-theme-${id}`}
                >
                  <span
                    aria-hidden
                    className="h-4 w-4 rounded-full border border-[var(--pz-line)]"
                    style={{
                      background: t
                        ? `linear-gradient(135deg, ${t.bg} 50%, ${t.accent} 50%)`
                        : "linear-gradient(135deg, #0e0f12 50%, #f7f7f8 50%)",
                    }}
                  />
                  {t?.name ?? "System"}
                </button>
              );
            })}
          </div>
        </Row>
        <Row label="Library density" hint="How big the posters are.">
          <Choice
            label="Library density"
            value={prefs.density}
            options={[
              { id: "compact", name: "Compact" },
              { id: "normal", name: "Normal" },
              { id: "comfortable", name: "Comfortable" },
            ]}
            onChange={(density) => set({ density })}
          />
        </Row>
        <Row label="Grid spacing">
          <Choice
            label="Grid spacing"
            value={prefs.spacing}
            options={[
              { id: "tight", name: "Tight" },
              { id: "normal", name: "Normal" },
              { id: "spacious", name: "Spacious" },
            ]}
            onChange={(spacing) => set({ spacing })}
          />
        </Row>
        <Row label="View mode">
          <Choice
            label="View mode"
            value={prefs.view}
            options={[
              { id: "grid", name: "Grid" },
              { id: "list", name: "List" },
            ]}
            onChange={(view) => set({ view })}
          />
        </Row>
        <Row label="Episode poster style" hint="What an episode shows in Continue watching.">
          <Choice
            label="Episode poster style"
            value={prefs.episodePoster}
            options={[
              { id: "thumbnail", name: "Thumbnail" },
              { id: "series", name: "Series poster" },
              { id: "season", name: "Season poster" },
            ]}
            onChange={(episodePoster) => set({ episodePoster })}
          />
        </Row>
        <Row label="Visual effects" hint="Reduced: no zoom on hover, and the hero stays put.">
          <Choice
            label="Visual effects"
            value={prefs.effects}
            options={[
              { id: "full", name: "Full" },
              { id: "reduced", name: "Reduced" },
            ]}
            onChange={(effects) => set({ effects })}
          />
        </Row>
        {toggle("hero", "Show hero section", "The featured carousel at the top of Home.")}
        {toggle("unwatchedCount", "Show unwatched count", "On shows and seasons.")}
        {toggle("watchedMarks", "Show watched indicators", "A check on what you've watched.")}
        {toggle(
          "episodeNumbers",
          "Show episode number on cards",
          "Season and episode, like S2 E4.",
        )}
        {toggle(
          "hideSpoilers",
          "Hide spoilers for unwatched episodes",
          "Blurs their pictures and hides their descriptions.",
        )}
        {toggle("seasonPosters", "Show season posters on tabs", "Each season's poster to pick it.")}
        {toggle("serverNames", "Show server name on hubs", "Adds the Plex server's name to rows.")}
      </Group>

      <button
        type="button"
        onClick={() => set("reset")}
        className="min-h-9 rounded-full border border-[var(--pz-line)] px-4 text-[0.8rem] text-[var(--pz-muted)] hover:text-[var(--pz-text)]"
        data-testid="plezy-settings-reset"
      >
        Back to the defaults
      </button>
    </div>
  );
}
