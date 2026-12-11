import { useState } from "react";
import { Sparkles } from "lucide-react";
import type { PremiereDetails } from "@dragon-control/core";
import { usePremiereActions } from "../../data/premieres";
import { cx } from "../ui";

const VOICES = [
  { id: "short", name: "Short and simple" },
  { id: "trailer", name: "Movie trailer" },
  { id: "personal", name: "Personal" },
] as const;
type Voice = (typeof VOICES)[number]["id"];

/**
 * Ember drafts the story (12-08): pick a voice, get two versions written only from the details
 * the owner entered (never made-up places or events), use one, and change it as much as you like.
 */
export function StoryDrafts({
  videoId,
  details,
  onUse,
}: {
  videoId: string;
  details: PremiereDetails;
  onUse: (text: string) => void;
}) {
  const act = usePremiereActions();
  const [voice, setVoice] = useState<Voice>("short");
  const drafts = act.story.data?.drafts;
  const write = (v: Voice) => {
    setVoice(v);
    act.story.mutate({ id: videoId, voice: v, details });
  };
  return (
    <div className="space-y-2.5" data-testid="premiere-story-drafts">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 inline-flex items-center gap-1 text-[0.8rem] text-muted">
          <Sparkles className="h-3.5 w-3.5 text-gold" aria-hidden /> Ember can write it:
        </span>
        {VOICES.map((v) => (
          <button
            key={v.id}
            type="button"
            aria-pressed={voice === v.id && !!drafts}
            disabled={act.story.isPending}
            onClick={() => write(v.id)}
            className={cx(
              "min-h-8 rounded-full border px-3 text-[0.8rem] disabled:opacity-60",
              voice === v.id && drafts
                ? "border-gold bg-gold/15 font-semibold text-ink"
                : "border-line text-muted hover:text-ink",
            )}
          >
            {v.name}
          </button>
        ))}
        {drafts && (
          <button
            type="button"
            disabled={act.story.isPending}
            onClick={() => write(voice)}
            className="min-h-8 px-2 text-[0.8rem] text-gold hover:underline disabled:opacity-60"
          >
            Write another
          </button>
        )}
      </div>
      {act.story.isPending && (
        <p className="text-[0.82rem] text-muted" role="status">
          Ember is writing…
        </p>
      )}
      {act.story.error && (
        <p className="text-[0.82rem] text-amber" role="alert">
          {act.story.error.message}
        </p>
      )}
      {drafts && !act.story.isPending && (
        <ul className="grid gap-2 @md:grid-cols-2">
          {drafts.map((d, i) => (
            <li
              key={i}
              className="flex flex-col gap-2 rounded-lg border border-line bg-raised/40 p-3"
            >
              <p className="flex-1 text-[0.86rem] leading-relaxed text-ink">{d}</p>
              <button
                type="button"
                onClick={() => onUse(d)}
                className="self-start rounded-lg bg-gold px-3 py-1.5 text-[0.8rem] font-semibold text-bg hover:bg-gold-bright"
              >
                Use this
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[0.76rem] text-faint">
        Ember only uses the details above (title, kind, date, the people and their roles). It
        won&apos;t make up places or events, so the more you fill in, the better it reads.
      </p>
    </div>
  );
}
