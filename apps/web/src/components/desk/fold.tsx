import { useCallback, useState } from "react";
import { ChevronsLeftRight, ChevronsRightLeft } from "lucide-react";
import type { Workspace } from "@dragon-control/core";
import { cx } from "../ui";
import type { Panel } from "./layout";
import { PanelIcon, panelName } from "./labLooks";
import "./fold.css";

/** UI lab only: panels fold down to a spine and spring back, with a felt click. */

const KEY = "lab-folded";

export function useFolded(): [Set<string>, (key: string) => void] {
  const [folded, set] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(KEY) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const toggle = useCallback((key: string) => {
    set((prev) => {
      const next = new Set(prev);
      const folding = !next.has(key);
      if (folding) next.add(key);
      else next.delete(key);
      click(folding ? "fold" : "open");
      try {
        localStorage.setItem(KEY, JSON.stringify([...next]));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);
  return [folded, toggle];
}

let ctx: AudioContext | undefined;
/** A short synthesized mechanical click: a low thock to fold, a brighter tick to open. */
export function click(kind: "fold" | "open") {
  try {
    if (localStorage.getItem("lab-sound") === "off") return;
  } catch {
    /* ignore */
  }
  try {
    navigator.vibrate?.(kind === "fold" ? 12 : 8);
  } catch {
    /* ignore */
  }
  try {
    ctx ??= new AudioContext();
    const t = ctx.currentTime;
    const out = ctx.createGain();
    out.gain.value = 0.22;
    out.connect(ctx.destination);
    // the body: a pitched thump that drops fast
    const o = ctx.createOscillator();
    const og = ctx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(kind === "fold" ? 190 : 420, t);
    o.frequency.exponentialRampToValueAtTime(kind === "fold" ? 70 : 180, t + 0.07);
    og.gain.setValueAtTime(0.9, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    o.connect(og).connect(out);
    o.start(t);
    o.stop(t + 0.1);
    // the edge: a tiny filtered noise transient, like a latch
    const len = Math.floor(ctx.sampleRate * 0.02);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
    const n = ctx.createBufferSource();
    n.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = "bandpass";
    f.frequency.value = kind === "fold" ? 1800 : 3600;
    f.Q.value = 1.2;
    const ng = ctx.createGain();
    ng.gain.value = 0.7;
    n.connect(f).connect(ng).connect(out);
    n.start(t);
    // a second, softer latch when it settles
    const s = ctx.createBufferSource();
    s.buffer = buf;
    const sg = ctx.createGain();
    sg.gain.value = 0.25;
    s.connect(f);
    f.connect(sg).connect(out);
    s.start(t + 0.32);
  } catch {
    /* no audio: the motion still tells the story */
  }
}

export function FoldButton({ folded, onToggle }: { folded: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={folded ? "Unfold panel" : "Fold panel"}
      title={folded ? "Open it back up" : "Fold this panel out of the way"}
      className="fold-btn flex h-9 w-9 items-center justify-center rounded-lg text-faint hover:text-gold"
    >
      {folded ? (
        <ChevronsLeftRight strokeWidth={1.5} className="h-4 w-4" />
      ) : (
        <ChevronsRightLeft strokeWidth={1.5} className="h-4 w-4" />
      )}
    </button>
  );
}

/** What a folded panel shows: its icon and name standing on end. One big target to open it. */
export function FoldSpine({ p, ws, onOpen }: { p: Panel; ws: Workspace; onOpen: () => void }) {
  const name = panelName(p, ws);
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cx("fold-spine")}
      aria-label={`Open ${name}`}
      title={`Open ${name}`}
    >
      <span className="fold-spine-icon">
        <PanelIcon p={p} ws={ws} />
      </span>
      <span className="fold-spine-name">{name}</span>
      <span className="fold-spine-grip" aria-hidden>
        <i />
        <i />
        <i />
      </span>
    </button>
  );
}
