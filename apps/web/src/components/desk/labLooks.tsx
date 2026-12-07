import { useEffect, useRef, useState, type ReactNode } from "react";
import { MessageCircle, X } from "lucide-react";
import { Link } from "react-router";
import { useCave } from "../shell/cave-context";
import type { Workspace } from "@dragon-control/core";
import { cx, Monogram } from "../ui";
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

/** Classic: how many panels sit side by side at most (2 or 3, default 3); more wait behind the
 * arrows. Kept in this browser. */
const SIDE_KEY = "lab-classic-panels";
const SIDE_EVENT = "lab-classic-panels-change";
function readSideBySide(): 2 | 3 {
  try {
    return localStorage.getItem(SIDE_KEY) === "2" ? 2 : 3;
  } catch {
    return 3;
  }
}
export function setSideBySide(n: 2 | 3) {
  try {
    localStorage.setItem(SIDE_KEY, String(n));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(SIDE_EVENT));
}
export function useSideBySide(): 2 | 3 {
  const [n, set] = useState<2 | 3>(readSideBySide);
  useEffect(() => {
    const on = () => set(readSideBySide());
    window.addEventListener(SIDE_EVENT, on);
    return () => window.removeEventListener(SIDE_EVENT, on);
  }, []);
  return n;
}

export const LOOKS: { id: Look; name: string; blurb: string }[] = [
  {
    id: "classic",
    name: "Classic",
    blurb:
      "Hearth's regular Lair: Ember's chat with several app panels side by side on one screen.",
  },
  {
    id: "instrument",
    name: "Bezel",
    blurb: "A watch dial: systems on the bezel, open apps as tabs beside it.",
  },
  {
    id: "sheets",
    name: "Sheets",
    blurb: "Open apps stack like sheets; the one you're on comes forward.",
  },
  { id: "dock", name: "Dock", blurb: "One app at a time, the rest in a dock." },
  { id: "windows", name: "Windows", blurb: "Open apps are windows you move, resize, and arrange." },
];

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

export function LabLookDesk(props: Props) {
  if (props.look === "instrument") return <InstrumentDesk {...props} />;
  if (props.look === "sheets") return <Sheets {...props} />;
  if (props.look === "dock") return <DockFocus {...props} />;
  return <Windows {...props} />;
}

/* ---------- Ember's chat width (Sheets, Dock, Windows), dragged like Classic's ---------- */

const CHAT_KEY = "lab-chat-width";
function readChatWidth(): number {
  try {
    const v = Number(localStorage.getItem(CHAT_KEY));
    if (v >= 300 && v <= 1400) return v;
  } catch {
    /* default */
  }
  return 460;
}

/** The chat column's width, and the handle beside it that drags it wider or narrower. */
function useChatWidth() {
  const [width, setWidth] = useState(readChatWidth);
  const handle = (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Drag to size Ember's chat"
      title="Drag to size Ember's chat"
      className="group relative -mx-2.5 w-5 shrink-0 cursor-col-resize touch-none"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const startX = e.clientX;
        const start = width;
        const row = (e.currentTarget.parentElement?.getBoundingClientRect().width ?? 1600) - 360;
        let last = start;
        const move = (ev: PointerEvent) => {
          last = Math.round(Math.min(Math.max(300, start + ev.clientX - startX), row));
          setWidth(last);
        };
        const up = () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          try {
            localStorage.setItem(CHAT_KEY, String(last));
          } catch {
            /* only the remembered width is lost */
          }
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
      }}
    >
      <span className="absolute inset-y-6 left-1/2 w-[3px] -translate-x-1/2 rounded-full bg-line-strong transition-colors group-hover:bg-gold" />
    </div>
  );
  return { width, handle };
}

/* ---------- Sheets that stack ---------- */

