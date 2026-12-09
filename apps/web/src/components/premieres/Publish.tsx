import { useState } from "react";
import { Send } from "lucide-react";
import type { PremiereVideo } from "@dragon-control/core";
import { usePremiereActions, usePremiereTrailer } from "../../data/premieres";
import { Button } from "../ui";

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/**
 * Send to Jellyfin (12-08): the title, story, tagline, date, kind and cast go onto this video in
 * the library, with the poster as drawn here, a backdrop and each person's photo. Says exactly
 * what went and what didn't. The video file itself is never changed.
 */
export function Publish({
  videoId,
  poster,
  published,
  beforeSend,
}: {
  videoId: string;
  /** The picked design, drawn (a JPEG data URL); undefined until it's drawn. */
  poster?: string;
  published?: PremiereVideo["published"];
  /** Saves what's on screen first, so the newest details are what's sent. */
  beforeSend: () => Promise<unknown>;
}) {
  const act = usePremiereActions();
  const r = act.publish.data;
  const trailer = usePremiereTrailer(videoId).data;
  const [withTrailer, setWithTrailer] = useState(true);
  const hasTrailer = trailer?.state === "ready";
  return (
    <div className="mt-3 space-y-2" data-testid="premiere-publish">
      <Button
        className="w-full"
        disabled={!poster || act.publish.isPending}
        onClick={() =>
          poster &&
          void beforeSend().then(() =>
            act.publish.mutate({
              id: videoId,
              poster: poster.split(",")[1]!,
              trailer: hasTrailer && withTrailer,
            }),
          )
        }
      >
        <Send className="h-4 w-4" aria-hidden />
        {act.publish.isPending ? "Sending…" : published ? "Send again" : "Send to Jellyfin"}
      </Button>
      {!poster && (
        <p className="text-center text-[0.76rem] text-faint">Pick a still for the poster first.</p>
      )}
      {hasTrailer && (
        <label className="flex cursor-pointer items-start gap-2 text-[0.78rem] text-muted">
          <input
            type="checkbox"
            checked={withTrailer}
            onChange={(e) => setWithTrailer(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-gold)]"
            data-testid="premiere-publish-trailer"
          />
          <span>
            Include the trailer. It&apos;s saved next to the video as its trailer file, the way
            Jellyfin finds one.
          </span>
        </label>
      )}
      {act.publish.error && (
        <p className="text-[0.8rem] text-amber" role="alert">
          {act.publish.error.message}
        </p>
      )}
      {r && !act.publish.isPending ? (
        <div className="text-[0.8rem]" role="status">
          <p className="text-ok">
            Sent to {r.server}: {r.sent.join(", ")}.
          </p>
          {r.missed.length > 0 && (
            <p className="mt-1 text-amber">
              {r.server} didn&apos;t take {r.missed.join(", ")}. Send again to retry.
            </p>
          )}
          <p className="mt-1 text-faint">It can take a minute to show in the app on your TV.</p>
        </div>
      ) : (
        published && (
          <p className="text-center text-[0.76rem] text-faint">
            Last sent to {published.server}, {when(published.at)}
          </p>
        )
      )}
    </div>
  );
}
