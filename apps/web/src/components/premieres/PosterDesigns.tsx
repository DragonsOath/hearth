import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import {
  POSTER_STYLES,
  premiereProfile,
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

/**
 * Every design drawn from the picked still, redrawn as the words change. Returns a picture for
 * each design (undefined while drawing, or when there's no still yet).
 */
export function usePosterArt(
  videoId: string,
  details: PremiereDetails,
  people: PremierePerson[],
  frames: PremiereFrames | undefined,
): { art: Partial<Record<PosterStyle, string>>; busy: boolean } {
  // The drawings, with the inputs they were drawn from: stale ones are never shown.
  const [drawn, setDrawn] = useState<{ key: string; art: Partial<Record<PosterStyle, string>> }>();
  const n = details.posterFrame;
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
  const key = JSON.stringify([videoId, n, text]);
  useEffect(() => {
    if (n === undefined || !frames) return;
    let live = true;
    // A short pause so typing a title doesn't redraw on every key.
    const t = window.setTimeout(async () => {
      try {
        const list = frames.frames;
        const at = list.findIndex((f) => f.n === n);
        const other = list[(at + Math.floor(list.length / 2)) % list.length]?.n ?? n;
        const [still, second] = await Promise.all([
          loadImage(frameSrc(videoId, n)),
          loadImage(frameSrc(videoId, other)),
          posterFonts(),
        ]);
        const person = await cutout(`${videoId}:${n}`, still);
        if (!live) return;
        const next: Partial<Record<PosterStyle, string>> = {};
        for (const s of POSTER_STYLES) {
          next[s.id] = DRAW[s.id]({ still, second, person, text }).toDataURL("image/jpeg", 0.9);
        }
        if (live) setDrawn({ key, art: next });
      } catch {
        if (live) setDrawn({ key, art: {} });
      }
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
    // key carries everything the drawing depends on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, frames]);
  const ready = n !== undefined && !!frames;
  // While a redraw is on its way the last drawing stays up, so the poster doesn't flash empty.
  return { art: ready ? (drawn?.art ?? {}) : {}, busy: ready && drawn?.key !== key };
}

/** The designs to choose from, each built from the same still. */
export function PosterDesigns({
  art,
  busy,
  picked,
  onPick,
}: {
  art: Partial<Record<PosterStyle, string>>;
  busy: boolean;
  picked: PosterStyle;
  onPick: (s: PosterStyle) => void;
}) {
  return (
    <ul
      className="grid grid-cols-2 gap-3 @md:grid-cols-4"
      aria-label="Poster designs"
      data-testid="premiere-designs"
    >
      {POSTER_STYLES.map((s) => (
        <li key={s.id}>
          <button
            type="button"
            onClick={() => onPick(s.id)}
            aria-pressed={picked === s.id}
            className={cx("group block w-full text-left")}
          >
            <span
              className={cx(
                "relative block aspect-[2/3] overflow-hidden rounded-lg border-2 bg-[#0b0806]",
                picked === s.id
                  ? "border-gold"
                  : "border-transparent group-hover:border-line-strong",
              )}
            >
              {art[s.id] ? (
                <img src={art[s.id]} alt="" className="h-full w-full object-cover" />
              ) : (
                <span className={cx("absolute inset-0", busy && "animate-pulse bg-white/5")} />
              )}
              {picked === s.id && (
                <span className="absolute top-1.5 left-1.5 grid h-6 w-6 place-items-center rounded-full bg-gold text-bg">
                  <Check className="h-3.5 w-3.5" aria-hidden />
                </span>
              )}
            </span>
            <span className="mt-1.5 block text-[0.84rem] font-semibold text-ink">{s.name}</span>
            <span className="block text-[0.76rem] text-faint">{s.hint}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
