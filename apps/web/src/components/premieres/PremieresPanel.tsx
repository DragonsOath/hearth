import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Film,
  FolderPlus,
  Plus,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import {
  PREMIERE_PROFILES,
  premiereProfile,
  titleFromFile,
  type PremiereDetails,
  type PremierePerson,
  type PremiereVideo,
} from "@dragon-control/core";
import { ApiError } from "../../data/api";
import {
  frameSrc,
  useFileRoots,
  usePremiereActions,
  usePremiereFrames,
  usePremieres,
  usePremiereVideo,
  usePremiereWatched,
} from "../../data/premieres";
import { WorkspaceFrame, type TabDef } from "../command/WorkspaceFrame";
import { ToolImage } from "../panels/ToolImage";
import { FolderPicker } from "../storage/CollectionCatalog";
import { Button, Skeleton, cx } from "../ui";
import { Face, FacePicker } from "./FacePicker";
import { Poster } from "./Poster";
import { PosterDesigns, usePosterArt } from "./PosterDesigns";
import { WhoIsIn } from "./WhoIsIn";
import { StoryDrafts } from "./StoryDrafts";
import { CastBubbles } from "./CastBubbles";
import { Publish } from "./Publish";
import { Trailer } from "./Trailer";

/**
 * The Studio (12-07; named by the owner): your own videos presented like films, each given a
 * premiere. Add the folders your
 * videos are in, pick one, and give it a premiere: a poster from one of its stills, the details,
 * and the people in it (named once from a face, then offered in every video). Not an editor: the
 * video is only read. Every kind of video works the same way; a profile (family, wedding, sports,
 * event, business, creator, gameplay, adventure) changes the words and the poster's light, not the
 * tool.
 */

type Tab = "videos" | "people";
const field =
  "mt-1 block min-h-11 w-full rounded-lg border border-line bg-raised px-3 text-[0.92rem] text-ink placeholder:text-faint focus:border-gold/70 focus:outline-none";
const label = "block text-[0.82rem] font-semibold text-muted";

