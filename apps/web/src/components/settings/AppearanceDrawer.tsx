import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { ThemePicker } from "./ThemePicker";
import { LayoutPicker } from "./LayoutPicker";

/**
 * Appearance (UI lab): Themes and Layout in a panel that slides over the page you are on, so the
 * Lair behind it changes as you pick. Opened from the side menu's Settings or Instrument's More.
 */
const EVENT = "appearance-open";
export const openAppearance = () => window.dispatchEvent(new Event(EVENT));

export function AppearanceDrawer() {
  const [open, setOpen] = useState(false);
  // Where it was dragged to, from its usual place at the right (kept for this visit).
  const [off, setOff] = useState({ x: 0, y: 0 });
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  if (!open) return null;
  return (
    <aside
      className="appearance-drawer fixed top-3 right-3 bottom-3 z-[90] flex w-[min(38rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl border border-line-strong bg-[#0d0a08] shadow-[0_30px_90px_-20px_rgba(0,0,0,0.85)]"
      aria-label="Appearance"
      data-testid="appearance-drawer"
      style={{ transform: `translate(${off.x}px, ${off.y}px)` }}
    >
      {/* Drag the title bar to move it; double-click puts it back. */}
      <div
        className="flex cursor-grab items-center justify-between border-b border-line px-5 py-3 select-none active:cursor-grabbing"
        onDoubleClick={() => setOff({ x: 0, y: 0 })}
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
          const sx = e.clientX - off.x;
          const sy = e.clientY - off.y;
          const box = e.currentTarget.parentElement!.getBoundingClientRect();
          const base = { left: box.left - off.x, top: box.top - off.y };
          const move = (ev: PointerEvent) => {
            const x = ev.clientX - sx;
            const y = ev.clientY - sy;
            // Keep at least the title bar on screen.
            setOff({
              x: Math.min(
                Math.max(x, 80 - base.left - box.width),
                window.innerWidth - 80 - base.left,
              ),
              y: Math.min(Math.max(y, -base.top), window.innerHeight - 60 - base.top),
            });
          };
          const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
          };
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", up);
        }}
      >
        <p className="font-display text-[1.05rem] text-ink">Appearance</p>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Close appearance"
          className="grid h-9 w-9 place-items-center rounded-full text-faint hover:bg-raised hover:text-ink"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <ThemePicker />
        <LayoutPicker />
      </div>
    </aside>
  );
}
