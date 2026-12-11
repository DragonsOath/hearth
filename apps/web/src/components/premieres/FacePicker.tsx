import { useEffect, useRef, useState, type PointerEvent } from "react";
import { X } from "lucide-react";
import type { PremiereFrames, PremierePerson } from "@dragon-control/core";
import { frameSrc, personSrc } from "../../data/premieres";
import { Button, cx } from "../ui";

/**
 * Name someone from a still (12-07, the owner: "pull the images of the people in the video ...
 * select which ones go in the cast and give them a name, and it should store that name for later
 * use"). Pick a still, drag a box around their face, then type a new name or choose someone already
 * named (their photo is replaced). Hearth keeps the face and the name for every video after.
 */

type Box = { x: number; y: number; w: number; h: number };
const START: Box = { x: 0.35, y: 0.2, w: 0.3, h: 0.45 };

export function FacePicker({
  videoId,
  frames,
  people,
  busy,
  error,
  onSave,
  onClose,
}: {
  videoId: string;
  frames: PremiereFrames;
  people: PremierePerson[];
  busy: boolean;
  error?: string;
  onSave: (b: { name: string; existing?: string; frame: number; box: Box }) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState(frames.frames[0]?.n ?? 0);
  const [box, setBox] = useState<Box>(START);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [name, setName] = useState("");
  const [existing, setExisting] = useState<string>("");
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const at = (e: PointerEvent) => {
    const r = area.current!.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = at(e);
    setDrag(p);
    setBox({ x: p.x, y: p.y, w: 0, h: 0 });
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const p = at(e);
    setBox({
      x: Math.min(drag.x, p.x),
      y: Math.min(drag.y, p.y),
      w: Math.abs(p.x - drag.x),
      h: Math.abs(p.y - drag.y),
    });
  };
  const up = () => {
    setDrag(null);
    // A click without a drag: a box around where they clicked.
    setBox((b) =>
      b.w < 0.03 || b.h < 0.03
        ? {
            x: Math.max(0, Math.min(0.8, b.x - 0.1)),
            y: Math.max(0, Math.min(0.7, b.y - 0.15)),
            w: 0.2,
            h: 0.3,
          }
        : b,
    );
  };
  const chosen = people.find((p) => p.id === existing);
  const ready = Boolean(chosen || name.trim());

  return (
    <dialog
      ref={ref}
      aria-label="Name someone from a still"
      onClose={onClose}
      className="m-auto max-h-[92vh] w-[min(52rem,calc(100vw-1.5rem))] max-w-none overflow-y-auto rounded-2xl border border-line-strong bg-panel p-0 text-ink shadow-2xl backdrop:bg-black/75 backdrop:backdrop-blur-sm"
      data-testid="premiere-face-picker"
    >
      <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
        <div>
          <h2 className="font-display text-[1.35rem] leading-tight">Name someone</h2>
          <p className="mt-1 text-[0.84rem] text-muted">
            Pick a still, drag a box around their face, and give them a name. You only do this once
            per person.
          </p>
        </div>
        <button
          type="button"
          aria-label="Close"
          onClick={() => ref.current?.close()}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted hover:bg-raised hover:text-ink"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="grid gap-5 p-5 md:grid-cols-[minmax(0,1fr)_15rem]">
        <div className="space-y-3">
          <div
            ref={area}
            className="relative touch-none overflow-hidden rounded-lg bg-black select-none"
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            data-testid="premiere-face-area"
          >
            <img
              src={frameSrc(videoId, frame)}
              alt="The chosen still"
              className="block w-full"
              draggable={false}
            />
            <div
              className="pointer-events-none absolute rounded-md border-2 border-gold shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]"
              style={{
                left: `${box.x * 100}%`,
                top: `${box.y * 100}%`,
                width: `${box.w * 100}%`,
                height: `${box.h * 100}%`,
              }}
            />
          </div>
          <ul className="grid grid-cols-4 gap-2 sm:grid-cols-8" aria-label="Stills">
            {frames.frames.map((f) => (
              <li key={f.n}>
                <button
                  type="button"
                  onClick={() => setFrame(f.n)}
                  aria-pressed={f.n === frame}
                  aria-label={`Still at ${Math.floor(f.atSec / 60)}:${String(Math.floor(f.atSec % 60)).padStart(2, "0")}`}
                  className={cx(
                    "block w-full overflow-hidden rounded-md border-2",
                    f.n === frame
                      ? "border-gold"
                      : "border-transparent opacity-70 hover:opacity-100",
                  )}
                >
                  <img
                    src={frameSrc(videoId, f.n)}
                    alt=""
                    className="aspect-video w-full object-cover"
                  />
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="space-y-4">
          <label className="block text-[0.84rem] text-muted">
            Their name
            <input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (e.target.value) setExisting("");
              }}
              placeholder="Name"
              className="mt-1 block min-h-11 w-full rounded-lg border border-line bg-raised px-3 text-[0.92rem] text-ink placeholder:text-faint"
              data-testid="premiere-face-name"
            />
          </label>
          {people.length > 0 && (
            <div>
              <p className="text-[0.84rem] text-muted">Or someone you've named</p>
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {people.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      aria-pressed={existing === p.id}
                      onClick={() => {
                        setExisting(existing === p.id ? "" : p.id);
                        setName("");
                      }}
                      className={cx(
                        "inline-flex min-h-9 items-center gap-1.5 rounded-full border py-0.5 pr-3 pl-0.5 text-[0.8rem]",
                        existing === p.id
                          ? "border-gold bg-gold/15 text-ink"
                          : "border-line text-muted hover:text-ink",
                      )}
                    >
                      <Face person={p} className="h-7 w-7" />
                      {p.name}
                    </button>
                  </li>
                ))}
              </ul>
              {chosen && (
                <p className="mt-2 text-[0.78rem] text-faint">
                  This face becomes {chosen.name}&apos;s photo.
                </p>
              )}
            </div>
          )}
          {error && (
            <p className="text-[0.82rem] text-amber" role="alert">
              {error}
            </p>
          )}
          <Button
            tone="primary"
            disabled={!ready || busy}
            onClick={() =>
              onSave({
                name: name.trim(),
                ...(chosen ? { existing: chosen.id } : {}),
                frame,
                box,
              })
            }
            data-testid="premiere-face-save"
          >
            {busy ? "Saving…" : chosen ? `Use for ${chosen.name}` : "Save this person"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}

/** A person's face, or their initials until one is cropped. */
export function Face({ person, className }: { person: PremierePerson; className?: string }) {
  const src = personSrc(person);
  const initials = person.name
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return src ? (
    <img src={src} alt="" className={cx("shrink-0 rounded-full object-cover", className)} />
  ) : (
    <span
      className={cx(
        "grid shrink-0 place-items-center rounded-full bg-raised text-[0.7rem] font-semibold text-muted",
        className,
      )}
      aria-hidden
    >
      {initials}
    </span>
  );
}