export function PremieresPanel({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("videos");
  const [open, setOpen] = useState<string>();
  const tabs: TabDef<Tab>[] = [
    { id: "videos", label: "Videos" },
    { id: "people", label: "People" },
  ];
  return (
    <WorkspaceFrame
      label="Studio"
      testId="premieres-panel"
      icon={<ToolImage id="premieres" />}
      title="Studio"
      subtitle="Give your own videos a premiere: a poster, the story, and the people in it."
      tabs={tabs}
      tab={tab}
      onTab={(t) => {
        setTab(t);
        setOpen(undefined);
      }}
      onClose={onClose}
      capture={{ panel: "Studio", tab }}
      help={["premieres"]}
    >
      {tab === "people" ? (
        <PeopleTab />
      ) : open ? (
        <VideoWorkspace id={open} onBack={() => setOpen(undefined)} />
      ) : (
        <Library onOpen={setOpen} />
      )}
    </WorkspaceFrame>
  );
}

const message = (e: unknown) =>
  e instanceof ApiError || e instanceof Error ? e.message : undefined;

/** The folders and the videos in them. */
function Library({ onOpen }: { onOpen: (id: string) => void }) {
  const q = usePremieres();
  const roots = useFileRoots();
  const act = usePremiereActions();
  const [picking, setPicking] = useState(false);
  if (q.isLoading) return <Skeleton className="h-64" />;
  if (q.error || !q.data)
    return (
      <p className="text-[0.88rem] text-amber" role="alert">
        Couldn&apos;t read your videos: {message(q.error)}
      </p>
    );
  const { folders, videos, people } = q.data;
  const picker = picking && roots.data && (
    <div
      className="rounded-xl border border-line bg-raised/40 p-4"
      data-testid="premieres-folder-picker"
    >
      <FolderPicker
        roots={roots.data}
        onPick={(p) => {
          act.addFolder.mutate(p, { onSuccess: () => setPicking(false) });
        }}
        onCancel={() => setPicking(false)}
      />
      {act.addFolder.error && (
        <p className="mt-2 text-[0.82rem] text-amber" role="alert">
          {message(act.addFolder.error)}
        </p>
      )}
    </div>
  );

  if (!folders.length)
    return (
      <section className="space-y-5" data-testid="premieres-empty">
        <div className="max-w-xl space-y-2">
          <h3 className="font-display text-[1.5rem] leading-tight text-ink">
            Give your videos the premiere they deserve
          </h3>
          <p className="text-[0.92rem] leading-relaxed text-muted">
            Add the folder your own videos are in: weddings, games, recitals, trips, anything you
            filmed or had made. Pick one and Hearth helps you give it a real poster, its story and
            its cast. Your videos are only read, never changed.
          </p>
        </div>
        {picker || (
          <Button
            tone="primary"
            onClick={() => setPicking(true)}
            data-testid="premieres-add-folder"
          >
            <FolderPlus className="h-4 w-4" aria-hidden /> Add a folder
          </Button>
        )}
        {!q.data.ffmpeg && <FfmpegNote />}
      </section>
    );

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center gap-2" aria-label="Your video folders">
        {folders.map((f) => (
          <span
            key={f.id}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line py-0.5 pr-1 pl-3 text-[0.82rem] text-ink"
          >
            {f.name}
            <button
              type="button"
              aria-label={`Stop showing ${f.name}`}
              title="Stop showing this folder (the videos stay where they are)"
              onClick={() => act.removeFolder.mutate(f.id)}
              className="grid h-7 w-7 place-items-center rounded-full text-faint hover:bg-raised hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
        ))}
        {!picking && (
          <button
            type="button"
            onClick={() => setPicking(true)}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-dashed border-line-strong px-3 text-[0.82rem] text-muted hover:border-gold/60 hover:text-ink"
            data-testid="premieres-add-folder"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden /> Add a folder
          </button>
        )}
      </div>
      {picker}
      {!q.data.ffmpeg && <FfmpegNote />}
      {videos.length === 0 ? (
        <p className="text-[0.9rem] text-muted">
          No videos in {folders.length === 1 ? "that folder" : "those folders"} yet. Hearth looks
          for MP4, MKV, MOV and other video files, a few folders deep.
        </p>
      ) : (
        <ul
          className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-x-4 gap-y-6"
          aria-label="Your videos"
          data-testid="premieres-videos"
        >
          {videos.map((v) => (
            <VideoTile key={v.id} v={v} people={people} onOpen={() => onOpen(v.id)} />
          ))}
        </ul>
      )}
    </section>
  );
}

function VideoTile({
  v,
  people,
  onOpen,
}: {
  v: PremiereVideo;
  people: PremierePerson[];
  onOpen: () => void;
}) {
  const d = v.details;
  const started = Boolean(d);
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="group block w-full text-left focus-visible:outline-none"
        data-testid="premieres-video"
      >
        <div className="transition-transform duration-200 ease-out group-hover:-translate-y-0.5 group-focus-visible:ring-2 group-focus-visible:ring-gold group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-bg rounded-xl">
          {d && d.posterFrame !== undefined ? (
            <Poster details={d} people={people} src={frameSrc(v.id, d.posterFrame)} />
          ) : (
            <div className="grid aspect-[2/3] w-full place-items-center rounded-xl border border-dashed border-line-strong bg-raised/40 p-3 text-center">
              <span>
                <Film strokeWidth={1.25} className="mx-auto h-8 w-8 text-faint" aria-hidden />
                <span className="mt-2 block text-[0.78rem] text-muted">No poster yet</span>
              </span>
            </div>
          )}
        </div>
        <p className="mt-2 line-clamp-2 text-[0.86rem] font-semibold text-ink">
          {d?.title ?? titleFromFile(v.name)}
        </p>
        <p className="text-[0.74rem] text-faint">
          {started ? premiereProfile(d!.profile).name : "Not started"}
          {" · "}
          {(v.sizeBytes / 1e9).toFixed(1)} GB
        </p>
      </button>
    </li>
  );
}

function FfmpegNote() {
  return (
    <p
      className="rounded-lg border border-amber/40 bg-amber/10 px-3 py-2 text-[0.84rem] text-ink"
      role="status"
    >
      Stills, faces and posters need ffmpeg on this computer, and it isn&apos;t installed. Ask Ember
      to install it, or install the ffmpeg package yourself; everything else works meanwhile.
    </p>
  );
}