function Sheets({ ws, panels, focus, chat, systems, renderBody, onFocus }: Props) {
  const front = panels.find((p) => keyOf(p) === focus) ?? panels.at(-1);
  const behind = panels.filter((p) => p !== front);
  const TAB = 46;
  const chatW = useChatWidth();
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
            front ? "shrink-0" : "flex-1",
          )}
          style={front ? { width: chatW.width } : undefined}
          data-testid="desk-dock"
        >
          {chat}
        </section>
        {front && chatW.handle}
        {front && (
          <div className="relative min-w-0 flex-1">
            {behind.map((p, i) => (
              <button
                key={keyOf(p)}
                type="button"
                onClick={() => onFocus(keyOf(p))}
                title={`Bring ${panelName(p, ws)} to the front`}
                // Each sheet is outlined and casts a shadow on the one behind, so the stack reads.
                className="absolute top-3 bottom-3 rounded-3xl border border-[rgb(255_150_70/0.45)] bg-[#150e0a] text-left shadow-[-10px_0_22px_-8px_rgba(0,0,0,0.85)] transition-[transform,border-color] duration-200 hover:-translate-x-1 hover:border-gold"
                style={{ left: i * TAB, right: 0, zIndex: i + 1 }}
              >
                <span className="absolute top-4 left-2.5 flex flex-col items-center gap-2">
                  <span className="h-7 w-7 overflow-hidden rounded-lg">
                    <PanelIcon p={p} ws={ws} />
                  </span>
                  <span className="text-[0.74rem] font-medium text-ink [writing-mode:vertical-rl]">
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
                    "absolute top-0 right-0 bottom-0 flex min-w-0 flex-col overflow-hidden rounded-3xl p-1 shadow-[-12px_0_26px_-8px_rgba(0,0,0,0.9)]",
                    glass,
                    "border-[rgb(255_150_70/0.55)]",
                    !isFront && "invisible",
                  )}
                  style={{ left: behind.length * TAB, zIndex: 50 }}
                  inert={!isFront}
                  data-testid="desk-panel"
                  data-panel={keyOf(p)}
                >
                  {/* The panel's own close button is the only one (no second one here). */}
                  {renderBody(p, { covered: !isFront })}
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
  chat,
  systems,
  renderBody,
  onFocus,
  onClose,
}: Props) {
  const front = panels.find((p) => keyOf(p) === focus) ?? panels.at(-1);
  const { conversationId } = useCave();
  const chatW = useChatWidth();
  return (
    <div
      className="flex h-[calc(100dvh-7.5rem)] min-h-[32rem] w-full flex-col md:h-full"
      data-testid="desk"
    >
      <div className="mb-3">{systems}</div>
      <div className="flex min-h-0 flex-1 gap-5">
        {/* Ember's chat stays, so you can always type. */}
        <section
          className={cx("flex shrink-0 flex-col rounded-3xl p-4", glass)}
          style={{ width: chatW.width }}
          data-testid="desk-dock"
        >
          {chat}
        </section>
        {chatW.handle}
        <div className="relative flex min-w-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
            {!front && (
              <p className="absolute inset-0 grid place-items-center text-[0.9rem] text-faint">
                Open an app from the row above; it shows here, one at a time.
              </p>
            )}
            {panels.map((p) => {
              const on = p === front;
              return (
                <div
                  key={keyOf(p)}
                  className={cx(
                    "absolute inset-0 flex flex-col overflow-hidden rounded-3xl p-1",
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
          </div>
          {/* The dock: your open apps, and Ember full screen. */}
          <nav
            aria-label="Open apps"
            className={cx("mx-auto mt-3 flex items-end gap-3 rounded-[1.75rem] px-4 py-2.5", glass)}
          >
            <Link
              to={conversationId ? `/ask/${conversationId}` : "/ask"}
              className="flex w-16 flex-col items-center gap-1 text-[0.7rem] text-muted hover:text-ink"
              title={`${aiName}, full screen`}
            >
              <span className="grid h-11 w-11 place-items-center rounded-2xl bg-gold/15">
                <MessageCircle className="h-5 w-5 text-gold" />
              </span>
              {aiName}
            </Link>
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
                    onClick={() => onFocus(keyOf(p))}
                    className={cx(
                      "h-11 w-11 overflow-hidden rounded-2xl transition-transform hover:-translate-y-0.5",
                      on && "ring-2 ring-gold",
                    )}
                    title={panelName(p, ws)}
                  >
                    <PanelIcon p={p} ws={ws} />
                  </button>
                  <span className="max-w-16 truncate">{panelName(p, ws)}</span>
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
    </div>
  );
}

/* ---------- Floating windows ---------- */

type Box = { x: number; y: number; w: number; h: number };

function Windows({ ws, panels, focus, order, chat, systems, renderBody, onFocus, onClose }: Props) {
  const chatW = useChatWidth();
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
  /** "move", or the edges being dragged: n, s, e, w and the corners (ne, se, sw, nw). */
  const drag = (key: string, i: number, mode: string) => (e: React.PointerEvent) => {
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
        const MIN_W = 320;
        const MIN_H = 220;
        let next: Box;
        if (mode === "move") {
          next = {
            ...b,
            x: Math.min(Math.max(-b.w + 120, b.x + dx), maxW - 120),
            y: Math.min(Math.max(0, b.y + dy), maxH - 48),
          };
        } else {
          next = { ...b };
          if (mode.includes("e")) next.w = Math.max(MIN_W, b.w + dx);
          if (mode.includes("s")) next.h = Math.max(MIN_H, b.h + dy);
          if (mode.includes("w")) {
            const w = Math.max(MIN_W, b.w - dx);
            next.x = b.x + (b.w - w);
            next.w = w;
          }
          if (mode.includes("n")) {
            const h = Math.max(MIN_H, b.h - dy);
            next.y = Math.max(0, b.y + (b.h - h));
            next.h = h;
          }
        }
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
          className={cx("flex shrink-0 flex-col rounded-3xl p-4", glass)}
          style={{ width: chatW.width }}
          data-testid="desk-dock"
        >
          {chat}
        </section>
        {chatW.handle}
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
                {/* Grab any edge or corner to size the window; the grip marks the corner. */}
                {(
                  [
                    ["n", "top-0 inset-x-3 h-1.5 cursor-n-resize"],
                    ["s", "bottom-0 inset-x-3 h-1.5 cursor-s-resize"],
                    ["e", "right-0 inset-y-3 w-1.5 cursor-e-resize"],
                    ["w", "left-0 inset-y-3 w-1.5 cursor-w-resize"],
                    ["nw", "top-0 left-0 h-3 w-3 cursor-nw-resize"],
                    ["ne", "top-0 right-0 h-3 w-3 cursor-ne-resize"],
                    ["sw", "bottom-0 left-0 h-3 w-3 cursor-sw-resize"],
                    ["se", "right-0 bottom-0 h-5 w-5 cursor-se-resize"],
                  ] as const
                ).map(([edge, cls]) => (
                  <span
                    key={edge}
                    className={cx("absolute z-20 touch-none", cls)}
                    onPointerDown={drag(key, i, edge)}
                    aria-hidden
                  />
                ))}
                <svg
                  viewBox="0 0 10 10"
                  className="pointer-events-none absolute right-1 bottom-1 z-10 h-3 w-3 text-faint"
                  aria-hidden
                >
                  <path d="M9 1 1 9M9 5 5 9" stroke="currentColor" strokeWidth="1.2" />
                </svg>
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
