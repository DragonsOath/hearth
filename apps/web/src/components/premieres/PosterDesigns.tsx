import { useEffect, useState } from "react";
import { Check, Sparkles } from "lucide-react";
import {
  POSTER_STYLES,
  premiereProfile,
  type EmberPoster,
  type PosterStyle,
  type PremiereDetails,
  type PremiereFrames,
  type PremierePerson,
} from "@dragon-control/core";
import { frameSrc } from "../../data/premieres";
import { cx } from "../ui";
import { cutout } from "./cutout";
import { DRAW, posterFonts, type PosterText } from "./posterArt";
import { longDate } from "./Poster";

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((ok, no) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => no(new Error("That still didn't load."));
    i.src = src;
  });

/** The poster still nearest the moment Ember picked. */
const nearest = (frames: PremiereFrames, atSec: number) =>
  frames.frames.reduce<PremiereFrames["frames"][number] | undefined>(
    (best, f) => (!best || Math.abs(f.atSec - atSec) < Math.abs(best.atSec - atSec) ? f : best),
    undefined,
  )?.n;

/**
 * Every design drawn, redrawn as the words change: Ember's from the still and direction she chose
 * after watching (when she has), the others from the picked still. Returns a picture for each
 * design (undefined while drawing, or with nothing to draw from yet), and Ember's still.
 */
export function usePosterArt(
  videoId: string,
  details: PremiereDetails,
  people: PremierePerson[],
  frames: PremiereFrames | undefined,
  plan?: EmberPoster,
): { art: Partial<Record<PosterStyle, string>>; busy: boolean; emberFrame?: number } {
  // The drawings, with the inputs they were drawn from: stale ones are never shown.
  const [drawn, setDrawn] = useState<{ key: string; art: Partial<Record<PosterStyle, string>> }>();
  const n = details.posterFrame;
  const emberFrame = plan && frames ? nearest(frames, plan.atSec) : undefined;
  const cast = details.cast
    .map((c) => people.find((p) => p.id === c.personId)?.name)
    .filter((x): x is string => Boolean(x));
  const text: PosterText = {
    title: details.title || "Untitled",
    tagline: details.tagline,
    date: longDate(details.date),
    cast,
    maker: details.maker,
    profile: premiereProfile(details.profile),
    durationSec: frames?.durationSec,
  };
  const key = JSON.stringify([videoId, n, text, plan, emberFrame]);
  useEffect(() => {
    if ((n === undefined && emberFrame === undefined) || !frames) return;
    let live = true;
    // A short pause so typing a title doesn't redraw on every key.
    const t = window.setTimeout(async () => {
      const next: Partial<Record<PosterStyle, string>> = {};
      try {
        await posterFonts();
        if (n !== undefined) {
          const list = frames.frames;
          const at = list.findIndex((f) => f.n === n);
          const other = list[(at + Math.floor(list.length / 2)) % list.length]?.n ?? n;
          const [still, second] = await Promise.all([
            loadImage(frameSrc(videoId, n)),
            loadImage(frameSrc(videoId, other)),
          ]);
          const person = await cutout(`${videoId}:${n}`, still);
          if (!live) return;
          for (const s of POSTER_STYLES) {
            if (s.id === "ember") continue;
            next[s.id] = DRAW[s.id]({ still, second, person, text })?.toDataURL("image/jpeg", 0.9);
          }
        }
        if (plan && emberFrame !== undefined) {
          const still = await loadImage(frameSrc(videoId, emberFrame));
          const person =
            plan.layout === "hero" ? await cutout(`${videoId}:${emberFrame}`, still) : undefined;
          if (!live) return;
          next.ember = DRAW.ember({ still, person, text, plan })?.toDataURL("image/jpeg", 0.9);
        }
        if (live) setDrawn({ key, art: next });
      } catch {
        if (live) setDrawn({ key, art: next });
      }
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
    // key carries everything the drawing depends on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, frames]);
  const ready = (n !== undefined || emberFrame !== undefined) && !!frames;
  // While a redraw is on its way the last drawing stays up, so the poster doesn't flash empty.
  return {
    art: ready ? (drawn?.art ?? {}) : {},
    busy: ready && drawn?.key !== key,
    ...(emberFrame !== undefined ? { emberFrame } : {}),
  };
}

/** The designs to choose from: Ember's for this video first, then the others from the same still. */
export function PosterDesigns({
  art,
  busy,
  picked,
  idea,
  onPick,
}: {
  art: Partial<Record<PosterStyle, string>>;
  busy: boolean;
  picked: PosterStyle;
  /** Ember's idea behind her design, once she has made one. */
  idea?: string;
  onPick: (s: PosterStyle) => void;
}) {
  return (
    <ul
      className="grid grid-cols-2 gap-3 @md:grid-cols-3 @3xl:grid-cols-5"
      aria-label="Poster designs"
      data-testid="premiere-designs"
    >
      {POSTER_STYLES.map((s) => {
        const waiting = s.id === "ember" && !art.ember && !busy;
        return (
          <li key={s.id}>
            <button
              type="button"
              onClick={() => onPick(s.id)}
              disabled={waiting}
              aria-pressed={picked === s.id}
              className={cx("group block w-full text-left disabled:cursor-default")}
              data-testid={`premiere-design-${s.id}`}
            >
              <span
                className={cx(
                  "relative block aspect-[2/3] overflow-hidden rounded-lg border-2 bg-[#0b0806]",
                  picked === s.id
                    ? "border-gold"
                    : "border-transparent group-hover:border-line-strong",
                  waiting && "border-dashed !border-line",
                )}
              >
                {art[s.id] ? (
                  <img src={art[s.id]} alt="" className="h-full w-full object-cover" />
                ) : waiting ? (
                  <span className="absolute inset-0 grid place-items-center p-4 text-center text-[0.8rem] text-muted">
                    <span>
                      <Sparkles className="mx-auto mb-2 h-5 w-5 text-gold" aria-hidden />
                      Press <b className="text-ink">Watch it and suggest</b> above and Ember designs
                      a poster for this video.
                    </span>
                  </span>
                ) : (
                  <span className={cx("absolute inset-0", busy && "animate-pulse bg-white/5")} />
                )}
                {picked === s.id && art[s.id] && (
                  <span className="absolute top-1.5 left-1.5 grid h-6 w-6 place-items-center rounded-full bg-gold text-bg">
                    <Check className="h-3.5 w-3.5" aria-hidden />
                  </span>
                )}
              </span>
              <span className="mt-1.5 block text-[0.84rem] font-semibold text-ink">{s.name}</span>
              <span className="block text-[0.76rem] text-faint">
                {s.id === "ember" && idea ? idea : s.hint}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