/** One video's premiere: the poster beside everything that makes it. */
function VideoWorkspace({ id, onBack }: { id: string; onBack: () => void }) {
  const q = usePremiereVideo(id);
  const all = usePremieres();
  const frames = usePremiereFrames(id);
  const act = usePremiereActions();
  const [draft, setDraft] = useState<PremiereDetails>();
  const [naming, setNaming] = useState(false);
  const [saved, setSaved] = useState(false);
  // The draft starts from what is saved, once it arrives (and again for another video).
  const [forId, setForId] = useState<string>();
  if (q.data && forId !== id) {
    setForId(id);
    setDraft(q.data.details);
  }
  // Saved a moment after each change, so nothing is lost and there is no Save button to forget.
  const timer = useRef<number>(undefined);
  const save = act.saveDetails.mutate;
  useEffect(() => {
    if (!draft || !q.data || draft === q.data.details) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      save({ id, details: draft }, { onSuccess: () => setSaved(true) });
    }, 600);
    return () => window.clearTimeout(timer.current);
  }, [draft, id, q.data, save]);
  // Ember's own poster design for this video, once she has watched it (12-10).
  const plan = usePremiereWatched(id).data?.watched?.poster;
  const designs = usePosterArt(
    id,
    draft ?? { title: "", profile: "family", cast: [] },
    all.data?.people ?? [],
    frames.data,
    plan,
  );

  if (q.isLoading || !draft) return <Skeleton className="h-96" />;
  if (q.error || !q.data)
    return (
      <p className="text-[0.88rem] text-amber" role="alert">
        {message(q.error) ?? "That video isn't there any more."}
      </p>
    );
  const people = all.data?.people ?? [];
  const profile = premiereProfile(draft.profile);
  const set = (patch: Partial<PremiereDetails>) => {
    setSaved(false);
    setDraft((d) => (d ? { ...d, ...patch } : d));
  };
  const inCast = new Set(draft.cast.map((c) => c.personId));
  const posterSrc = draft.posterFrame !== undefined ? frameSrc(id, draft.posterFrame) : undefined;
  const style = draft.posterStyle ?? "legend";
  const moveCast = (i: number, d: -1 | 1) => {
    const next = [...draft.cast];
    const [c] = next.splice(i, 1);
    next.splice(i + d, 0, c!);
    set({ cast: next });
  };

  return (
    <div className="@container space-y-5" data-testid="premiere-workspace">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-[0.84rem] text-muted hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden /> All videos
        </button>
        <p className="text-[0.78rem] text-faint" aria-live="polite" data-testid="premiere-saved">
          {act.saveDetails.isPending ? "Saving…" : saved ? "Saved" : q.data.file}
        </p>
      </div>
      <div className="grid gap-6 @2xl:grid-cols-[minmax(13rem,18rem)_minmax(0,1fr)]">
        <div className="@2xl:sticky @2xl:top-2 @2xl:self-start">
          {designs.art[style] ? (
            <img
              src={designs.art[style]}
              alt={`Poster: ${draft.title}`}
              className="mx-auto aspect-[2/3] w-full max-w-[18rem] rounded-xl shadow-[0_18px_40px_-18px_rgba(0,0,0,0.85)]"
              data-testid="premiere-poster-art"
            />
          ) : (
            <Poster
              details={draft}
              people={people}
              src={posterSrc}
              className="mx-auto max-w-[18rem]"
            />
          )}
          {!posterSrc && (
            <p className="mt-2 text-center text-[0.78rem] text-faint">
              Pick a still below for the poster.
            </p>
          )}
          {posterSrc && (
            <Publish
              videoId={id}
              poster={designs.art[style]}
              published={all.data?.videos.find((v) => v.id === id)?.published}
              beforeSend={() => act.saveDetails.mutateAsync({ id, details: draft })}
            />
          )}
        </div>

        <div className="min-w-0 space-y-8">
          <section aria-labelledby="pm-details" className="space-y-4">
            <h3 id="pm-details" className="font-display text-[1.25rem] text-ink">
              The details
            </h3>
            <div>
              <span className={label}>What kind of video</span>
              <div
                className="mt-1.5 flex flex-wrap gap-1.5"
                role="radiogroup"
                aria-label="What kind of video"
              >
                {PREMIERE_PROFILES.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={draft.profile === p.id}
                    onClick={() => set({ profile: p.id })}
                    className={cx(
                      "min-h-9 rounded-full border px-3 text-[0.82rem]",
                      draft.profile === p.id
                        ? "border-gold bg-gold/15 font-semibold text-ink"
                        : "border-line text-muted hover:text-ink",
                    )}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>
            <StoryDrafts videoId={id} details={draft} onUse={set} />
            <label className={label}>
              Title
              <input
                className={cx(field, "font-display text-[1.1rem]")}
                value={draft.title}
                onChange={(e) => set({ title: e.target.value })}
                data-testid="premiere-title"
              />
            </label>
            <div className="grid gap-4 @md:grid-cols-[11rem_minmax(0,1fr)]">
              <label className={label}>
                Date
                <input
                  type="date"
                  className={field}
                  value={draft.date ?? ""}
                  onChange={(e) => set({ date: e.target.value || undefined })}
                />
              </label>
              <label className={label}>
                Tagline
                <input
                  className={field}
                  value={draft.tagline ?? ""}
                  placeholder="One line for the poster"
                  onChange={(e) => set({ tagline: e.target.value || undefined })}
                  data-testid="premiere-tagline"
                />
              </label>
            </div>
            <label className={label}>
              The story
              <textarea
                className={cx(field, "min-h-28 py-2 leading-relaxed")}
                value={draft.description ?? ""}
                placeholder="What happened, who was there, why it matters. This is the description people read before they press play."
                onChange={(e) => set({ description: e.target.value || undefined })}
              />
            </label>
            <label className={label}>
              {profile.maker}
              <input
                className={field}
                value={draft.maker ?? ""}
                list="pm-people-names"
                placeholder="A name"
                onChange={(e) => set({ maker: e.target.value || undefined })}
                data-testid="premiere-maker"
              />
            </label>
            <datalist id="pm-people-names">
              {people.map((p) => (
                <option key={p.id} value={p.name} />
              ))}
            </datalist>
          </section>

          <section aria-labelledby="pm-stills" className="space-y-3">
            <h3 id="pm-stills" className="font-display text-[1.25rem] text-ink">
              The poster&apos;s picture
            </h3>
            {frames.isLoading ? (
              <div>
                <p className="mb-2 text-[0.84rem] text-muted" role="status">
                  Pulling stills from the video. The first time takes a moment.
                </p>
                <div className="grid grid-cols-2 gap-2 @md:grid-cols-4">
                  {Array.from({ length: 8 }, (_, i) => (
                    <Skeleton key={i} className="aspect-video" />
                  ))}
                </div>
              </div>
            ) : frames.error || !frames.data ? (
              <p className="text-[0.86rem] text-amber" role="alert">
                {message(frames.error) ?? "Couldn't pull stills from this video."}
              </p>
            ) : (
              <ul
                className="grid grid-cols-2 gap-2 @md:grid-cols-4"
                aria-label="Stills"
                data-testid="premiere-stills"
              >
                {frames.data.frames.map((f) => (
                  <li key={f.n}>
                    <button
                      type="button"
                      onClick={() => set({ posterFrame: f.n })}
                      aria-pressed={draft.posterFrame === f.n}
                      aria-label={`Use the still at ${clock(f.atSec)}`}
                      className={cx(
                        "relative block w-full overflow-hidden rounded-lg border-2 transition-opacity",
                        draft.posterFrame === f.n
                          ? "border-gold"
                          : "border-transparent hover:border-line-strong",
                      )}
                    >
                      <img
                        src={frameSrc(id, f.n)}
                        alt=""
                        loading="lazy"
                        className="aspect-video w-full object-cover"
                      />
                      <span className="absolute right-1 bottom-1 rounded bg-black/70 px-1.5 text-[0.68rem] text-white tabular-nums">
                        {clock(f.atSec)}
                      </span>
                      {draft.posterFrame === f.n && (
                        <span className="absolute top-1 left-1 grid h-6 w-6 place-items-center rounded-full bg-gold text-bg">
                          <Check className="h-3.5 w-3.5" aria-hidden />
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {(posterSrc || plan) && (
            <section aria-labelledby="pm-designs" className="space-y-3">
              <h3 id="pm-designs" className="font-display text-[1.25rem] text-ink">
                The poster&apos;s design
              </h3>
              <p className="text-[0.84rem] text-muted">
                Ember designs one for this video when she watches it; the others are built from the
                still you picked. All use your title, tagline and names.
              </p>
              <PosterDesigns
                art={designs.art}
                busy={designs.busy}
                picked={style}
                idea={plan?.idea}
                onPick={(s) =>
                  // Ember's design uses her own still: it becomes the poster's still too.
                  set(
                    s === "ember" && designs.emberFrame !== undefined
                      ? { posterStyle: s, posterFrame: designs.emberFrame }
                      : { posterStyle: s },
                  )
                }
              />
            </section>
          )}

          <section aria-labelledby="pm-cast" className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 id="pm-cast" className="font-display text-[1.25rem] text-ink">
                {profile.cast}
              </h3>
              {frames.data && (
                <button
                  type="button"
                  onClick={() => setNaming(true)}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-[0.84rem] text-gold hover:underline"
                  data-testid="premiere-name-someone"
                >
                  <UserPlus className="h-4 w-4" aria-hidden /> Name someone from a still
                </button>
              )}
            </div>
            <WhoIsIn
              videoId={id}
              title={draft.title}
              profile={profile}
              people={people}
              cast={draft.cast}
              onCast={(credit) => {
                setSaved(false);
                setDraft((d) =>
                  d && !d.cast.some((c) => c.personId === credit.personId)
                    ? { ...d, cast: [...d.cast, credit] }
                    : d,
                );
              }}
            />
            <CastBubbles
              cast={draft.cast}
              people={people}
              profile={profile}
              maker={draft.maker}
              onFromVideo={() => setNaming(true)}
            />
            {draft.cast.length === 0 ? (
              <p className="text-[0.86rem] text-muted">
                Nobody yet. Name the people in it from a still, or add someone you&apos;ve named
                before. They show as the cast on its page, like actors in a film.
              </p>
            ) : (
              <ol
                className="divide-y divide-line rounded-xl border border-line"
                data-testid="premiere-cast"
              >
                {draft.cast.map((c, i) => {
                  const p = people.find((x) => x.id === c.personId);
                  if (!p) return null;
                  return (
                    <li key={c.personId} className="flex flex-wrap items-center gap-3 px-3 py-2">
                      <Face person={p} className="h-11 w-11" />
                      <span className="min-w-[7rem] flex-1 text-[0.92rem] font-semibold text-ink">
                        {p.name}
                      </span>
                      <input
                        aria-label={`${p.name}'s role`}
                        value={c.role}
                        list={`pm-roles-${profile.id}`}
                        placeholder="Role"
                        onChange={(e) =>
                          set({
                            cast: draft.cast.map((x, j) =>
                              j === i ? { ...x, role: e.target.value } : x,
                            ),
                          })
                        }
                        className="min-h-9 w-40 rounded-lg border border-line bg-raised px-2.5 text-[0.84rem] text-ink placeholder:text-faint"
                      />
                      <span className="flex">
                        <IconButton
                          label={`Move ${p.name} up`}
                          disabled={i === 0}
                          onClick={() => moveCast(i, -1)}
                        >
                          <ArrowUp className="h-4 w-4" />
                        </IconButton>
                        <IconButton
                          label={`Move ${p.name} down`}
                          disabled={i === draft.cast.length - 1}
                          onClick={() => moveCast(i, 1)}
                        >
                          <ArrowDown className="h-4 w-4" />
                        </IconButton>
                        <IconButton
                          label={`Take ${p.name} out of the ${profile.cast.toLowerCase()}`}
                          onClick={() => set({ cast: draft.cast.filter((_, j) => j !== i) })}
                        >
                          <X className="h-4 w-4" />
                        </IconButton>
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
            <datalist id={`pm-roles-${profile.id}`}>
              {profile.roles.map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
            {people.some((p) => !inCast.has(p.id)) && (
              <div>
                <p className="text-[0.82rem] text-muted">Add someone you&apos;ve named</p>
                <ul className="mt-2 flex flex-wrap gap-1.5">
                  {people
                    .filter((p) => !inCast.has(p.id))
                    .map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          onClick={() =>
                            set({ cast: [...draft.cast, { personId: p.id, role: "" }] })
                          }
                          className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line py-0.5 pr-3 pl-0.5 text-[0.8rem] text-muted hover:border-gold/60 hover:text-ink"
                        >
                          <Face person={p} className="h-7 w-7" />
                          {p.name}
                          <Plus className="h-3.5 w-3.5" aria-hidden />
                        </button>
                      </li>
                    ))}
                </ul>
              </div>
            )}
          </section>

          <section aria-labelledby="pm-trailer" className="space-y-3">
            <h3 id="pm-trailer" className="font-display text-[1.25rem] text-ink">
              The trailer
            </h3>
            <p className="text-[0.84rem] text-muted">
              Hearth picks the liveliest moments, cuts them together and ends on your poster. Ember
              can read a few lines over it in her voice.
            </p>
            <Trailer videoId={id} details={draft} poster={designs.art[style]} />
          </section>
        </div>
      </div>
      {naming && frames.data && (
        <FacePicker
          videoId={id}
          frames={frames.data}
          people={people}
          busy={act.addPerson.isPending || act.updatePerson.isPending}
          error={message(act.addPerson.error ?? act.updatePerson.error)}
          onClose={() => setNaming(false)}
          onSave={(b) => {
            const from = { videoId: id, frame: b.frame, box: b.box };
            const added = (personId: string) => {
              if (!draft.cast.some((c) => c.personId === personId))
                set({ cast: [...draft.cast, { personId, role: "" }] });
              setNaming(false);
            };
            if (b.existing)
              act.updatePerson.mutate({ id: b.existing, from }, { onSuccess: (p) => added(p.id) });
            else act.addPerson.mutate({ name: b.name, from }, { onSuccess: (p) => added(p.id) });
          }}
        />
      )}
    </div>
  );
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function IconButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="grid h-9 w-9 place-items-center rounded-lg text-muted hover:bg-raised hover:text-ink disabled:opacity-30"
    >
      {children}
    </button>
  );
}

/** Everyone named once, offered in every video. */
function PeopleTab() {
  const q = usePremieres();
  const act = usePremiereActions();
  const [editing, setEditing] = useState<string>();
  const [name, setName] = useState("");
  if (q.isLoading) return <Skeleton className="h-48" />;
  const people = q.data?.people ?? [];
  if (!people.length)
    return (
      <p
        className="max-w-xl text-[0.9rem] leading-relaxed text-muted"
        data-testid="premieres-people-empty"
      >
        Nobody named yet. Open a video and choose Name someone from a still: drag a box around their
        face and give them a name. They&apos;re kept here and offered in every video after, so you
        only do it once.
      </p>
    );
  return (
    <ul
      className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-4"
      data-testid="premieres-people"
    >
      {people.map((p) => (
        <li key={p.id} className="flex flex-col items-center gap-2 text-center">
          <Face person={p} className="h-20 w-20 text-[1rem]" />
          {editing === p.id ? (
            <form
              className="flex w-full flex-col gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim())
                  act.updatePerson.mutate(
                    { id: p.id, name: name.trim() },
                    { onSuccess: () => setEditing(undefined) },
                  );
              }}
            >
              <input
                autoFocus
                aria-label="Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="min-h-9 w-full rounded-lg border border-line bg-raised px-2 text-center text-[0.86rem] text-ink"
              />
              <div className="flex justify-center gap-1">
                <Button tone="primary" type="submit">
                  Save
                </Button>
                <Button tone="quiet" onClick={() => setEditing(undefined)}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setEditing(p.id);
                  setName(p.name);
                }}
                className="min-h-9 rounded-lg px-2 text-[0.9rem] font-semibold text-ink hover:text-gold"
                title="Rename"
              >
                {p.name}
              </button>
              <button
                type="button"
                onClick={() => act.removePerson.mutate(p.id)}
                className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[0.76rem] text-faint hover:text-amber"
                aria-label={`Remove ${p.name} from your people and every video`}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden /> Remove
              </button>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
