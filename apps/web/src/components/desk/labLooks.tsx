import { useEffect, useRef, useState, type ReactNode } from "react";
import { MessageCircle, Minus, X } from "lucide-react";
import type { Workspace } from "@dragon-control/core";
import { cx, Monogram } from "../ui";
import { DragonEmblem } from "../shell/DragonEmblem";
import { ToolImage } from "../panels/ToolImage";
import { keyOf, type Panel } from "./layout";
import { InstrumentDesk } from "./instrument";

/**
 * UI lab only (never shipped): other ways to lay out Ember's chat and the app panels, switched
 * live. Every panel is Hearth's own, unchanged; only where it sits and how you move between them
 * differs. Kept in this browser.
 */

export type Look = "instrument" | "classic" | "sheets" | "dock" | "windows";
const KEY = "lab-look";
const EVENT = "lab-look-change";

function readLook(): Look {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "instrument" || v === "sheets" || v === "dock" || v === "windows" || v === "classic")
      return v;
  } catch {
    /* private window: the default */
  }
  return "instrument";
}

export function setLook(l: Look) {
  try {
    localStorage.setItem(KEY, l);
  } catch {
    /* ignore */
  }
  document.documentElement.dataset.look = l;
  window.dispatchEvent(new Event(EVENT));
}

export function useLabLook(): Look {
  const [look, set] = useState<Look>(readLook);
  useEffect(() => {
    document.documentElement.dataset.look = look;
    const on = () => set(readLook());
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, [look]);
  return look;
}

export const LOOKS: { id: Look; name: string; blurb: string }[] = [
  {
    id: "classic",
    name: "Classic",
    blurb: "Hearth's regular Lair: Ember's chat with several app panels side by side on one screen.",
  },
  { id: "instrument", name: "Instrument", blurb: "A watch dial: systems on the bezel, Ember below." },
  { id: "sheets", name: "Sheets", blurb: "Open apps stack like sheets; the one you're on comes forward." },
  { id: "dock", name: "Dock", blurb: "One app at a time, the rest in a dock." },
  { id: "windows", name: "Windows", blurb: "Open apps are windows you move, resize, and arrange." },
];

/** The layout choices as a short list: the side menu's fold-out and Instrument's More menu. */
export function LayoutChoices({ className }: { className?: string }) {
  const look = useLabLook();
  // Opened at the bottom of a scrolling menu: bring the choices into view.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <div ref={ref} role="radiogroup" aria-label="Layout" className={className}>
      {LOOKS.map((l) => (
        <button
          key={l.id}
          type="button"
          role="radio"
          aria-checked={look === l.id}
          onClick={() => setLook(l.id)}
          className={cx(
            "flex min-h-9 w-full items-center rounded-md px-3 text-left text-[0.84rem] transition-colors",
            look === l.id ? "text-gold" : "text-muted hover:text-ink",
          )}
        >
          {l.name}
        </button>
      ))}
    </div>
  );
}

export function PanelIcon({ p, ws }: { p: Panel; ws: Workspace }) {
  if (p.kind === "tool")
    return (
      <ToolImage id={p.id as Parameters<typeof ToolImage>[0]["id"]} className="h-full w-full" />
    );
  const s = [...ws.services, ...ws.inactiveServices].find((x) => x.id === p.id);
  return (
    <Monogram name={s?.name ?? p.id} image={s?.image} className="h-full w-full text-[0.8rem]" />
  );
}

