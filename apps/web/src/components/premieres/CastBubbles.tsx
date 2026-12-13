import { useRef } from "react";
import { Film, ImageUp } from "lucide-react";
import type { PremiereCredit, PremierePerson, PremiereProfileInfo } from "@dragon-control/core";
import { personSrc, usePremiereActions } from "../../data/premieres";

/** A picture from this device, cropped square around its middle and sized for a cast bubble. */
async function squareJpeg(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const c = document.createElement("canvas");
  c.width = c.height = 400;
  // A little above the middle: faces in portraits sit in the upper half.
  const y = Math.max(0, Math.min(bitmap.height - side, (bitmap.height - side) * 0.3));
  c.getContext("2d")!.drawImage(bitmap, (bitmap.width - side) / 2, y, side, side, 0, 0, 400, 400);
  bitmap.close();
  return c.toDataURL("image/jpeg", 0.88).split(",")[1]!;
}

/** The maker's bubble before they're in People (they're added when a picture is chosen). */
const MAKER = "\u0000maker";

/**
 * The cast as it shows on the TV (12-08): round photos with the name and role under each, the way
 * Plex and Jellyfin show a film's cast. Each photo can come from the video or from this device (a
 * phone's own picker also reaches Google Photos, Google Drive or Proton Drive when those apps are
 * installed, with no sign-in in Hearth).
 */
export function CastBubbles({
  cast,
  people,
  profile,
  maker,
  onFromVideo,
}: {
  cast: PremiereCredit[];
  people: PremierePerson[];
  profile: PremiereProfileInfo;
  maker?: string;
  onFromVideo: () => void;
}) {
  const act = usePremiereActions();
  const file = useRef<HTMLInputElement>(null);
  const forId = useRef<string>(undefined);
  const named = cast
    .map((c) => ({ c, p: people.find((x) => x.id === c.personId) }))
    .filter((x): x is { c: PremiereCredit; p: PremierePerson } => Boolean(x.p));
  // The maker's bubble works like the cast's: its photo is kept with that name in People.
  const makerPerson = maker
    ? people.find((p) => p.name.trim().toLowerCase() === maker.trim().toLowerCase())
    : undefined;
  const makerSrc = makerPerson ? personSrc(makerPerson) : undefined;
  if (!named.length && !maker) return null;
  return (
    <div className="rounded-xl border border-line bg-black/30 p-4" data-testid="premiere-bubbles">
      <p className="mb-3 text-[0.78rem] tracking-wide text-faint uppercase">
        How it shows on the TV
      </p>
      <ul className="flex flex-wrap gap-5">
        {named.map(({ c, p }) => {
          const src = personSrc(p);
          return (
            <li key={p.id} className="w-24 text-center">
              {src ? (
                <img src={src} alt="" className="mx-auto h-24 w-24 rounded-full object-cover" />
              ) : (
                <span className="mx-auto grid h-24 w-24 place-items-center rounded-full bg-raised text-[1.6rem] font-semibold text-faint">
                  {p.name.slice(0, 1).toUpperCase()}
                </span>
              )}
              <p className="mt-1.5 truncate text-[0.82rem] font-semibold text-ink">{p.name}</p>
              <p className="truncate text-[0.74rem] text-faint">{c.role || profile.cast}</p>
              <div className="mt-1 flex justify-center gap-1">
                <button
                  type="button"
                  onClick={onFromVideo}
                  className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-raised hover:text-ink"
                  aria-label={`Pick ${p.name}'s photo from the video`}
                  title="From the video"
                >
                  <Film className="h-4 w-4" aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    forId.current = p.id;
                    file.current?.click();
                  }}
                  className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-raised hover:text-ink"
                  aria-label={`Choose ${p.name}'s photo from this device`}
                  title="From this device"
                >
                  <ImageUp className="h-4 w-4" aria-hidden />
                </button>
              </div>
            </li>
          );
        })}
        {maker && (
          <li className="w-24 text-center" data-testid="premiere-maker-bubble">
            {makerSrc ? (
              <img src={makerSrc} alt="" className="mx-auto h-24 w-24 rounded-full object-cover" />
            ) : (
              <span className="mx-auto grid h-24 w-24 place-items-center rounded-full bg-raised text-[1.6rem] font-semibold text-faint">
                {maker.slice(0, 1).toUpperCase()}
              </span>
            )}
            <p className="mt-1.5 truncate text-[0.82rem] font-semibold text-ink">{maker}</p>
            <p className="truncate text-[0.74rem] text-faint">{profile.maker}</p>
            <div className="mt-1 flex justify-center gap-1">
              <button
                type="button"
                onClick={onFromVideo}
                className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-raised hover:text-ink"
                aria-label={`Pick ${maker}'s photo from the video`}
                title="From the video"
              >
                <Film className="h-4 w-4" aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => {
                  forId.current = makerPerson?.id ?? MAKER;
                  file.current?.click();
                }}
                className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-raised hover:text-ink"
                aria-label={`Choose ${maker}'s photo from this device`}
                title="From this device"
              >
                <ImageUp className="h-4 w-4" aria-hidden />
              </button>
            </div>
          </li>
        )}
      </ul>
      <input
        ref={file}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f || !forId.current) return;
          const jpeg = await squareJpeg(f);
          // The maker isn't in People yet: add them by that name, then give them the picture.
          const id =
            forId.current === MAKER && maker
              ? (await act.addPerson.mutateAsync({ name: maker.trim() })).id
              : forId.current;
          act.setPhoto.mutate({ id, jpeg });
        }}
      />
      {act.addPerson.error && (
        <p className="mt-2 text-[0.8rem] text-amber" role="alert">
          {act.addPerson.error.message}
        </p>
      )}
      {act.setPhoto.isPending && (
        <p className="mt-2 text-[0.8rem] text-muted" role="status">
          Saving the photo…
        </p>
      )}
      {act.setPhoto.error && (
        <p className="mt-2 text-[0.8rem] text-amber" role="alert">
          {act.setPhoto.error.message}
        </p>
      )}
    </div>
  );
}
