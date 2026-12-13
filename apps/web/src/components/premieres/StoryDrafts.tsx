import { useState } from "react";
import { Eye, Sparkles } from "lucide-react";
import type { PremiereDetails } from "@dragon-control/core";
import { usePremiereActions, usePremiereWatched, type StoryVoice } from "../../data/premieres";
import { cx } from "../ui";

const VOICES: { id: StoryVoice; name: string }[] = [
  { id: "short", name: "Short and simple" },
  { id: "trailer", name: "Movie trailer" },
  { id: "personal", name: "Personal" },
  { id: "funny", name: "Funny" },
];

/**
 * Ember fills in the details (12-08, watching 12-10): she watches the video (stills from start to
 * end, and what's said when Hearth's voice can hear it), then suggests titles, taglines and the
 * story in the voice picked. What she saw is kept, so "Just write the story" uses it too. Nothing
 * she suggests is used until the owner picks it, and it never invents places or events.
 */
export function StoryDrafts({
  videoId,
  details,
  onUse,
}: {
  videoId: string;
  details: PremiereDetails;
  onUse: (patch: Partial<PremiereDetails>) => void;
}) {
  const act = usePremiereActions();
  const watched = usePremiereWatched(videoId).data?.watched;
  const [voice, setVoice] = useState<StoryVoice>("short");
  const [last, setLast] = useState<"watch" | "story">();
  const busy = act.watch.isPending || act.story.isPending;
  const s = last === "watch" ? act.watch.data : undefined;
  const stories = last === "watch" ? act.watch.data?.stories : act.story.data?.drafts;
  const error = last === "watch" ? act.watch.error : act.story.error;
  const watch = () => {
    setLast("watch");
    act.watch.mutate({ id: videoId, voice, details });
  };
  const write = () => {
    setLast("story");
    act.story.mutate({ id: videoId, voice, details });
  };
  const chip = (text: string, use: () => void, testid: string) => (
    <button
      key={text}
      type="button"
      onClick={use}
      title="Use this"
      className="min-h-8 rounded-full border border-line bg-raised/40 px-3 text-left text-[0.82rem] text-ink hover:border-gold"
      data-testid={testid}
    >
      {text}
    </button>
  );
  return (
    <div
      className="space-y-3 rounded-xl border border-line bg-raised/30 p-3.5"
      data-testid="premiere-story-drafts"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 inline-flex items-center gap-1 text-[0.8rem] text-muted">
          <Sparkles className="h-3.5 w-3.5 text-gold" aria-hidden /> Ember can fill these in:
        </span>
        {VOICES.map((v) => (
          <button
            key={v.id}
            type="button"
            aria-pressed={voice === v.id}
            disabled={busy}
            onClick={() => setVoice(v.id)}
            className={cx(
              "min-h-8 rounded-full border px-3 text-[0.8rem] disabled:opacity-60",
              voice === v.id
                ? "border-gold bg-gold/15 font-semibold text-ink"
                : "border-line text-muted hover:text-ink",
            )}
          >
            {v.name}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={watch}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-gold px-3.5 text-[0.84rem] font-semibold text-bg hover:bg-gold-bright disabled:opacity-60"
          data-testid="premiere-watch"
        >
          <Eye className="h-4 w-4" aria-hidden />
          {watched ? "Watch it again and suggest" : "Watch it and suggest"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={write}
          className="min-h-9 rounded-lg px-2 text-[0.82rem] text-gold hover:underline disabled:opacity-60"
        >
          Just write the story
        </button>
      </div>
      {busy && (
        <p className="text-[0.82rem] text-muted" role="status">
          {act.watch.isPending
            ? "Ember is watching it and listening… a long video takes a minute or two."
            : "Ember is writing…"}
        </p>
      )}
      {error && !busy && (
        <p className="text-[0.82rem] text-amber" role="alert">
          {error.message}
        </p>
      )}
      {!busy && (s?.saw || (!s && watched?.saw)) && (
        <p className="text-[0.8rem] leading-relaxed text-muted" data-testid="premiere-saw">
          <span className="font-semibold text-ink">What Ember saw: </span>
          {s?.saw || watched?.saw}
          {s?.listenNote && <span className="block text-faint">{s.listenNote}.</span>}
        </p>
      )}
      {s && !busy && s.titles.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[0.76rem] font-semibold uppercase tracking-wide text-faint">Titles</p>
          <div className="flex flex-wrap gap-1.5">
            {s.titles.map((t) => chip(t, () => onUse({ title: t }), "premiere-title-idea"))}
          </div>
        </div>
      )}
      {s && !busy && s.taglines.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[0.76rem] font-semibold uppercase tracking-wide text-faint">
            Taglines
          </p>
          <div className="flex flex-wrap gap-1.5">
            {s.taglines.map((t) => chip(t, () => onUse({ tagline: t }), "premiere-tagline-idea"))}
          </div>
        </div>
      )}
      {stories && stories.length > 0 && !busy && (
        <div className="space-y-1.5">
          <p className="text-[0.76rem] font-semibold uppercase tracking-wide text-faint">
            The story
          </p>
          <ul className="grid gap-2 @md:grid-cols-2">
            {stories.map((d, i) => (
              <li
                key={i}
                className="flex flex-col gap-2 rounded-lg border border-line bg-raised/40 p-3"
              >
                <p className="flex-1 text-[0.86rem] leading-relaxed text-ink">{d}</p>
                <button
                  type="button"
                  onClick={() => onUse({ description: d })}
                  className="self-start rounded-lg bg-gold px-3 py-1.5 text-[0.8rem] font-semibold text-bg hover:bg-gold-bright"
                >
                  Use this
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-[0.76rem] text-faint">
        Ember looks through the video and listens to what&apos;s said (when Hearth&apos;s voice is
        set up), and uses the details you entered. Tap a suggestion to use it. She won&apos;t make
        up names, places or events, so the people and their roles you add make it better.
      </p>
    </div>
  );
}