export function panelName(p: Panel, ws: Workspace) {
  if (p.kind === "service")
    return [...ws.services, ...ws.inactiveServices].find((x) => x.id === p.id)?.name ?? p.id;
  return p.id.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

interface Props {
  look: Exclude<Look, "classic">;
  ws: Workspace;
  panels: Panel[];
  focus?: string;
  order: string[];
  aiName: string;
  working: boolean;
  chat: ReactNode;
  systems: ReactNode;
  renderBody: (
    p: Panel,
    o: { controls?: ReactNode; covered?: boolean; compact?: boolean },
  ) => ReactNode;
  onFocus: (key: string) => void;
  onClose: (key: string) => void;
}

const glass =
  "border border-white/[0.08] bg-[color-mix(in_srgb,var(--color-panel)_78%,transparent)] backdrop-blur-xl shadow-[0_30px_80px_-20px_rgba(0,0,0,0.65)]";

function EmberHead({ aiName, working }: { aiName: string; working: boolean }) {
  return (
    <div className="mb-3 flex items-center gap-3">
      <span className="relative">
        <DragonEmblem className="h-10 w-10 drop-shadow-[0_0_18px_rgba(255,138,0,0.55)]" />
        {working && (
          <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 animate-pulse rounded-full bg-gold motion-reduce:animate-none" />
        )}
      </span>
      <div>
        <p className="font-display text-[1.05rem] font-semibold text-ink">{aiName}</p>
        <p className="text-[0.74rem] text-muted">{working ? "Working on it" : "Here with you"}</p>
      </div>
    </div>
  );
}

export function LabLookDesk(props: Props) {
  if (props.look === "instrument") return <InstrumentDesk {...props} />;
  if (props.look === "sheets") return <Sheets {...props} />;
  if (props.look === "dock") return <DockFocus {...props} />;
  return <Windows {...props} />;
}

/* ---------- Sheets that stack ---------- */

function Sheets({ ws, panels, focus, chat, systems, renderBody, onFocus, onClose }: Props) {
  const front = panels.find((p) => keyOf(p) === focus) ?? panels.at(-1);
  const behind = panels.filter((p) => p !== front);
  const TAB = 46;
  return (
    <div
      className="flex h-[calc(100dvh-7.5rem)] min-h-[32rem] w-full flex-col md:h-full"
      data-testid="desk"
    >
      <div className="mb-3">{systems}</div>
      <div className="flex min-h-0 flex-1 gap-5">
        <section
          className={cx(
            "flex min-h-0 flex-col rounded-3xl p-4",
            glass,
            front ? "w-[min(34rem,36%)] shrink-0" : "flex-1",
          )}
          data-testid="desk-dock"
        >
          {chat}
        </section>
        {front && (
          <div className="relative min-w-0 flex-1">
            {behind.map((p, i) => (
              <button
                key={keyOf(p)}
                type="button"
                onClick={() => onFocus(keyOf(p))}
                title={`Bring ${panelName(p, ws)} to the front`}
                className={cx(
                  "absolute top-3 bottom-3 rounded-3xl text-left transition-transform duration-200 hover:-translate-x-1",
                  glass,
                )}
                style={{
                  left: i * TAB,
                  right: 0,
                  zIndex: i + 1,
                  opacity: 0.55 + (0.45 * (i + 1)) / (behind.length + 1),
                }}
              >
                <span className="absolute top-4 left-2.5 flex flex-col items-center gap-2">
                  <span className="h-7 w-7 overflow-hidden rounded-lg">
                    <PanelIcon p={p} ws={ws} />
                  </span>
                  <span className="text-[0.74rem] font-medium text-muted [writing-mode:vertical-rl]">
                    {panelName(p, ws)}
                  </span>
                </span>
              </button>
            ))}
            {panels.map((p) => {
              const isFront = p === front;
              return (
                <div
                  key={keyOf(p)}
                  className={cx(
                    "absolute top-0 right-0 bottom-0 flex min-w-0 flex-col overflow-hidden rounded-3xl border-gold/30 p-1",
                    glass,
                    !isFront && "invisible",
                  )}
                  style={{ left: behind.length * TAB, zIndex: 50 }}
                  inert={!isFront}
                  data-testid="desk-panel"
                  data-panel={keyOf(p)}
                >
                  {renderBody(p, {
                    covered: !isFront,
                    controls: (
                      <button
                        type="button"
                        onClick={() => onClose(keyOf(p))}
                        aria-label="Close panel"
                        className="flex h-9 w-9 items-center justify-center rounded-lg text-faint hover:text-gold"
                      >
                        <X strokeWidth={1.5} className="h-4 w-4" />
                      </button>
                    ),
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- Dock and focus ---------- */

function DockFocus({
  ws,
  panels,
  focus,
  aiName,
  working,
  chat,
  systems,
  renderBody,
  onFocus,
  onClose,
}: Props) {
  const [stage, setStage] = useState<"chat" | "panel">(focus ? "panel" : "chat");
  const [bubble, setBubble] = useState(false);
  const lastFocus = useRef(focus);
  useEffect(() => {
    if (focus && focus !== lastFocus.current) setStage("panel");
    lastFocus.current = focus;
  }, [focus]);
  const front =
    stage === "panel" ? (panels.find((p) => keyOf(p) === focus) ?? panels.at(-1)) : undefined;
  return (
    <div
      className="relative flex h-[calc(100dvh-7.5rem)] min-h-[32rem] w-full flex-col md:h-full"
      data-testid="desk"
    >
      <div className="mb-3">{systems}</div>
      <div className="relative min-h-0 flex-1 pb-24">
        {/* Ember owns the stage until an app takes it. */}
        <section
          className={cx(
            "mx-auto flex h-full max-w-3xl flex-col rounded-3xl p-5",
            glass,
            front && "hidden",
          )}
          data-testid="desk-dock"
        >
          <div className="mb-2 flex flex-col items-center text-center">
            <DragonEmblem className="h-16 w-16 drop-shadow-[0_0_30px_rgba(255,138,0,0.6)]" />
            <p className="mt-2 font-display text-[1.4rem] font-semibold text-ink">{aiName}</p>
          </div>
          {!front && chat}
        </section>
        {panels.map((p) => {
          const on = p === front;
          return (
            <div
              key={keyOf(p)}
              className={cx(
                "absolute inset-x-0 top-0 bottom-24 flex flex-col overflow-hidden rounded-3xl p-1",
                glass,
                !on && "invisible",
              )}
              inert={!on}
              data-testid="desk-panel"
              data-panel={keyOf(p)}
            >
              {renderBody(p, { covered: !on })}
            </div>
          );
        })}
        {/* Ember as a bubble while an app is on stage. */}
        {front && (
          <>
            {bubble && (
              <section
                className={cx(
                  "absolute right-4 bottom-28 z-[60] flex h-[min(34rem,70%)] w-[26rem] flex-col rounded-3xl p-4",
                  glass,
                )}
              >
                <div className="flex items-start justify-between">
                  <EmberHead aiName={aiName} working={working} />
                  <button
                    type="button"
                    onClick={() => setBubble(false)}
                    aria-label="Hide chat"
                    className="text-faint hover:text-gold"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                </div>
                {chat}
              </section>
            )}
            <button
              type="button"
              onClick={() => setBubble((b) => !b)}
              aria-label={bubble ? `Hide ${aiName}` : `Talk to ${aiName}`}
              className="absolute right-6 bottom-28 z-[61] translate-y-[-0.5rem] rounded-full shadow-[0_0_40px_rgba(255,138,0,0.45)]"
              style={{ display: bubble ? "none" : undefined }}
            >
              <DragonEmblem className="h-14 w-14" />
            </button>
          </>
        )}
        {/* The dock */}
        <nav
          aria-label="Open apps"
          className={cx(
            "absolute bottom-0 left-1/2 flex -translate-x-1/2 items-end gap-3 rounded-[1.75rem] px-4 py-3",
            glass,
          )}
        >
          <button
            type="button"
            onClick={() => {
              setStage("chat");
              setBubble(false);
            }}
            className="flex w-16 flex-col items-center gap-1 text-[0.7rem] text-muted"
          >
            <span
              className={cx(
                "grid h-12 w-12 place-items-center rounded-2xl bg-gold/15",
                stage === "chat" && "ring-2 ring-gold",
              )}
            >
              <MessageCircle className="h-6 w-6 text-gold" />
            </span>
            {aiName}
          </button>
          {panels.length > 0 && <span className="mb-6 h-8 w-px bg-white/10" />}
          {panels.map((p) => {
            const on = p === front;
            return (
              <div
                key={keyOf(p)}
                className="group relative flex w-16 flex-col items-center gap-1 text-[0.7rem] text-muted"
              >
                <button
                  type="button"
                  onClick={() => {
                    onFocus(keyOf(p));
                    setStage("panel");
                  }}
                  className={cx(
                    "h-12 w-12 overflow-hidden rounded-2xl transition-transform hover:-translate-y-1",
                    on && "ring-2 ring-gold",
                  )}
                  title={panelName(p, ws)}
                >
                  <PanelIcon p={p} ws={ws} />
                </button>
                <span className="max-w-16 truncate">{panelName(p, ws)}</span>
                <span className={cx("h-1 w-1 rounded-full", on ? "bg-gold" : "bg-muted/60")} />
                <button
                  type="button"
                  onClick={() => onClose(keyOf(p))}
                  aria-label={`Close ${panelName(p, ws)}`}
                  className="absolute -top-1 -right-0 hidden h-5 w-5 place-items-center rounded-full bg-raised text-faint group-hover:grid hover:text-gold"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </nav>
      </div>
    </div>
  );
}

/* ---------- Floating windows ---------- */

type Box = { x: number; y: number; w: number; h: number };

function Windows({ ws, panels, focus, order, chat, systems, renderBody, onFocus, onClose }: Props) {
  const area = useRef<HTMLDivElement>(null);
  const [boxes, setBoxes] = useState<Record<string, Box>>(() => {
    try {
      return JSON.parse(localStorage.getItem("lab-windows") ?? "{}") as Record<string, Box>;
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("lab-windows", JSON.stringify(boxes));
    } catch {
      /* ignore */
    }
  }, [boxes]);
  const boxOf = (key: string, i: number): Box =>
    boxes[key] ?? { x: 24 + i * 44, y: 16 + i * 36, w: 720, h: 560 };
  const z = (key: string) => {
    const i = order.indexOf(key);
    return i < 0 ? 10 : 100 - i;
  };
  const drag = (key: string, i: number, mode: "move" | "size") => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    onFocus(key);
    const start = { x: e.clientX, y: e.clientY, b: boxOf(key, i) };
    const bounds = area.current?.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      setBoxes((all) => {
        const b = start.b;
        const maxW = bounds ? bounds.width : 2000;
        const maxH = bounds ? bounds.height : 2000;
        const next =
          mode === "move"
            ? {
                ...b,
                x: Math.min(Math.max(-b.w + 120, b.x + dx), maxW - 120),
                y: Math.min(Math.max(0, b.y + dy), maxH - 48),
              }
            : { ...b, w: Math.max(380, b.w + dx), h: Math.max(300, b.h + dy) };
        return { ...all, [key]: next };
      });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const snap = (key: string, side: "left" | "right" | "full") => {
    const r = area.current?.getBoundingClientRect();
    if (!r) return;
    const half = Math.round(r.width / 2) - 12;
    setBoxes((all) => ({
      ...all,
      [key]:
        side === "full"
          ? { x: 0, y: 0, w: r.width, h: r.height - 56 }
          : { x: side === "left" ? 0 : half + 12, y: 0, w: half, h: r.height - 56 },
    }));
  };
  return (
    <div
      className="flex h-[calc(100dvh-7.5rem)] min-h-[32rem] w-full flex-col md:h-full"
      data-testid="desk"
    >
      <div className="mb-3">{systems}</div>
      <div className="flex min-h-0 flex-1 gap-4">
        <section
          className={cx("flex w-[23rem] shrink-0 flex-col rounded-3xl p-4", glass)}
          data-testid="desk-dock"
        >
          {chat}
        </section>
        <div
          ref={area}
          className="relative min-w-0 flex-1 overflow-hidden rounded-3xl bg-[radial-gradient(ellipse_70%_60%_at_70%_20%,rgba(255,110,20,0.14),transparent_70%)]"
        >
          {panels.length === 0 && (
            <p className="absolute inset-0 grid place-items-center text-[0.9rem] text-faint">
              Open an app from the bar above: it opens here as a window.
            </p>
          )}
          {panels.map((p, i) => {
            const key = keyOf(p);
            const b = boxOf(key, i);
            const on = key === focus;
            return (
              <div
                key={key}
                className={cx(
                  "absolute flex flex-col overflow-hidden rounded-2xl",
                  glass,
                  on && "ring-1 ring-gold/50",
                )}
                style={{ left: b.x, top: b.y, width: b.w, height: b.h, zIndex: z(key) }}
                onPointerDown={() => !on && onFocus(key)}
                data-testid="desk-panel"
                data-panel={key}
              >
                <div
                  className="flex h-10 shrink-0 cursor-grab items-center gap-2 border-b border-white/[0.06] px-3 select-none active:cursor-grabbing"
                  onPointerDown={drag(key, i, "move")}
                  onDoubleClick={() => snap(key, "full")}
                >
                  <span className="h-5 w-5 overflow-hidden rounded-md">
                    <PanelIcon p={p} ws={ws} />
                  </span>
                  <span className="text-[0.82rem] font-semibold text-ink">{panelName(p, ws)}</span>
                  <span
                    className="ml-auto flex items-center gap-1"
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => snap(key, "left")}
                      className="rounded px-1.5 text-[0.7rem] text-faint hover:text-gold"
                      title="Left half"
                    >
                      ◧
                    </button>
                    <button
                      type="button"
                      onClick={() => snap(key, "right")}
                      className="rounded px-1.5 text-[0.7rem] text-faint hover:text-gold"
                      title="Right half"
                    >
                      ◨
                    </button>
                    <button
                      type="button"
                      onClick={() => onClose(key)}
                      aria-label="Close window"
                      className="grid h-6 w-6 place-items-center rounded-full text-faint hover:bg-alert/20 hover:text-alert"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </span>
                </div>
                <div className="min-h-0 flex-1 overflow-hidden">
                  {renderBody(p, { compact: b.w < 640 })}
                </div>
                <span
                  className="absolute right-0 bottom-0 h-5 w-5 cursor-se-resize"
                  onPointerDown={drag(key, i, "size")}
                  aria-hidden
                />
              </div>
            );
          })}
          {panels.length > 0 && (
            <div
              className={cx(
                "absolute inset-x-3 bottom-3 z-[150] flex h-11 items-center gap-2 rounded-2xl px-2",
                glass,
              )}
            >
              {panels.map((p) => (
                <button
                  key={keyOf(p)}
                  type="button"
                  onClick={() => onFocus(keyOf(p))}
                  className={cx(
                    "flex h-8 items-center gap-2 rounded-xl px-3 text-[0.76rem]",
                    keyOf(p) === focus ? "bg-gold/15 text-gold" : "text-muted hover:text-ink",
                  )}
                >
                  <span className="h-4 w-4 overflow-hidden rounded">
                    <PanelIcon p={p} ws={ws} />
                  </span>
                  {panelName(p, ws)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
