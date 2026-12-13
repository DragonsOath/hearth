import { useState } from "react";
import { Clapperboard, Download, Mic, RotateCcw, Sparkles } from "lucide-react";
import {
  DEFAULT_NARRATOR,
  TRAILER_LENGTHS,
  TRAILER_NARRATORS,
  narratorOf,
  type PremiereDetails,
  type TrailerLength,
  type TrailerNarrator,
} from "@dragon-control/core";
import { trailerSrc, usePremiereActions, usePremiereTrailer } from "../../data/premieres";
import { Button, cx } from "../ui";
import { ElevenLabsNarrator } from "./ElevenLabsNarrator";

const LENGTH_WORDS: Record<TrailerLength, string> = {
  10: "10 seconds",
  30: "30 seconds",
  60: "1 minute",
};

/**
 * The trailer (12-08, the owner: "I don't know how to make a proper trailer with home videos"):
 * pick a length, optionally have a narrator read a few lines Ember wrote from the details (12-09:
 * a choice of trailer voices, since her chat voice sounded like an assistant), and Hearth cuts the video's liveliest moments together and ends on the poster. Plays
 * here, saves as a file, and goes to Plex or Jellyfin with the rest when ticked there.
 */
export function Trailer({
  videoId,
  details,
  poster,
}: {
  videoId: string;
  details: PremiereDetails;
  /** The poster as drawn (a JPEG data URL): the trailer's last shot. */
  poster?: string;
}) {
  const act = usePremiereActions();
  const t = usePremiereTrailer(videoId);
  const [lengthSec, setLength] = useState<TrailerLength>(30);
  const [voice, setVoice] = useState(true);
  const [narrator, setNarrator] = useState<TrailerNarrator>(DEFAULT_NARRATOR);
  /** An ElevenLabs voice, when one is picked: it reads instead of the built-in narrator. */
  const [eleven, setEleven] = useState<{ id: string; name: string }>();
  const [lines, setLines] = useState("");
  const status = t.data;
  const making = status?.state === "making" || act.makeTrailer.isPending;
  const list = lines
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const write = () =>
    act.trailerScript.mutate(
      { id: videoId, details, lengthSec },
      { onSuccess: (r) => setLines(r.lines.join("\n")) },
    );
  const make = () =>
    poster &&
    act.makeTrailer.mutate({
      id: videoId,
      poster: poster.split(",")[1]!,
      lengthSec,
      voice,
      lines: voice ? list : [],
      ...(eleven
        ? { narrator: `el:${eleven.id}` as const, narratorName: eleven.name }
        : { narrator }),
    });

  return (
    <div className="space-y-4" data-testid="premiere-trailer">
      {status?.state === "ready" && !making && (
        <div className="space-y-2">
          <video
            key={status.madeAt}
            src={trailerSrc(videoId, status)}
            controls
            playsInline
            preload="metadata"
            className="aspect-video w-full rounded-xl bg-black"
            data-testid="premiere-trailer-video"
          />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[0.8rem] text-muted">
            <span>
              {LENGTH_WORDS[(status.lengthSec ?? 30) as TrailerLength]}
              {status.voice
                ? `, read by ${status.narratorName ?? narratorOf(status.narrator).name}`
                : ", the video's own sound"}
            </span>
            <a
              href={trailerSrc(videoId, status, true)}
              download="trailer.mp4"
              className="inline-flex min-h-9 items-center gap-1.5 text-gold hover:underline"
            >
              <Download className="h-4 w-4" aria-hidden /> Save it
            </a>
          </div>
        </div>
      )}

      {making ? (
        <div className="space-y-2 rounded-xl border border-line p-3" role="status">
          <p className="text-[0.86rem] text-ink">
            {status?.step ?? "Starting"}
            <span className="text-faint">. This takes a minute or two.</span>
          </p>
          <div className="h-1.5 overflow-hidden rounded-full bg-line">
            <div
              className="h-full rounded-full bg-gold transition-[width] duration-500"
              style={{ width: `${status?.progress ?? 2}%` }}
            />
          </div>
        </div>
      ) : (
        <div className="space-y-3.5">
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="radiogroup"
            aria-label="Length"
          >
            {TRAILER_LENGTHS.map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={lengthSec === n}
                onClick={() => setLength(n)}
                className={cx(
                  "min-h-9 rounded-full border px-3 text-[0.82rem]",
                  lengthSec === n
                    ? "border-gold bg-gold/15 font-semibold text-ink"
                    : "border-line text-muted hover:text-ink",
                )}
              >
                {LENGTH_WORDS[n]}
              </button>
            ))}
          </div>

          <label className="flex min-h-9 cursor-pointer items-center gap-2 text-[0.86rem] text-ink">
            <input
              type="checkbox"
              checked={voice}
              onChange={(e) => setVoice(e.target.checked)}
              className="h-4 w-4 accent-[var(--color-gold)]"
              data-testid="premiere-trailer-voice"
            />
            <Mic className="h-4 w-4 text-gold" aria-hidden /> A narrator reads a voiceover
          </label>

          {voice && (
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="radiogroup"
              aria-label="Narrator"
              data-testid="premiere-trailer-narrator"
            >
              {TRAILER_NARRATORS.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  role="radio"
                  aria-checked={!eleven && narrator === n.id}
                  title={n.hint}
                  onClick={() => {
                    setNarrator(n.id);
                    setEleven(undefined);
                  }}
                  className={cx(
                    "min-h-9 rounded-full border px-3 text-[0.82rem]",
                    !eleven && narrator === n.id
                      ? "border-gold bg-gold/15 font-semibold text-ink"
                      : "border-line text-muted hover:text-ink",
                  )}
                >
                  {n.name}
                </button>
              ))}
              <span className="text-[0.76rem] text-faint">
                {eleven ? `ElevenLabs: ${eleven.name}` : narratorOf(narrator).hint}
              </span>
            </div>
          )}

          {voice && <ElevenLabsNarrator selected={eleven?.id} onPick={setEleven} />}

          {voice && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={write}
                  disabled={act.trailerScript.isPending}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-gold/40 px-2.5 text-[0.8rem] text-gold hover:bg-gold/10 disabled:opacity-50"
                  data-testid="premiere-trailer-write"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden />
                  {act.trailerScript.isPending
                    ? "Writing…"
                    : list.length
                      ? "Write it again"
                      : "Have Ember write the lines"}
                </button>
                <span className="text-[0.76rem] text-faint">
                  Ember writes them only from your details. Change anything; one line per line.
                </span>
              </div>
              {act.trailerScript.error && (
                <p className="text-[0.8rem] text-amber" role="alert">
                  {act.trailerScript.error.message}
                </p>
              )}
              <textarea
                value={lines}
                onChange={(e) => setLines(e.target.value)}
                aria-label="What the narrator says, one line per line"
                placeholder={
                  "This summer, one family hits the open road.\nThree states, two flat tires, and nobody wants to go home.\nThe Road Trip... a family film."
                }
                className="min-h-28 w-full rounded-lg border border-line bg-raised px-3 py-2 text-[0.9rem] leading-relaxed text-ink"
                data-testid="premiere-trailer-lines"
              />
            </div>
          )}

          <Button
            className="w-full @md:w-auto"
            disabled={!poster || (voice && !list.length)}
            onClick={make}
            data-testid="premiere-trailer-make"
          >
            {status?.state === "ready" ? (
              <RotateCcw className="h-4 w-4" aria-hidden />
            ) : (
              <Clapperboard className="h-4 w-4" aria-hidden />
            )}
            {status?.state === "ready" ? "Make it again" : "Make the trailer"}
          </Button>
          {!poster && (
            <p className="text-[0.78rem] text-faint">
              Pick a still for the poster first: the trailer ends on it.
            </p>
          )}
        </div>
      )}

      {(act.makeTrailer.error || status?.state === "failed") && !making && (
        <p className="text-[0.8rem] text-amber" role="alert">
          {act.makeTrailer.error?.message ?? status?.error}
        </p>
      )}
    </div>
  );
}
